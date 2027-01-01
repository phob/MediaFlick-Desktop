use serde_json::{Value, json};

use super::client::{ApiError, JellyfinClient};
use super::model::{AuthenticationResult, PublicSystemInfo, QuickConnectResult, UserAccess};

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Credentials {
    pub token: String,
    pub user_id: String,
    pub user_name: String,
    pub server_id: String,
    pub access: UserAccess,
}

impl Credentials {
    fn from_result(result: AuthenticationResult) -> Result<Self, ApiError> {
        let user = result
            .user
            .filter(|user| !user.id.trim().is_empty())
            .ok_or_else(|| ApiError::Decode("authentication response had no user".to_string()))?;
        if result.access_token.trim().is_empty() {
            return Err(ApiError::Decode(
                "authentication response had no access token".to_string(),
            ));
        }
        if result.server_id.trim().is_empty() {
            return Err(ApiError::Decode(
                "authentication response had no server id".to_string(),
            ));
        }
        let access = UserAccess::of(user.policy.as_ref());
        Ok(Self {
            token: result.access_token,
            user_id: user.id,
            user_name: user.name,
            server_id: result.server_id,
            access,
        })
    }
}

pub fn public_system_info(client: &JellyfinClient) -> Result<PublicSystemInfo, ApiError> {
    client.get_json("/System/Info/Public", &[])
}

pub fn authenticate_by_name(
    client: &JellyfinClient,
    username: &str,
    password: &str,
) -> Result<Credentials, ApiError> {
    let body = json!({ "Username": username, "Pw": password });
    let result: AuthenticationResult = client.post_json("/Users/AuthenticateByName", &[], &body)?;
    Credentials::from_result(result)
}

pub fn quick_connect_enabled(client: &JellyfinClient) -> bool {
    client
        .get_json::<Value>("/QuickConnect/Enabled", &[])
        .map(|value| value.as_bool().unwrap_or(false))
        .unwrap_or(false)
}

pub fn quick_connect_initiate(client: &JellyfinClient) -> Result<QuickConnectResult, ApiError> {
    match client.post_json::<Value, QuickConnectResult>("/QuickConnect/Initiate", &[], &json!({})) {
        Ok(result) => Ok(result),
        Err(ApiError::Status { status }) if status == 404 || status == 405 => {
            client.get_json("/QuickConnect/Initiate", &[])
        }
        Err(error) => Err(error),
    }
}

pub fn quick_connect_state(
    client: &JellyfinClient,
    secret: &str,
) -> Result<QuickConnectResult, ApiError> {
    client.get_json("/QuickConnect/Connect", &[("secret", secret.to_string())])
}

pub fn authenticate_with_quick_connect(
    client: &JellyfinClient,
    secret: &str,
) -> Result<Credentials, ApiError> {
    let body = json!({ "Secret": secret });
    let result: AuthenticationResult =
        client.post_json("/Users/AuthenticateWithQuickConnect", &[], &body)?;
    Credentials::from_result(result)
}

pub fn logout(client: &JellyfinClient) -> Result<(), ApiError> {
    client.post_empty("/Sessions/Logout", &[], &json!({}))
}

#[cfg(test)]
mod tests {
    use super::Credentials;
    use crate::jellyfin::api::client::ApiError;
    use crate::jellyfin::api::model::AuthenticationResult;

    fn result(json: &str) -> Result<Credentials, ApiError> {
        Credentials::from_result(serde_json::from_str::<AuthenticationResult>(json).unwrap())
    }

