use std::borrow::Cow;
use std::path::Path;
use std::time::Duration;

use super::*;

mod cache;

use cache::{
    enqueue_store_image, ram_contains, ram_get, ram_get_recording_use, ram_insert,
    read_recording_use, run_single_flight, schedule_disownment_check,
};

routes! {
    |services, request|
    GET ["image", id, image_type] -> Binary =
        image(services, &percent_decode(id), &percent_decode(image_type), request),
    GET ["trickplay", id, width, tile] -> Binary =
        trickplay_tile(services, &percent_decode(id), width, tile, request),
}

const TRICKPLAY_CACHE_MAX_AGE: Duration = Duration::from_secs(6 * 3600);

#[cfg(test)]
pub(crate) fn flush_image_writer_for_tests() {
    cache::flush_image_writer();
}

fn disk_image_exists(key: &str) -> bool {
    crate::shell::locator::services()
        .is_some_and(|services| services.image_cache_dir().join(key).is_file())
}

pub(in crate::shell::cef) fn is_image_cached(
    item_id: &str,
    image_type: &str,
    request: &ApiRequest,
) -> bool {
    let tag = request.param("tag").unwrap_or_default();
    let max_width = request
        .param("maxWidth")
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(0)
        .min(4_000);
    let key = cache_key(item_id, image_type, &tag, max_width);
    ram_contains(&format!("img:{key}")) || disk_image_exists(&key)
}

pub(in crate::shell::cef) fn is_tmdb_cached(size: &str, file_or_path: &str) -> bool {
    let Some(normalized) = tmdb_image_path(size, file_or_path) else {
        return false;
    };
    let key = cache_key("tmdb", size, &normalized, 0);
    ram_contains(&format!("tmdb:{key}")) || disk_image_exists(&key)
}

fn cached_image_response(
    ram_key: &str,
    cache_path: &Path,
    name_changes_with_content: bool,
) -> Option<BinaryAnswer> {
    let in_ram = if name_changes_with_content {
        ram_get_recording_use(ram_key, cache_path)
    } else {
        ram_get(ram_key, None)
    };
    if let Some((bytes, content_type)) = in_ram {
        return Some(BinaryAnswer::shared_bytes(
            content_type.into_owned(),
            bytes,
            IMMUTABLE_CACHE,
        ));
    }
    let bytes = if name_changes_with_content {
        read_recording_use(cache_path)
    } else {
        std::fs::read(cache_path)
    }
    .ok()?;
    if bytes.is_empty() {
        return None;
    }
    let content_type = mime_cow_for_image(&bytes);
    let shared: Arc<[u8]> = Arc::from(bytes);
    ram_insert(
        ram_key.to_string(),
        Arc::clone(&shared),
        content_type.clone(),
    );
    Some(BinaryAnswer::shared_bytes(
        content_type.into_owned(),
        shared,
        IMMUTABLE_CACHE,
    ))
}

fn cached_trickplay_response(
    ram_key: &str,
    cache_path: &Path,
    max_age: Duration,
) -> Option<BinaryAnswer> {
    if let Some((bytes, content_type)) = ram_get(ram_key, Some(max_age)) {
        return Some(BinaryAnswer::shared_bytes(
            content_type.into_owned(),
            bytes,
            NO_STORE,
        ));
    }
    let modified = std::fs::metadata(cache_path).ok()?.modified().ok()?;
    let age = modified.elapsed().ok()?;
    if age > max_age {
        return None;
    }
    let bytes = std::fs::read(cache_path).ok()?;
    if bytes.is_empty() {
        return None;
    }
    let content_type = mime_cow_for_image(&bytes);
    let shared: Arc<[u8]> = Arc::from(bytes);
    ram_insert(
        ram_key.to_string(),
        Arc::clone(&shared),
        content_type.clone(),
    );
    Some(BinaryAnswer::shared_bytes(
        content_type.into_owned(),
        shared,
        NO_STORE,
    ))
}

fn account_hash_hex(account: &crate::preferences::AccountKey) -> String {
    let mut hash = 0xcbf2_9ce4_8422_2325_u64;
    for byte in account
        .server_id()
        .as_bytes()
        .iter()
        .copied()
        .chain(std::iter::once(0xff))
        .chain(account.user_id().as_bytes().iter().copied())
    {
        hash ^= u64::from(byte);
        hash = hash.wrapping_mul(0x0100_0000_01b3);
    }
    format!("{hash:016x}")
}

