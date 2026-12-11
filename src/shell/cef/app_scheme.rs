use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, PoisonError};

use cef::*;

use super::api::{self, ApiRequest, ApiResponse, RawBody};
use super::api_pool;

pub const APP_SCHEME: &str = "mediaflick-desktop";
pub const APP_HOST: &str = "app";
pub const APP_URL: &str = "mediaflick-desktop://app/";

pub fn is_app_url(url: &str) -> bool {
    url.strip_prefix("mediaflick-desktop://")
        .and_then(|rest| rest.split(['/', '?', '#']).next())
        .is_some_and(|host| host.eq_ignore_ascii_case(APP_HOST))
}

pub fn register() {
    let mut factory = AppSchemeHandlerFactory::new();
    let registered = register_scheme_handler_factory(
        Some(&CefString::from(APP_SCHEME)),
        Some(&CefString::from(APP_HOST)),
        Some(&mut factory),
    );
    if registered == 0 {
        tracing::error!(target: "app.scheme", "failed to register the app scheme handler");
    } else {
        tracing::debug!(target: "app.scheme", url = APP_URL, "app scheme handler registered");
    }
}

fn split_url(url: &str) -> (String, String) {
    let without_scheme = url
        .strip_prefix("mediaflick-desktop://")
        .unwrap_or(url)
        .split('#')
        .next()
        .unwrap_or_default();
    let after_host = match without_scheme.find('/') {
        Some(index) => &without_scheme[index..],
        None => "/",
    };
    match after_host.split_once('?') {
        Some((path, query)) => (path.to_string(), query.to_string()),
        None => (after_host.to_string(), String::new()),
    }
}

fn read_post_body(request: &Request) -> Vec<u8> {
    let Some(post_data) = request.post_data() else {
        return Vec::new();
    };
    let count = post_data.element_count();
    if count == 0 {
        return Vec::new();
    }
    let mut elements = vec![None; count];
    post_data.elements(Some(&mut elements));
    let mut body = Vec::new();
    for element in elements.into_iter().flatten() {
        let count = element.bytes_count();
        if count == 0 {
            continue;
        }
        let mut buffer = vec![0u8; count];
        let read = element.bytes(count, buffer.as_mut_ptr());
        buffer.truncate(read);
        body.extend_from_slice(&buffer);
    }
    body
}

fn request_header(request: &Request, name: &str) -> Option<String> {
    let mut headers = CefStringMultimap::new();
    request.header_map(Some(&mut headers));
    headers.into_iter().find_map(|(key, values)| {
        key.eq_ignore_ascii_case(name)
            .then(|| values.into_iter().next())
            .flatten()
    })
}

#[derive(Default)]
pub(super) struct ResponseState {
    pub(super) response: Option<ApiResponse>,
    pub(super) offset: usize,
}

wrap_scheme_handler_factory! {
    struct AppSchemeHandlerFactory;

    impl SchemeHandlerFactory {
        fn create(
            &self,
            _browser: Option<&mut Browser>,
            _frame: Option<&mut Frame>,
            _scheme_name: Option<&CefString>,
            request: Option<&mut Request>,
        ) -> Option<ResourceHandler> {
            let request = request?;
            let url = CefString::from(&request.url()).to_string();
            let (path, query) = split_url(&url);
            let cancelled = Arc::new(AtomicBool::new(false));
            let api_request = ApiRequest {
                method: CefString::from(&request.method()).to_string(),
                path,
                query,
                body: RawBody::new(read_post_body(request)),
                range: request_header(request, "Range"),
                cancelled: cancelled.clone(),
            };
            Some(AppResourceHandler::new(
                api_request,
                cancelled,
                Arc::new(Mutex::new(ResponseState::default())),
                Arc::new(Mutex::new(None)),
            ))
        }
    }
}

pub(super) fn store_response(
    request: &ApiRequest,
    state: &Mutex<ResponseState>,
    response: ApiResponse,
) {
    if response.status >= 400 {
        tracing::debug!(
            target: "app.scheme",
            method = %request.method,
            path = %request.path,
            status = response.status,
            "app request failed"
        );
    }
    if let Ok(mut guard) = state.lock() {
        guard.response = Some(response);
        guard.offset = 0;
    }
}