    #[test]
    fn a_user_without_a_policy_is_treated_as_restricted() {
        let credentials =
            result(r#"{"AccessToken":"tok","ServerId":"srv","User":{"Id":"uid","Name":"pho"}}"#)
                .expect("credentials");
        assert!(credentials.access.restricted);
        assert!(!credentials.access.administrator);
    }

    #[test]
    fn the_administrator_flag_comes_from_the_policy() {
        let administrator = result(
            r#"{"AccessToken":"tok","ServerId":"srv","User":{"Id":"uid","Name":"wn-admin","Policy":{"IsAdministrator":true,"IsHidden":true,"IsDisabled":false,"BlockedTags":[],"EnableAllFolders":true,"EnabledFolders":[],"BlockUnratedItems":[]}}}"#,
        )
        .expect("credentials");
        let demo = result(
            r#"{"AccessToken":"tok","ServerId":"srv","User":{"Id":"uid","Name":"demo","Policy":{"IsAdministrator":false,"IsHidden":false,"IsDisabled":false,"BlockedTags":[],"EnableAllFolders":true,"EnabledFolders":[],"BlockUnratedItems":[]}}}"#,
        )
        .expect("credentials");
        let unspecified = result(
            r#"{"AccessToken":"tok","ServerId":"srv","User":{"Id":"uid","Name":"pho","Policy":{"EnableAllFolders":true}}}"#,
        )
        .expect("credentials");

        assert!(administrator.access.administrator);
        assert!(!demo.access.administrator);
        assert!(!unspecified.access.administrator);
        assert!(!administrator.access.restricted && !demo.access.restricted);
    }

    fn restricted(policy: &str) -> bool {
        result(&format!(
            r#"{{"AccessToken":"tok","ServerId":"srv","User":{{"Id":"uid","Name":"kid","Policy":{policy}}}}}"#
        ))
        .expect("credentials")
        .access
        .restricted
    }

    #[test]
    fn an_account_limited_only_by_allowed_tags_is_restricted() {
        assert!(restricted(
            r#"{"IsAdministrator":false,"BlockedTags":[],"AllowedTags":["kids"],"EnableAllFolders":true,"EnabledFolders":[],"BlockUnratedItems":[]}"#
        ));
        assert!(!restricted(
            r#"{"IsAdministrator":false,"BlockedTags":[],"AllowedTags":[],"EnableAllFolders":true,"EnabledFolders":[],"BlockUnratedItems":[]}"#
        ));
    }

    #[test]
    fn an_administrator_with_a_catalog_limit_is_restricted_like_anyone_else() {
        assert!(restricted(
            r#"{"IsAdministrator":true,"BlockedTags":[],"AllowedTags":["kids"],"EnableAllFolders":true,"EnabledFolders":[],"BlockUnratedItems":[]}"#
        ));
    }

    #[test]
    fn a_folder_list_only_restricts_while_all_folders_is_off() {
        assert!(!restricted(
            r#"{"EnableAllFolders":true,"EnabledFolders":["f137a2dd21bbc1b99aa5c0f6bf02a805"]}"#
        ));
        assert!(restricted(
            r#"{"EnableAllFolders":false,"EnabledFolders":["f137a2dd21bbc1b99aa5c0f6bf02a805"]}"#
        ));
        assert!(restricted(
            r#"{"EnableAllFolders":false,"EnabledFolders":[]}"#
        ));
    }

    #[test]
    fn rejects_results_without_a_token_user_or_server() {
        assert!(matches!(
            result(r#"{"AccessToken":"","User":{"Id":"uid"}}"#),
            Err(ApiError::Decode(_))
        ));
        assert!(matches!(
            result(r#"{"AccessToken":"tok"}"#),
            Err(ApiError::Decode(_))
        ));
        assert!(matches!(
            result(r#"{"AccessToken":"tok","User":{"Id":"  "}}"#),
            Err(ApiError::Decode(_))
        ));
        assert!(matches!(
            result(r#"{"AccessToken":"tok","User":{"Id":"uid"}}"#),
            Err(ApiError::Decode(_))
        ));
        assert!(matches!(
            result(r#"{"AccessToken":"tok","ServerId":" ","User":{"Id":"uid"}}"#),
            Err(ApiError::Decode(_))
        ));
    }
}
