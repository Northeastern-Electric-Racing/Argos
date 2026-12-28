use axum::{
    Extension,
    extract::{Json, Path},
    http::StatusCode,
};
use axum_extra::extract::Query;
use serde::Deserialize;
use tokio::sync::mpsc;
use tracing::info;

use crate::{
    SirenSendable, error::ScyllaError, proto::command_data, zenoh_processor::ZenohSessionOpen,
};

/// the prefix for the calypso topic, so topic of cmd is this plus the key appended on
pub const CALYPSO_BIDIR_CMD_PREFIX: &str = "Calypso/Bidir/Command/";

#[derive(Deserialize, Debug)]
pub struct ConfigRequest {
    pub data: Option<Vec<f32>>,
}

/// Sends a configuration to the car over siren
/// * `key` - The key of the configuration, as defined in the cangen YAML
/// * `data_query` - The data of the configuration, a URI query list of data=<f32>.  If empty or too short, filled with cangen `YAMl` defaults
/// * `send_siren` - The channel to the siren publisher used to send the data
/// * `zenoh_session_open` - Whether the siren publisher's session is open, without which the car can't hear the command
///
/// More info: This follows the specification of sending a `command_data` object over siren to topic `CALYPSO_BIDIR_CMD_PREFIX`/<key>
pub async fn send_config_command(
    Path(key): Path<String>,
    Query(data_query): Query<ConfigRequest>,
    Extension(send_siren): Extension<mpsc::Sender<SirenSendable>>,
    Extension(zenoh_session_open): Extension<ZenohSessionOpen>,
) -> Result<Json<String>, ScyllaError> {
    if !zenoh_session_open.is_open() {
        return Err(ScyllaError::HttpError(
            StatusCode::SERVICE_UNAVAILABLE,
            "Not connected to Zenoh yet, so the car can't hear commands".to_string(),
        ));
    }

    info!(
        "Sending car config with key: {}, and values: {:?}",
        key, data_query.data
    );

    // the protobuf calypso converts into CAN
    let mut payload = command_data::CommandData::new();
    // empty "data" in the protobuf tells calypso to use the default value
    if let Some(data) = data_query.data {
        payload.data = data;
    }

    if send_siren
        .send(SirenSendable {
            command_data: payload,
            topic: format!("{CALYPSO_BIDIR_CMD_PREFIX}{key}"),
        })
        .await
        .is_err()
    {
        return Err(ScyllaError::SirenError(
            "Message could not be transferred!".to_string(),
        ));
    }

    Ok(Json::from(
        "Successfully sent message to publish queue".to_string(),
    ))
}

#[derive(Deserialize, Debug)]
pub struct PasswordBody {
    password: String,
}

pub async fn authenticate_password(
    Extension(password): Extension<String>,
    payload: Json<PasswordBody>,
) -> Result<Json<String>, ScyllaError> {
    if payload.password != password {
        return Err(ScyllaError::HttpError(
            StatusCode::UNAUTHORIZED,
            "Incorrect Password".to_string(),
        ));
    }
    Ok(Json::from("Successfully Authenticated".to_string()))
}

#[cfg(test)]
mod tests {
    use axum::response::IntoResponse;

    use super::*;

    async fn send_fan_command(
        send_siren: mpsc::Sender<SirenSendable>,
        zenoh_session_open: ZenohSessionOpen,
    ) -> Result<Json<String>, ScyllaError> {
        send_config_command(
            Path("fan".to_owned()),
            Query(ConfigRequest { data: None }),
            Extension(send_siren),
            Extension(zenoh_session_open),
        )
        .await
    }

    #[tokio::test]
    async fn commands_are_refused_before_zenoh_connects() {
        let (send, mut recv) = mpsc::channel(1);

        let res = send_fan_command(send, ZenohSessionOpen::default()).await;

        assert_eq!(
            res.unwrap_err().into_response().status(),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert!(
            recv.try_recv().is_err(),
            "queued a command the car can't hear"
        );
    }

    #[tokio::test]
    async fn commands_are_queued_once_zenoh_connects() {
        let (send, mut recv) = mpsc::channel(1);
        let session_open = ZenohSessionOpen::default();
        session_open.set(true);

        let _ = send_fan_command(send, session_open).await.unwrap();

        assert_eq!(
            recv.try_recv().unwrap().topic,
            format!("{CALYPSO_BIDIR_CMD_PREFIX}fan")
        );
    }
}
