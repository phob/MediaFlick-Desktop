use ts_rs::TS;

use crate::integrations::ai::{self, AiError, AiModel, ProviderConfig, ProviderKind};
use crate::preferences::{AiSettingsView, SaveProviderUpdate};

use super::*;

routes! {
    |services, _request|
    GET ["integrations", "ai"] -> AiSettingsView = ai_settings(services),
    POST ["integrations", "ai", "models"] (body: AiModelsBody) -> AiModelsResponse =
        list_models(services, body),
    PUT ["integrations", "ai"] (body: SaveAiProviderBody) -> AiSettingsView =
        save_provider(services, body),
    DELETE ["integrations", "ai", provider] -> AiSettingsView =
        remove_provider(services, &percent_decode(provider)),
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct AiModelsBody {
    provider: ProviderKind,
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    base_url: Option<String>,
}

#[derive(Serialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct AiModelsResponse {
    models: Vec<AiModel>,
}

#[derive(Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub(super) struct SaveAiProviderBody {
    provider: ProviderKind,
    #[serde(default)]
    api_key: Option<String>,
    #[serde(default)]
    clear_key: bool,
    #[serde(default)]
    base_url: Option<String>,
    model: String,
    #[serde(default)]
    web_search: bool,
}

fn ai_settings(services: &Arc<Services>) -> Result<AiSettingsView, ApiResponse> {
    let scope = session_scope(services)?;
    Ok(services.discovery.ai_settings(scope.account()))
}

fn list_models(
    services: &Arc<Services>,
    body: Body<'_, AiModelsBody>,
) -> Result<AiModelsResponse, ApiResponse> {
    let body = body.decode()?;
    let scope = session_scope(services)?;
    let base_url = resolve_draft_url(services, scope.account(), body.provider, body.base_url);
    let key = resolve_draft_key(
        services,
        scope.account(),
        body.provider,
        body.api_key,
        false,
        base_url.as_deref(),
    );
    let models =
        ai::list_models(body.provider, key.as_deref(), base_url.as_deref()).map_err(ai_failure)?;
    Ok(AiModelsResponse { models })
}

fn save_provider(
    services: &Arc<Services>,
    body: Body<'_, SaveAiProviderBody>,
) -> Result<AiSettingsView, ApiResponse> {
    let body = body.decode()?;
    let scope = session_scope(services)?;
    let model = body.model.trim().to_string();
    let base_url = if body.provider == ProviderKind::Custom {
        let raw = resolve_draft_url(services, scope.account(), body.provider, body.base_url);
        Some(ai::validate_custom_url(raw.as_deref().unwrap_or_default()).map_err(ai_failure)?)
    } else {
        None
    };
    let custom_url_changed = body.provider == ProviderKind::Custom
        && !custom_url_matches_saved(
            services
                .discovery
                .saved_base_url(scope.account(), ProviderKind::Custom)
                .as_deref(),
            base_url.as_deref(),
        );
    let key = resolve_draft_key(
        services,
        scope.account(),
        body.provider,
        body.api_key.clone(),
        body.clear_key,
        base_url.as_deref(),
    );
    let config = ProviderConfig {
        kind: body.provider,
        api_key: key,
        base_url: base_url.clone(),
        model: model.clone(),
        web_search: body.web_search && body.provider.supports_web_search(),
    };
    ai::verify_config(&config).map_err(ai_failure)?;
    let new_key = body
        .api_key
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    let clear_key = body.clear_key || (custom_url_changed && new_key.is_none());
    services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discovery
                .save_provider(
                    live,
                    SaveProviderUpdate {
                        kind: body.provider,
                        api_key: new_key,
                        clear_key,
                        base_url,
                        model,
                        web_search: body.web_search,
                    },
                )
                .map_err(|error| save_failure(&error))
        })?;
    Ok(services.discovery.ai_settings(scope.account()))
}