pub(crate) fn trickplay_cache_key(
    account: &crate::preferences::AccountKey,
    item_id: &str,
    width: u32,
    tile: u32,
    media_source_id: Option<&str>,
) -> String {
    let acct = account_hash_hex(account);
    cache_key(
        item_id,
        &format!("tp{acct}-{width}-{tile}"),
        media_source_id.unwrap_or(""),
        width,
    )
}

fn image(
    services: &Arc<Services>,
    item_id: &str,
    image_type: &str,
    request: &ApiRequest,
) -> Result<BinaryAnswer, ApiResponse> {
    let tag = request.param("tag").unwrap_or_default();
    let max_width = request
        .param("maxWidth")
        .and_then(|value| value.parse::<u32>().ok())
        .unwrap_or(0)
        .min(4_000);
    let key = cache_key(item_id, image_type, &tag, max_width);
    let ram_key = format!("img:{key}");
    let cache_path = services.image_cache_dir().join(&key);

    if let Some(cached) = cached_image_response(&ram_key, &cache_path, !tag.is_empty()) {
        return Ok(cached);
    }

    let scope = session_scope(services)?;
    let (bytes, content_type) = run_single_flight(services, &scope, request, &ram_key, || {
        if let Some((bytes, content_type)) = ram_get(&ram_key, None) {
            return Ok((bytes, content_type));
        }
        let mut query = Vec::new();
        if !tag.is_empty() {
            query.push(("tag", tag.clone()));
        }
        if max_width > 0 {
            query.push(("maxWidth", max_width.to_string()));
        }
        query.push(("quality", "90".to_string()));

        match scope
            .fetch(|client, _| client.get_bytes(&items::image_path(item_id, image_type), &query))
        {
            Ok(fetched) => {
                let (bytes, content_type) = confirmed(services, fetched)?;
                let shared: Arc<[u8]> = Arc::from(bytes);
                let content_type: Cow<'static, str> = Cow::Owned(content_type);
                ram_insert(ram_key.clone(), Arc::clone(&shared), content_type.clone());
                enqueue_store_image(cache_path.clone(), Arc::clone(&shared));
                Ok((shared, content_type))
            }
            Err(error) => {
                if matches!(error, ApiError::Status { status: 404 }) {
                    schedule_disownment_check(services, &scope, item_id);
                }
                Err(scoped_failure(services, &scope, &error))
            }
        }
    })?;
    Ok(BinaryAnswer::shared_bytes(
        content_type.into_owned(),
        bytes,
        IMMUTABLE_CACHE,
    ))
}

pub(super) fn tmdb_artwork(
    services: &Arc<Services>,
    existing_scope: Option<&SessionScope>,
    size: &str,
    normalized_path: &str,
    request: &ApiRequest,
) -> Result<BinaryAnswer, ApiResponse> {
    let key = cache_key("tmdb", size, normalized_path, 0);
    let ram_key = format!("tmdb:{key}");
    let cache_path = services.image_cache_dir().join(&key);

    if let Some((bytes, content_type)) = ram_get_recording_use(&ram_key, &cache_path) {
        return Ok(BinaryAnswer::shared_bytes(
            content_type.into_owned(),
            bytes,
            IMMUTABLE_CACHE,
        ));
    }
    if let Ok(bytes) = read_recording_use(&cache_path)
        && let Some(content_type) = image_mime_type(&bytes)
    {
        let shared: Arc<[u8]> = Arc::from(bytes);
        ram_insert(ram_key, Arc::clone(&shared), Cow::Borrowed(content_type));
        return Ok(BinaryAnswer::shared_bytes(
            content_type.to_string(),
            shared,
            IMMUTABLE_CACHE,
        ));
    }

    let scope = match existing_scope {
        Some(scope) => scope.clone(),
        None => session_scope(services)?,
    };
    let (bytes, content_type) = run_single_flight(services, &scope, request, &ram_key, || {
        if let Some((bytes, content_type)) = ram_get(&ram_key, None) {
            return Ok((bytes, content_type));
        }
        match services
            .companion
            .collection_artwork(&scope, size, normalized_path)
        {
            Ok((bytes, _)) => {
                let Some(content_type) = image_mime_type(&bytes) else {
                    return Err(ApiResponse::error(502, "provider returned invalid artwork"));
                };
                let shared: Arc<[u8]> = Arc::from(bytes);
                let content_type = Cow::Borrowed(content_type);
                ram_insert(ram_key.clone(), Arc::clone(&shared), content_type.clone());
                enqueue_store_image(cache_path.clone(), Arc::clone(&shared));
                Ok((shared, content_type))
            }
            Err(error) => Err(ApiResponse::from_api_error(&error)),
        }
    })?;
    Ok(BinaryAnswer::shared_bytes(
        content_type.into_owned(),
        bytes,
        IMMUTABLE_CACHE,
    ))
}

