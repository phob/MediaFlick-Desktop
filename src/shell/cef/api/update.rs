use super::*;
use crate::maintenance::updates::{self, UpdateStatus};

routes! {
    |request|
    GET ["update"] -> UpdateStatus = Ok(updates::status()),
    POST ["update", "install"] -> UpdateStatus =
        changed(updates::install(), "no update is ready to install"),
    POST ["update", "retry"] -> UpdateStatus =
        changed(updates::retry(), "no failed update to try again"),
}

fn changed(accepted: bool, refusal: &str) -> Result<UpdateStatus, ApiResponse> {
    if accepted {
        Ok(updates::status())
    } else {
        Err(ApiResponse::error(409, refusal))
    }
}
