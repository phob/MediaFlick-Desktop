use std::collections::BTreeMap;
use std::io::{self, Read};
use std::path::{Path, PathBuf};
use std::sync::RwLock;

use super::*;
use crate::app::paths;

const MAX_OVERRIDE_BYTES: u64 = 1_048_576;
const LOCALE_META_KEY: &str = "_locale";

static CLI_LOCALE_FILE: RwLock<Option<PathBuf>> = RwLock::new(None);

routes! {
    |request|
    GET ["i18n", "override"] -> LocaleOverride = Ok(current_override()),
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, ts_rs::TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct LocaleOverride {
    pub active: bool,
    pub source_label: Option<String>,
    pub locale: Option<String>,
    pub entries: BTreeMap<String, String>,
    pub parse_error: Option<String>,
}

impl LocaleOverride {
    fn inactive() -> Self {
        Self {
            active: false,
            source_label: None,
            locale: None,
            entries: BTreeMap::new(),
            parse_error: None,
        }
    }

    fn error(source_label: String, message: impl Into<String>) -> Self {
        Self {
            active: true,
            source_label: Some(source_label),
            locale: None,
            entries: BTreeMap::new(),
            parse_error: Some(message.into()),
        }
    }
}

pub(in crate::shell::cef) fn set_cli_locale_file(path: Option<PathBuf>) {
    if let Ok(mut slot) = CLI_LOCALE_FILE.write() {
        *slot = path.filter(|value| !value.as_os_str().is_empty());
    }
}

fn current_override() -> LocaleOverride {
    let cli_path = CLI_LOCALE_FILE.read().ok().and_then(|slot| slot.clone());
    let default_path = paths::locale_override_path();
    read_override(cli_path.as_deref(), &default_path)
}

fn source_label(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .filter(|name| !name.is_empty())
        .unwrap_or_else(|| path.display().to_string())
}

fn read_bounded_utf8(file: std::fs::File) -> Result<String, String> {
    let metadata = file
        .metadata()
        .map_err(|error| format!("Could not read locale file metadata: {error}"))?;
    if !metadata.is_file() {
        return Err("Locale override path is not a regular file".to_string());
    }
    let mut bytes = Vec::new();
    file.take(MAX_OVERRIDE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|error| format!("Could not read locale file: {error}"))?;
    if bytes.len() as u64 > MAX_OVERRIDE_BYTES {
        return Err("Locale override file exceeds the 1 MiB limit".to_string());
    }
    String::from_utf8(bytes).map_err(|_| "Locale override file is not valid UTF-8".to_string())
}

fn parse_locale_tag(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 35 {
        return None;
    }
    let parts: Vec<&str> = trimmed.split(['-', '_']).collect();
    let (&primary, rest) = parts.split_first()?;
    if !(2..=3).contains(&primary.len()) || !primary.bytes().all(|byte| byte.is_ascii_alphabetic())
    {
        return None;
    }
    let mut formatted = Vec::with_capacity(parts.len());
    formatted.push(primary.to_ascii_lowercase());
    for (index, part) in rest.iter().enumerate() {
        if part.is_empty()
            || part.len() > 8
            || !part.bytes().all(|byte| byte.is_ascii_alphanumeric())
        {
            return None;
        }
        if index == 0 && part.len() == 4 && part.bytes().all(|byte| byte.is_ascii_alphabetic()) {
            let mut chars = part.chars();
            let first = chars.next()?.to_ascii_uppercase();
            let tail = chars.as_str().to_ascii_lowercase();
            formatted.push(format!("{first}{tail}"));
        } else if part.len() == 2 && part.bytes().all(|byte| byte.is_ascii_alphabetic()) {
            formatted.push(part.to_ascii_uppercase());
        } else {
            formatted.push(part.to_ascii_lowercase());
        }
    }
    Some(formatted.join("-"))
}

fn parse_override_json(text: &str) -> Result<(Option<String>, BTreeMap<String, String>), String> {
    let parsed: serde_json::Value =
        serde_json::from_str(text).map_err(|error| format!("Invalid JSON: {error}"))?;
    let Some(object) = parsed.as_object() else {
        return Err("Locale override must be a JSON object mapping keys to strings".to_string());
    };
    let mut locale = None;
    let mut entries = BTreeMap::new();
    for (key, value) in object {
        let Some(string_value) = value.as_str() else {
            return Err(format!("Value for key \"{key}\" must be a string"));
        };
        if key == LOCALE_META_KEY {
            let Some(normalized) = parse_locale_tag(string_value) else {
                return Err(format!("Invalid {LOCALE_META_KEY} language tag"));
            };
            locale = Some(normalized);
        } else {
            entries.insert(key.clone(), string_value.to_string());
        }
    }
    Ok((locale, entries))
}

fn read_override(cli_path: Option<&Path>, default_path: &Path) -> LocaleOverride {
    let (path, explicit) = match cli_path {
        Some(path) => (path, true),
        None => (default_path, false),
    };
    let label = source_label(path);
    let file = match std::fs::File::open(path) {
        Ok(file) => file,
        Err(error) if !explicit && error.kind() == io::ErrorKind::NotFound => {
            return LocaleOverride::inactive();
        }
        Err(error) => {
            return LocaleOverride::error(label, format!("Could not open locale file: {error}"));
        }
    };
    let text = match read_bounded_utf8(file) {
        Ok(text) => text,
        Err(error) => return LocaleOverride::error(label, error),
    };
    match parse_override_json(&text) {
        Ok((locale, entries)) => LocaleOverride {
            active: true,
            source_label: Some(label),
            locale,
            entries,
            parse_error: None,
        },
        Err(error) => LocaleOverride::error(label, error),
    }
}

#[cfg(test)]
mod tests {
    use std::io::Write;
    use std::path::PathBuf;

    use super::*;
    use crate::app::ids::random_hex;

    struct ScratchDir {
        root: PathBuf,
    }

    impl ScratchDir {
        fn new() -> Self {
            let root = std::env::temp_dir().join(format!("mediaflick-i18n-test-{}", random_hex(8)));
            std::fs::create_dir_all(&root).expect("scratch dir");
            Self { root }
        }

        fn path(&self, name: &str) -> PathBuf {
            self.root.join(name)
        }

        fn write_bytes(&self, name: &str, bytes: &[u8]) -> PathBuf {
            let path = self.path(name);
            if let Some(parent) = path.parent() {
                std::fs::create_dir_all(parent).expect("parent dir");
            }
            let mut file = std::fs::File::create(&path).expect("create file");
            file.write_all(bytes).expect("write bytes");
            path
        }
    }

    impl Drop for ScratchDir {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.root);
        }
    }

    #[test]
    fn inactive_when_neither_cli_nor_default_override_exists() {
        let scratch = ScratchDir::new();
        let result = read_override(None, &scratch.path("locales/override.json"));
        assert!(!result.active);
        assert_eq!(result.source_label, None);
        assert_eq!(result.locale, None);
        assert!(result.entries.is_empty());
        assert_eq!(result.parse_error, None);
    }

    #[test]
    fn missing_explicit_cli_file_reports_active_with_error() {
        let scratch = ScratchDir::new();
        let cli = scratch.path("missing.json");
        let result = read_override(Some(&cli), &scratch.path("locales/override.json"));
        assert!(result.active);
        assert_eq!(result.source_label.as_deref(), Some("missing.json"));
        assert!(result.entries.is_empty());
        assert!(result.parse_error.is_some());
    }

    #[test]
    fn rejects_file_larger_than_one_mib() {
        let scratch = ScratchDir::new();
        let oversized = vec![b' '; 1_048_577];
        let cli = scratch.write_bytes("huge.json", &oversized);
        let result = read_override(Some(&cli), &scratch.path("locales/override.json"));
        assert!(result.active);
        assert!(result.entries.is_empty());
        let error = result.parse_error.expect("oversized parse error");
        assert!(error.contains("1 MiB"), "{error}");
    }

    #[test]
    fn rejects_directory_invalid_utf8_and_malformed_json() {
        let scratch = ScratchDir::new();
        let dir = scratch.path("folder.json");
        std::fs::create_dir_all(&dir).expect("dir");
        let dir_result = read_override(Some(&dir), &scratch.path("locales/override.json"));
        assert!(dir_result.active);
        assert!(dir_result.entries.is_empty());
        assert!(dir_result.parse_error.is_some());

        let bad_utf8 = scratch.write_bytes("bad-utf8.json", &[0xff, 0xfe, 0x00]);
        let utf8_result = read_override(Some(&bad_utf8), &scratch.path("locales/override.json"));
        assert!(utf8_result.active);
        assert!(utf8_result.entries.is_empty());
        assert!(utf8_result.parse_error.is_some());

        let broken = scratch.write_bytes("broken.json", br#"{"signIn.title": "hi""#);
        let json_result = read_override(Some(&broken), &scratch.path("locales/override.json"));
        assert!(json_result.active);
        assert!(json_result.entries.is_empty());
        assert!(json_result.parse_error.is_some());
    }

    #[test]
    fn rejects_non_object_roots_and_non_string_values() {
        let scratch = ScratchDir::new();
        for (name, raw) in [
            ("array.json", b"[]" as &[u8]),
            ("string.json", b"\"hello\""),
            ("number.json", b"42"),
            ("bool.json", b"true"),
            ("null.json", b"null"),
            ("num-val.json", br#"{"a": 1}"#),
            ("bool-val.json", br#"{"a": false}"#),
            ("null-val.json", br#"{"a": null}"#),
            ("arr-val.json", br#"{"a": ["x"]}"#),
            ("obj-val.json", br#"{"a": {"nested": "x"}}"#),
        ] {
            let path = scratch.write_bytes(name, raw);
            let result = read_override(Some(&path), &scratch.path("locales/override.json"));
            assert!(result.active, "{name}");
            assert!(result.entries.is_empty(), "{name}");
            assert!(result.parse_error.is_some(), "{name} must be rejected");
        }
    }

    #[test]
    fn validates_locale_tag_and_reloads_live_edits() {
        let scratch = ScratchDir::new();
        for invalid in [
            "",
            "   ",
            "../en",
            "a",
            "en--US",
            "en_US_123456789012345678901234567890",
        ] {
            let body = serde_json::json!({ "_locale": invalid, "k": "v" }).to_string();
            let path = scratch.write_bytes("bad-locale.json", body.as_bytes());
            let result = read_override(Some(&path), &scratch.path("locales/override.json"));
            assert!(result.active, "{invalid:?}");
            assert!(result.entries.is_empty(), "{invalid:?}");
            assert!(result.parse_error.is_some(), "{invalid:?} must fail");
        }

        let path = scratch.write_bytes(
            "zh-CN.json",
            br#"{"_locale":"zh_CN","signIn.title":"\u767b\u5f55","settings.title":"\u8bbe\u7f6e"}"#,
        );
        let first = read_override(Some(&path), &scratch.path("locales/override.json"));
        assert!(first.active);
        assert_eq!(first.source_label.as_deref(), Some("zh-CN.json"));
        assert_eq!(first.locale.as_deref(), Some("zh-CN"));
        assert_eq!(first.parse_error, None);
        assert!(!first.entries.contains_key("_locale"));
        assert_eq!(
            first.entries.get("signIn.title").map(String::as_str),
            Some("登录")
        );

        scratch.write_bytes(
            "zh-CN.json",
            br#"{"_locale":"zh-CN","signIn.title":"\u6b22\u8fce\u767b\u5f55"}"#,
        );
        let reloaded = read_override(Some(&path), &scratch.path("locales/override.json"));
        assert_eq!(reloaded.parse_error, None);
        assert_eq!(
            reloaded.entries.get("signIn.title").map(String::as_str),
            Some("欢迎登录")
        );
    }

    #[test]
    fn cli_path_takes_precedence_over_default_data_dir_override() {
        let scratch = ScratchDir::new();
        let default_path = scratch.write_bytes("locales/override.json", br#"{"k":"default"}"#);
        let cli_path = scratch.write_bytes("cli.json", br#"{"k":"cli"}"#);

        let from_default = read_override(None, &default_path);
        assert!(from_default.active);
        assert_eq!(from_default.source_label.as_deref(), Some("override.json"));
        assert_eq!(
            from_default.entries.get("k").map(String::as_str),
            Some("default")
        );

        let from_cli = read_override(Some(&cli_path), &default_path);
        assert!(from_cli.active);
        assert_eq!(from_cli.source_label.as_deref(), Some("cli.json"));
        assert_eq!(from_cli.entries.get("k").map(String::as_str), Some("cli"));
    }

    #[test]
    fn route_responds_with_no_store_even_when_services_are_down() {
        let request = ApiRequest {
            method: "GET".to_string(),
            path: "/api/i18n/override".to_string(),
            query: String::new(),
            body: RawBody::new(Vec::new()),
            range: None,
            cancelled: Arc::new(AtomicBool::new(false)),
        };
        let response = super::super::dispatch(&request, || Err("services down".to_string()));
        assert_eq!(response.status, 200);
        assert_eq!(response.cache_control, NO_STORE);
        let json: serde_json::Value = serde_json::from_slice(&response.body).expect("json");
        assert!(json.get("active").is_some());
        assert!(json.get("entries").is_some());
    }
}