fn parse_trickplay_params(
    width: &str,
    tile: &str,
    media_source_id: Option<&str>,
) -> Result<(u32, u32, Option<String>), ApiResponse> {
    let width_val = width
        .parse::<u32>()
        .ok()
        .filter(|value| (16..=1920).contains(value))
        .ok_or_else(|| ApiResponse::error(400, "invalid trickplay width"))?;
    let tile_val = tile
        .parse::<u32>()
        .ok()
        .filter(|value| *value <= 100_000)
        .ok_or_else(|| ApiResponse::error(400, "invalid trickplay tile index"))?;
    let validated_source = match media_source_id
        .map(str::trim)
        .filter(|value| !value.is_empty())
    {
        Some(value) => {
            if value.len() > 128
                || !value
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_'))
            {
                return Err(ApiResponse::error(400, "invalid mediaSourceId"));
            }
            Some(value.to_string())
        }
        None => None,
    };
    Ok((width_val, tile_val, validated_source))
}

fn trickplay_tile(
    services: &Arc<Services>,
    item_id: &str,
    width: &str,
    tile: &str,
    request: &ApiRequest,
) -> Result<BinaryAnswer, ApiResponse> {
    let (width_val, tile_val, media_source_id) =
        parse_trickplay_params(width, tile, request.param("mediaSourceId").as_deref())?;
    let scope = session_scope(services)?;
    if !services.session.scope_is_current(&scope) {
        return Err(stale_account_response());
    }
    let key = trickplay_cache_key(
        scope.account(),
        item_id,
        width_val,
        tile_val,
        media_source_id.as_deref(),
    );
    let ram_key = format!("tp:{key}");
    let cache_path = services.trickplay_cache_dir().join(&key);

    if let Some(cached) = cached_trickplay_response(&ram_key, &cache_path, TRICKPLAY_CACHE_MAX_AGE)
    {
        if !services.session.scope_is_current(&scope) {
            return Err(stale_account_response());
        }
        return Ok(cached);
    }

    let (bytes, content_type) = run_single_flight(services, &scope, request, &ram_key, || {
        if let Some((bytes, content_type)) = ram_get(&ram_key, Some(TRICKPLAY_CACHE_MAX_AGE)) {
            if !services.session.scope_is_current(&scope) {
                return Err(stale_account_response());
            }
            return Ok((bytes, content_type));
        }
        let mut query = Vec::new();
        if let Some(source_id) = &media_source_id {
            query.push(("mediaSourceId", source_id.clone()));
        }
        let path = items::trickplay_tile_path(item_id, width_val, tile_val);
        match scope.fetch(|client, _| client.get_bytes(&path, &query)) {
            Ok(fetched) => {
                let (bytes, content_type) =
                    services
                        .session
                        .commit_if_current(&scope, stale_account_response, |live| {
                            live.open(fetched).map_err(|_| stale_account_response())
                        })?;
                let shared: Arc<[u8]> = Arc::from(bytes);
                let content_type: Cow<'static, str> = Cow::Owned(content_type);
                ram_insert(ram_key.clone(), Arc::clone(&shared), content_type.clone());
                enqueue_store_image(cache_path.clone(), Arc::clone(&shared));
                Ok((shared, content_type))
            }
            Err(error) => Err(scoped_failure(services, &scope, &error)),
        }
    })?;
    if !services.session.scope_is_current(&scope) {
        return Err(stale_account_response());
    }
    Ok(BinaryAnswer::shared_bytes(
        content_type.into_owned(),
        bytes,
        NO_STORE,
    ))
}