wrap_resource_handler! {
    struct AppResourceHandler {
        request: ApiRequest,
        cancelled: Arc<AtomicBool>,
        state: Arc<Mutex<ResponseState>>,
        callback: Arc<Mutex<Option<Callback>>>,
    }

    impl ResourceHandler {
        fn cancel(&self) {
            self.cancelled.store(true, Ordering::Release);
            let callback = self
                .callback
                .lock()
                .unwrap_or_else(PoisonError::into_inner)
                .take();
            if let Some(callback) = callback {
                callback.cancel();
            }
        }

        fn open(
            &self,
            _request: Option<&mut Request>,
            handle_request: Option<&mut i32>,
            callback: Option<&mut Callback>,
        ) -> i32 {
            debug_assert_eq!(currently_on(ThreadId::UI), 0);
            debug_assert_eq!(currently_on(ThreadId::IO), 0);

            if let Some(response) = api::try_static_asset(&self.request.path) {
                store_response(&self.request, &self.state, response);
                if let Some(handle_request) = handle_request {
                    *handle_request = 1;
                }
                return 1;
            }

            let Some(callback) = callback else {
                let response = api::handle(&self.request);
                store_response(&self.request, &self.state, response);
                if let Some(handle_request) = handle_request {
                    *handle_request = 1;
                }
                return 1;
            };

            if self.cancelled.load(Ordering::Acquire) {
                if let Some(handle_request) = handle_request {
                    *handle_request = 1;
                }
                return 0;
            }

            {
                let mut slot = self
                    .callback
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner);
                *slot = Some(callback.clone());
            }
            if self.cancelled.load(Ordering::Acquire) {
                let pending = self
                    .callback
                    .lock()
                    .unwrap_or_else(PoisonError::into_inner)
                    .take();
                if let Some(pending) = pending {
                    pending.cancel();
                }
                if let Some(handle_request) = handle_request {
                    *handle_request = 1;
                }
                return 0;
            }

            if let Some(handle_request) = handle_request {
                *handle_request = 0;
            }
            api_pool::submit(api_pool::ApiJob {
                request: self.request.clone(),
                state: Arc::clone(&self.state),
                callback: Arc::clone(&self.callback),
            });
            1
        }

        fn response_headers(
            &self,
            response: Option<&mut Response>,
            response_length: Option<&mut i64>,
            _redirect_url: Option<&mut CefString>,
        ) {
            let Some(response) = response else {
                return;
            };
            let guard = self.state.lock().ok();
            let prepared = guard.as_deref().and_then(|state| state.response.as_ref());
            let (status, content_type, cache_control, headers, length) = match prepared {
                Some(prepared) => (
                    prepared.status,
                    prepared.content_type.as_str(),
                    prepared.cache_control,
                    prepared.headers.as_slice(),
                    prepared.body.len(),
                ),
                None => (
                    500,
                    "text/plain; charset=utf-8",
                    "no-store",
                    [].as_slice(),
                    0,
                ),
            };

            response.set_status(i32::from(status));
            response.set_status_text(Some(&CefString::from(status_text(status))));
            let (mime_type, charset) = split_content_type(content_type);
            response.set_mime_type(Some(&CefString::from(mime_type)));
            if let Some(charset) = charset {
                response.set_charset(Some(&CefString::from(charset)));
            }
            response.set_header_by_name(
                Some(&CefString::from("Cache-Control")),
                Some(&CefString::from(cache_control)),
                1,
            );
            response.set_header_by_name(
                Some(&CefString::from("Content-Security-Policy")),
                Some(&CefString::from(CONTENT_SECURITY_POLICY)),
                1,
            );
            for (name, value) in headers {
                response.set_header_by_name(
                    Some(&CefString::from(name.as_str())),
                    Some(&CefString::from(value.as_str())),
                    1,
                );
            }
            drop(guard);
            if let Some(response_length) = response_length {
                *response_length = length as i64;
            }
        }

        #[allow(clippy::not_unsafe_ptr_arg_deref)]
        fn read(
            &self,
            data_out: *mut u8,
            bytes_to_read: i32,
            bytes_read: Option<&mut i32>,
            _callback: Option<&mut ResourceReadCallback>,
        ) -> i32 {
            let Some(bytes_read) = bytes_read else {
                return 0;
            };
            *bytes_read = 0;
            if bytes_to_read < 1 || data_out.is_null() {
                return 0;
            }
            let Ok(mut state) = self.state.lock() else {
                return 0;
            };
            let Some(response) = &state.response else {
                return 0;
            };
            let remaining = response.body.len().saturating_sub(state.offset);
            if remaining == 0 {
                return 0;
            }
            let count = remaining.min(bytes_to_read as usize);
            let start = state.offset;
            // SAFETY: CEF guarantees `data_out` points at `bytes_to_read`
            // writable bytes, and `count` never exceeds that.
            unsafe {
                std::ptr::copy_nonoverlapping(
                    response.body[start..start + count].as_ptr(),
                    data_out,
                    count,
                );
            }
            state.offset += count;
            *bytes_read = count as i32;
            1
        }
    }
}

const CONTENT_SECURITY_POLICY: &str = "default-src 'self'; \
img-src 'self' data: blob: mediaflick-desktop://window-ready; \
style-src 'self' 'unsafe-inline' blob:; font-src 'self' data: blob:; media-src 'self' blob:; \
script-src 'self'; \
connect-src 'self' mediaflick-desktop:; \
frame-src mediaflick-desktop: blob: https://www.youtube-nocookie.com; \
object-src 'none'; base-uri 'none'; form-action 'none'";

fn split_content_type(content_type: &str) -> (&str, Option<&str>) {
    match content_type.split_once("; charset=") {
        Some((mime_type, charset)) => (mime_type.trim(), Some(charset.trim())),
        None => (content_type.trim(), None),
    }
}

fn status_text(status: u16) -> &'static str {
    match status {
        200 => "OK",
        206 => "Partial Content",
        400 => "Bad Request",
        401 => "Unauthorized",
        403 => "Forbidden",
        404 => "Not Found",
        409 => "Conflict",
        416 => "Range Not Satisfiable",
        500 => "Internal Server Error",
        502 => "Bad Gateway",
        503 => "Service Unavailable",
        _ => "Error",
    }
}

#[cfg(test)]
mod tests {
    use super::{APP_URL, is_app_url};

    #[test]
    fn only_the_app_host_is_served_by_this_handler() {
        assert!(is_app_url(APP_URL));
        assert!(is_app_url("mediaflick-desktop://app/api/items?limit=1"));
        assert!(is_app_url("mediaflick-desktop://APP/app.js"));
        assert!(!is_app_url("mediaflick-desktop://client-settings?token=x"));
        assert!(!is_app_url("mediaflick-desktop://app-exit"));
        assert!(!is_app_url("http://server:8096/web/"));
    }
}
