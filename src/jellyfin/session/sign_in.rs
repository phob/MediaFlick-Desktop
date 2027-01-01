use super::{ApiError, JellyfinClient, ServerVersion, auth};
use crate::jellyfin::api::transport::TransportKind;
use crate::preferences::{default_to_https, normalize_server_url};

pub(super) fn sign_in_url(server_url: &str) -> Result<String, ApiError> {
    normalize_server_url(server_url)
        .map(|server| default_to_https(&server))
        .ok_or(ApiError::NotConfigured)
}

pub(super) fn find_server(
    server_url: &str,
    client_for: impl Fn(&str) -> JellyfinClient,
) -> Result<(String, String, ServerVersion), ApiError> {
    let typed = normalize_server_url(server_url).ok_or(ApiError::NotConfigured)?;
    let https_url = default_to_https(&typed);
    if https_url == typed {
        let (name, version) = identify(&client_for(&typed).refusing_redirects())?;
        return Ok((typed, name, version));
    }
    let https_error = match identify(&client_for(&https_url).probing()) {
        Ok((name, version)) => return Ok((https_url, name, version)),
        Err(ApiError::Transport(error)) if error.kind == TransportKind::NoConnection => {
            ApiError::Transport(error)
        }
        Err(error) => return Err(suggest_http(error)),
    };
    let http_url = format!("http://{typed}");
    match identify(&client_for(&http_url).probing()) {
        Ok((name, version)) => Ok((http_url, name, version)),
        Err(ApiError::Transport(_) | ApiError::Redirected) => Err(https_error),
        Err(error) => Err(error),
    }
}

fn suggest_http(error: ApiError) -> ApiError {
    match error {
        ApiError::Transport(_)
        | ApiError::Decode(_)
        | ApiError::Unauthorized
        | ApiError::Status { status: 400..500 } => ApiError::NotOverHttps(Box::new(error)),
        _ => error,
    }
}

fn identify(client: &JellyfinClient) -> Result<(String, ServerVersion), ApiError> {
    let info = auth::public_system_info(client)?;
    let version = info.version.ok_or_else(|| {
        ApiError::Decode(
            "the server did not report its Jellyfin version; if it is starting up, try again in a moment"
                .to_string(),
        )
    })?;
    Ok((info.server_name, version))
}

pub(super) fn require_supported(client: &JellyfinClient) -> Result<(), ApiError> {
    let (_, version) = identify(client)?;
    match version.short_of(ServerVersion::DESKTOP_MINIMUM) {
        Some(too_old) => Err(ApiError::ServerTooOld(too_old)),
        None => Ok(()),
    }
}

#[cfg(test)]
mod tests;