fn forget_if_server_disowns(services: &Arc<Services>, scope: &SessionScope, item_id: &str) {
    let item = scope
        .fetch(|client, user_id| items::fetch_item(client, user_id, item_id))
        .map(|fetched| services.session.confirm(fetched));
    match item {
        Ok(Ok(None)) => forget_item(services, scope, item_id),
        Ok(Ok(Some(_)) | Err(_)) => {}
        Err(error) => {
            tracing::debug!(
                target: "app.api",
                "could not confirm whether {item_id} still exists: {error}"
            );
        }
    }
}

pub(crate) fn cache_key(item_id: &str, image_type: &str, tag: &str, max_width: u32) -> String {
    let sanitize = |value: &str| -> String {
        value
            .chars()
            .filter(|ch| ch.is_ascii_alphanumeric())
            .take(64)
            .collect()
    };
    format!(
        "{}-{}-{}-{max_width}.img",
        sanitize(item_id),
        sanitize(image_type),
        sanitize(tag)
    )
}

pub(super) fn image_mime_type(bytes: &[u8]) -> Option<&'static str> {
    match bytes {
        [0x89, b'P', b'N', b'G', ..] => Some("image/png"),
        [0xFF, 0xD8, 0xFF, ..] => Some("image/jpeg"),
        [b'G', b'I', b'F', ..] => Some("image/gif"),
        [b'R', b'I', b'F', b'F', ..] => Some("image/webp"),
        _ => None,
    }
}

fn mime_cow_for_image(bytes: &[u8]) -> Cow<'static, str> {
    Cow::Borrowed(image_mime_type(bytes).unwrap_or("application/octet-stream"))
}

#[cfg(test)]
mod tests {
    use std::sync::atomic::AtomicUsize;
    use std::time::SystemTime;

    use super::*;

    fn store_image(path: &Path, bytes: &[u8]) {
        let Some(parent) = path.parent() else {
            return;
        };
        let _ = std::fs::create_dir_all(parent)
            .and_then(|()| cache::replace_cached(parent, path, bytes));
    }

    fn store_aged_image(path: &Path, bytes: &[u8], age: Duration) -> SystemTime {
        store_image(path, bytes);
        std::fs::File::options()
            .write(true)
            .open(path)
            .and_then(|file| file.set_modified(SystemTime::now() - age))
            .expect("age the cached image");
        modified(path)
    }

    fn modified(path: &Path) -> SystemTime {
        std::fs::metadata(path)
            .and_then(|metadata| metadata.modified())
            .expect("modified time")
    }

    fn get(path: String, query: String) -> ApiRequest {
        ApiRequest {
            method: "GET".to_string(),
            path,
            query,
            body: RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        }
    }

    const DAY: Duration = Duration::from_secs(24 * 3600);
    const PNG: &[u8] = b"\x89PNG\r\n\x1a\nCACHED_ART";