fn remove_provider(
    services: &Arc<Services>,
    provider_id: &str,
) -> Result<AiSettingsView, ApiResponse> {
    let kind = ProviderKind::from_id(provider_id)
        .ok_or_else(|| ApiResponse::error(400, "unknown AI provider"))?;
    let scope = session_scope(services)?;
    services
        .session
        .commit_if_current(&scope, stale_account_response, |live| {
            services
                .discovery
                .remove_provider(live, kind)
                .map_err(|error| save_failure(&error))
        })?;
    Ok(services.discovery.ai_settings(scope.account()))
}

fn resolve_draft_key(
    services: &Services,
    account: &AccountKey,
    kind: ProviderKind,
    incoming: Option<String>,
    clear_key: bool,
    target_base_url: Option<&str>,
) -> Option<String> {
    resolve_provider_key(
        kind,
        incoming,
        clear_key,
        services.discovery.saved_key(account, kind),
        services.discovery.saved_base_url(account, kind).as_deref(),
        target_base_url,
    )
}

fn resolve_provider_key(
    kind: ProviderKind,
    incoming: Option<String>,
    clear_key: bool,
    saved_key: Option<String>,
    saved_base_url: Option<&str>,
    target_base_url: Option<&str>,
) -> Option<String> {
    if clear_key {
        return None;
    }
    let trimmed = incoming
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    if trimmed.is_some() {
        return trimmed;
    }
    if kind == ProviderKind::Custom && !custom_url_matches_saved(saved_base_url, target_base_url) {
        return None;
    }
    saved_key
}

fn custom_url_matches_saved(saved_base_url: Option<&str>, target_base_url: Option<&str>) -> bool {
    let (Some(saved), Some(target)) = (saved_base_url, target_base_url) else {
        return false;
    };
    matches!(
        (
            ai::validate_custom_url(saved),
            ai::validate_custom_url(target)
        ),
        (Ok(left), Ok(right)) if left == right
    )
}

fn resolve_draft_url(
    services: &Services,
    account: &AccountKey,
    kind: ProviderKind,
    incoming: Option<String>,
) -> Option<String> {
    if kind != ProviderKind::Custom {
        return None;
    }
    let trimmed = incoming
        .map(|value| value.trim().to_string())
        .filter(|value| !value.is_empty());
    trimmed.or_else(|| services.discovery.saved_base_url(account, kind))
}

pub(super) fn ai_failure(error: AiError) -> ApiResponse {
    let status = match error {
        AiError::KeyRejected
        | AiError::NoCredit
        | AiError::Declined
        | AiError::ModelNotFound
        | AiError::InvalidUrl
        | AiError::WebSearchUnsupported => 400,
        AiError::Cancelled => 499,
        AiError::Busy | AiError::Unavailable => 503,
    };
    ApiResponse::error(status, error.to_string())
}

fn save_failure(error: &std::io::Error) -> ApiResponse {
    tracing::error!("could not save AI settings: {error}");
    ApiResponse::error(500, "could not save AI settings")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn custom_saved_key_is_reused_only_for_matching_endpoint() {
        let same = resolve_provider_key(
            ProviderKind::Custom,
            None,
            false,
            Some("sk-old".to_string()),
            Some("http://localhost:11434/v1/"),
            Some("http://localhost:11434/v1"),
        );
        assert_eq!(same.as_deref(), Some("sk-old"));

        let moved = resolve_provider_key(
            ProviderKind::Custom,
            None,
            false,
            Some("sk-old".to_string()),
            Some("http://localhost:11434/v1"),
            Some("https://other.example.com/v1"),
        );
        assert!(moved.is_none());

        let replaced = resolve_provider_key(
            ProviderKind::Custom,
            Some(" sk-new ".to_string()),
            false,
            Some("sk-old".to_string()),
            Some("http://localhost:11434/v1"),
            Some("https://other.example.com/v1"),
        );
        assert_eq!(replaced.as_deref(), Some("sk-new"));
    }
}