    fn artwork_requests() -> [(&'static str, String, ApiRequest); 2] {
        let unique = crate::app::ids::random_hex(6);
        let poster = format!("poster{unique}");
        let artwork = format!("/art{unique}.png");
        [
            (
                "img",
                cache_key(&poster, "Primary", "tag1", 400),
                get(
                    format!("/api/image/{poster}/Primary"),
                    "maxWidth=400&tag=tag1".to_string(),
                ),
            ),
            (
                "tmdb",
                cache_key("tmdb", "w342", &artwork, 0),
                get(
                    "/api/collections/provider-artwork".to_string(),
                    format!("size=w342&path={artwork}"),
                ),
            ),
        ]
    }

    #[test]
    fn a_recently_read_image_outlives_newer_downloads_nobody_reads() {
        for (_, key, request) in artwork_requests() {
            let fixture =
                crate::app::services::test_support::TestServices::signed_in("http://127.0.0.1:1");
            let directory = fixture.services.image_cache_dir();
            let read_daily = directory.join(&key);
            store_aged_image(&read_daily, PNG, DAY * 40);
            let unread = [30, 20, 10].map(|days| {
                let path = directory.join(cache_key(&format!("unread{days}"), "Primary", "t", 400));
                store_aged_image(&path, PNG, DAY * days);
                path
            });

            let response =
                crate::shell::cef::api::dispatch(&request, || Ok(fixture.services.clone()));
            assert_eq!(response.status, 200, "{key}");
            assert_eq!(response.body.as_slice(), PNG, "{key}");
            cache::prune_image_cache(
                directory,
                &cache::DiskLimits {
                    bytes: u64::MAX,
                    files: 3,
                },
            );

            assert!(read_daily.is_file(), "{key} was read last");
            assert!(!unread[0].is_file(), "the oldest unread image goes first");
            assert!(unread[2].is_file(), "the newest unread image stays");
        }
    }

    #[test]
    fn reads_keep_the_stored_time_of_untagged_and_recently_used_images() {
        let fixture = crate::app::services::test_support::TestServices::signed_out();
        for (tag, age) in [("", DAY * 40), ("tag1", DAY / 2)] {
            let item = format!("poster{}", crate::app::ids::random_hex(6));
            let path = fixture
                .services
                .image_cache_dir()
                .join(cache_key(&item, "Primary", tag, 400));
            let stored = store_aged_image(&path, PNG, age);

            let request = get(
                format!("/api/image/{item}/Primary"),
                format!("maxWidth=400&tag={tag}"),
            );
            let response =
                crate::shell::cef::api::dispatch(&request, || Ok(fixture.services.clone()));
            assert_eq!(response.status, 200, "tag {tag:?}");
            assert_eq!(modified(&path), stored, "tag {tag:?}");
            if tag.is_empty() {
                let key = cache_key(&item, "Primary", tag, 400);
                cache::age_ram_entry(&format!("img:{key}"), DAY);
                crate::shell::cef::api::dispatch(&request, || Ok(fixture.services.clone()));
                assert_eq!(modified(&path), stored, "untagged RAM hit");
            }
        }
    }

    #[test]
    fn a_day_old_ram_image_is_still_served_when_its_file_is_gone() {
        let fixture =
            crate::app::services::test_support::TestServices::signed_in("http://127.0.0.1:1");
        let read = |request: &ApiRequest| {
            crate::shell::cef::api::dispatch(request, || Ok(fixture.services.clone()))
        };
        for (kind, key, request) in artwork_requests() {
            let path = fixture.services.image_cache_dir().join(&key);
            store_image(&path, PNG);
            assert_eq!(read(&request).status, 200, "{key}");
            std::fs::remove_file(&path).expect("remove the cached file");

            for _ in 0..2 {
                cache::age_ram_entry(&format!("{kind}:{key}"), DAY);
                let response = read(&request);
                assert_eq!(response.status, 200, "{key}");
                assert_eq!(response.body.as_slice(), PNG, "{key}");
            }
        }
    }

    #[test]
    fn ram_hits_record_use_on_disk_once_a_day() {
        let fixture =
            crate::app::services::test_support::TestServices::signed_in("http://127.0.0.1:1");
        for (kind, key, request) in artwork_requests() {
            let path = fixture.services.image_cache_dir().join(&key);
            let ram_key = format!("{kind}:{key}");
            let hit_changes_time = || {
                let stored = store_aged_image(&path, PNG, DAY * 40);
                let response =
                    crate::shell::cef::api::dispatch(&request, || Ok(fixture.services.clone()));
                assert_eq!(response.status, 200, "{key}");
                modified(&path) > stored + DAY * 39
            };

            assert!(hit_changes_time(), "{key}: read from disk");
            cache::age_ram_entry(&ram_key, DAY / 2);
            assert!(!hit_changes_time(), "{key}: half a day in RAM");
            cache::age_ram_entry(&ram_key, DAY / 2);
            assert!(hit_changes_time(), "{key}: a day in RAM");
            assert!(!hit_changes_time(), "{key}: right after recording");
        }
    }

    #[test]
    fn the_disk_cache_drops_its_oldest_images_until_it_fits_the_byte_budget() {
        let fixture = crate::app::services::test_support::TestServices::signed_out();
        let directory = fixture.services.image_cache_dir();
        let images = [(400, 4), (300, 3), (300, 2), (200, 1)].map(|(size, days)| {
            let path = directory.join(format!("{days}.img"));
            store_aged_image(&path, &vec![0; size], DAY * days);
            path
        });
        let kept = |limit| {
            cache::prune_image_cache(
                directory,
                &cache::DiskLimits {
                    bytes: limit,
                    files: 100,
                },
            );
            images.each_ref().map(|path| path.is_file())
        };

        assert_eq!(kept(1_200), [true; 4]);
        assert_eq!(kept(1_000), [false, true, true, true]);
    }

    #[test]
    fn cache_keys_cannot_escape_the_cache_directory() {
        let key = cache_key("../../etc/passwd", r"..\..\Primary", "tag", 400);
        assert!(!key.contains(['/', '\\', ':']), "{key}");
        assert!(!key.contains(".."), "{key}");
    }

    #[test]
    fn trickplay_cache_keys_are_account_scoped_and_isolated() {
        let alice = AccountKey::new("server-a", "user-alice").expect("alice");
        let bob = AccountKey::new("server-a", "user-bob").expect("bob");
        let alice_other_server = AccountKey::new("server-b", "user-alice").expect("other");

        let k_alice = trickplay_cache_key(&alice, "item-1", 320, 4, Some("src-1"));
        let k_bob = trickplay_cache_key(&bob, "item-1", 320, 4, Some("src-1"));
        let k_other = trickplay_cache_key(&alice_other_server, "item-1", 320, 4, Some("src-1"));

        assert_ne!(k_alice, k_bob);
        assert_ne!(k_alice, k_other);
        assert!(!k_alice.contains(['/', '\\', ':']), "{k_alice}");
        assert!(!k_alice.contains(".."), "{k_alice}");
    }

    #[test]
    fn trickplay_route_rejects_unauthenticated_and_cross_account_cache_hits_and_sets_no_store() {
        let item_id = format!("trickplay-iso-{}", crate::app::ids::random_hex(6));
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listener");
        let server_url = format!("http://{}", listener.local_addr().expect("addr"));
        let server_handle = std::thread::spawn(move || {
            if let Ok((mut stream, _)) = listener.accept() {
                use std::io::Write;
                let _ = stream.write_all(
                    b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n",
                );
            }
        });
        let bob_fixture = crate::app::services::test_support::TestServices::signed_in(&server_url);
        let bob = bob_fixture
            .services
            .session
            .account_key()
            .expect("bob account");
        let alice = AccountKey::new(bob.server_id(), "user-alice").expect("alice");
        let png_alice = b"\x89PNG\r\n\x1a\nALICE_TILE_BYTES";
        let png_bob = b"\x89PNG\r\n\x1a\nBOB_TILE_BYTES";

        let trickplay_image_type = format!("tp{}-320-0", account_hash_hex(&alice));
        let legacy_key = cache_key(&item_id, "Trickplay-320-0", "", 320);
        let alice_key = trickplay_cache_key(&alice, &item_id, 320, 0, None);
        let bob_key = trickplay_cache_key(&bob, &item_id, 320, 0, None);
        let signed_out = crate::app::services::test_support::TestServices::signed_out();
        store_image(
            &signed_out.services.image_cache_dir().join(&legacy_key),
            png_alice,
        );
        store_image(
            &signed_out.services.trickplay_cache_dir().join(&alice_key),
            png_alice,
        );
        store_image(
            &bob_fixture.services.image_cache_dir().join(&legacy_key),
            png_alice,
        );
        store_image(
            &bob_fixture.services.trickplay_cache_dir().join(&alice_key),
            png_alice,
        );
        let bob_path = bob_fixture.services.trickplay_cache_dir().join(&bob_key);

        let request = crate::shell::cef::api::ApiRequest {
            method: "GET".to_string(),
            path: format!("/api/trickplay/{item_id}/320/0"),
            query: String::new(),
            body: crate::shell::cef::api::RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        };
        let poster_probe = crate::shell::cef::api::ApiRequest {
            method: "GET".to_string(),
            path: format!("/api/image/{item_id}/{trickplay_image_type}"),
            query: "maxWidth=320".to_string(),
            body: crate::shell::cef::api::RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        };

        let unauth_resp =
            crate::shell::cef::api::dispatch(&request, || Ok(signed_out.services.clone()));
        assert_ne!(unauth_resp.status, 200);
        assert_ne!(unauth_resp.body.as_slice(), png_alice);

        let unauth_poster_resp =
            crate::shell::cef::api::dispatch(&poster_probe, || Ok(signed_out.services.clone()));
        assert_ne!(unauth_poster_resp.status, 200);
        assert_ne!(unauth_poster_resp.body.as_slice(), png_alice);

        let cross_resp =
            crate::shell::cef::api::dispatch(&request, || Ok(bob_fixture.services.clone()));
        let cross_poster_resp =
            crate::shell::cef::api::dispatch(&poster_probe, || Ok(bob_fixture.services.clone()));
        let _ = server_handle.join();
        assert_ne!(cross_resp.status, 200);
        assert_ne!(cross_resp.body.as_slice(), png_alice);
        assert_ne!(cross_poster_resp.status, 200);
        assert_ne!(cross_poster_resp.body.as_slice(), png_alice);

        store_image(&bob_path, png_bob);
        let bob_resp =
            crate::shell::cef::api::dispatch(&request, || Ok(bob_fixture.services.clone()));
        assert_eq!(bob_resp.status, 200);
        assert_eq!(bob_resp.cache_control, NO_STORE);
        assert_eq!(bob_resp.body.as_slice(), png_bob);
    }

    #[test]
    fn trickplay_params_reject_invalid_bounds_and_source_ids() {
        assert_eq!(
            parse_trickplay_params("320", "0", Some("src-1")).map_err(|r| r.status),
            Ok((320, 0, Some("src-1".to_string())))
        );
        assert_eq!(
            parse_trickplay_params("16", "100000", None).map_err(|r| r.status),
            Ok((16, 100_000, None))
        );
        assert_eq!(
            parse_trickplay_params("15", "0", None).map_err(|r| r.status),
            Err(400)
        );
        assert_eq!(
            parse_trickplay_params("1921", "0", None).map_err(|r| r.status),
            Err(400)
        );
        assert_eq!(
            parse_trickplay_params("abc", "0", None).map_err(|r| r.status),
            Err(400)
        );
        assert_eq!(
            parse_trickplay_params("320", "100001", None).map_err(|r| r.status),
            Err(400)
        );
        assert_eq!(
            parse_trickplay_params("320", "-1", None).map_err(|r| r.status),
            Err(400)
        );
        assert_eq!(
            parse_trickplay_params("320", "0", Some("../secret")).map_err(|r| r.status),
            Err(400)
        );
    }

    #[test]
    fn memory_cache_evicts_least_recently_used_within_byte_budget() {
        let mut lru = cache::ImageMemoryCache::with_limits(10, 6);
        lru.insert(
            "a".to_string(),
            Arc::from(&[1u8; 4][..]),
            Cow::Borrowed("image/png"),
        );
        lru.insert(
            "b".to_string(),
            Arc::from(&[2u8; 4][..]),
            Cow::Borrowed("image/png"),
        );
        assert!(lru.get("a", None).is_some());
        lru.insert(
            "c".to_string(),
            Arc::from(&[3u8; 4][..]),
            Cow::Borrowed("image/png"),
        );
        assert!(lru.contains("a"));
        assert!(!lru.contains("b"));
        assert!(lru.contains("c"));
        lru.insert(
            "too-big".to_string(),
            Arc::from(&[4u8; 7][..]),
            Cow::Borrowed("image/png"),
        );
        assert!(!lru.contains("too-big"));
    }

    #[test]
    fn single_flight_collapses_concurrent_fetches_into_one_upstream_call() {
        let fixture =
            crate::app::services::test_support::TestServices::signed_in("http://127.0.0.1:1");
        let scope = fixture.services.session.scope().expect("scope");
        let coordinator = Arc::new(cache::InFlightImages::default());
        let calls = Arc::new(AtomicUsize::new(0));
        let (entered_tx, entered_rx) = std::sync::mpsc::channel();
        let (release_tx, release_rx) = std::sync::mpsc::channel();
        let release_rx = Arc::new(std::sync::Mutex::new(release_rx));

        let request = ApiRequest {
            method: "GET".to_string(),
            path: "/api/image/x/Primary".to_string(),
            query: String::new(),
            body: RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        };

        let c1 = Arc::clone(&coordinator);
        let s1 = Arc::clone(&fixture.services);
        let sc1 = scope.clone();
        let r1 = request.clone();
        let calls1 = Arc::clone(&calls);
        let rx1 = Arc::clone(&release_rx);
        let leader = std::thread::spawn(move || {
            c1.run(&s1, &sc1, &r1, "img:shared", || {
                calls1.fetch_add(1, Ordering::SeqCst);
                let _ = entered_tx.send(());
                let _ = rx1.lock().expect("rx").recv();
                Ok((Arc::from(&b"DATA"[..]), Cow::Borrowed("image/jpeg")))
            })
        });

        entered_rx
            .recv_timeout(Duration::from_secs(3))
            .expect("leader entered");

        let mut waiters = Vec::new();
        for _ in 0..4 {
            let c = Arc::clone(&coordinator);
            let s = Arc::clone(&fixture.services);
            let sc = scope.clone();
            let r = request.clone();
            let calls_w = Arc::clone(&calls);
            waiters.push(std::thread::spawn(move || {
                c.run(&s, &sc, &r, "img:shared", || {
                    calls_w.fetch_add(1, Ordering::SeqCst);
                    Ok((Arc::from(&b"DUP"[..]), Cow::Borrowed("image/jpeg")))
                })
            }));
        }

        assert!(
            coordinator.wait_for_waiters(4, Duration::from_secs(3)),
            "all waiters joined flight"
        );
        let _ = release_tx.send(());

        let (leader_bytes, _) = leader.join().expect("leader").expect("leader ok");
        assert_eq!(&*leader_bytes, b"DATA");
        for waiter in waiters {
            let (bytes, _) = waiter.join().expect("waiter").expect("waiter ok");
            assert_eq!(&*bytes, b"DATA");
        }
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[test]
    fn provider_artwork_rejects_invalid_paths_and_caches_warm_hits() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("listener");
        let url = format!("http://{}", listener.local_addr().expect("addr"));
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_srv = Arc::clone(&hits);
        let png = b"\x89PNG\r\n\x1a\nPROVIDER_ART";
        let server = std::thread::spawn(move || {
            use std::io::{BufRead, BufReader, Write};
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().expect("accept");
                let mut reader = BufReader::new(&mut stream);
                let mut req = String::new();
                let _ = reader.read_line(&mut req);
                loop {
                    let mut line = String::new();
                    if reader.read_line(&mut line).unwrap_or(0) == 0 || line == "\r\n" {
                        break;
                    }
                }
                drop(reader);
                if req.starts_with("GET /MediaFlick/info") {
                    let body = r#"{"pluginVersion":"0.2.3","apiVersion":1,"capabilities":["collection-experience-v1"],"services":{"tmdb":true}}"#;
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    );
                } else {
                    hits_srv.fetch_add(1, Ordering::SeqCst);
                    let _ = write!(
                        stream,
                        "HTTP/1.1 200 OK\r\nContent-Type: image/png\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                        png.len()
                    );
                    let _ = stream.write_all(png);
                }
            }
        });

        let fixture = crate::app::services::test_support::TestServices::signed_in(&url);
        let bad = ApiRequest {
            method: "GET".to_string(),
            path: "/api/collections/provider-artwork".to_string(),
            query: "size=w342&path=../../../etc/passwd".to_string(),
            body: RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        };
        let bad_resp = crate::shell::cef::api::dispatch(&bad, || Ok(fixture.services.clone()));
        assert_eq!(bad_resp.status, 400);

        let unique = format!("/provtest{}.png", crate::app::ids::random_hex(6));
        let disk_path = fixture
            .services
            .image_cache_dir()
            .join(cache_key("tmdb", "w342", &unique, 0));
        let good = ApiRequest {
            method: "GET".to_string(),
            path: "/api/collections/provider-artwork".to_string(),
            query: format!("size=w342&path={unique}"),
            body: RawBody::new(Vec::new()),
            range: None,
            cancelled: Default::default(),
        };
        let first = crate::shell::cef::api::dispatch(&good, || Ok(fixture.services.clone()));
        assert_eq!(first.status, 200);
        assert_eq!(first.body.as_slice(), png);
        cache::flush_image_writer();
        assert!(disk_path.is_file());

        let second = crate::shell::cef::api::dispatch(&good, || Ok(fixture.services.clone()));
        assert_eq!(second.status, 200);
        assert_eq!(second.body.as_slice(), png);
        server.join().expect("server");
        assert_eq!(hits.load(Ordering::SeqCst), 1);
    }
}
