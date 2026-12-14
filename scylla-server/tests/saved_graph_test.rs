use axum::{Extension, Json, http::StatusCode};
use scylla_server::{
    ArgosPoolHandle,
    controllers::saved_graph_controller::{self, SaveGraphPayload},
    error::ScyllaError,
};
use serde_json::{Value, json};

/// Saves with no argos database, so only the checks made before it can answer
async fn save_without_database(name: &str, graph: Value) -> Result<(), ScyllaError> {
    saved_graph_controller::save_graph(
        Extension(ArgosPoolHandle::default()),
        Json(SaveGraphPayload {
            name: name.to_owned(),
            graph,
        }),
    )
    .await
    .map(|_| ())
}

#[tokio::test]
async fn a_blank_name_is_rejected_before_the_database() {
    let saved = save_without_database("  ", json!({ "series": [] })).await;

    assert!(matches!(
        saved,
        Err(ScyllaError::HttpError(StatusCode::BAD_REQUEST, _))
    ));
}

#[tokio::test]
async fn a_graph_that_is_not_an_object_is_rejected_before_the_database() {
    let saved = save_without_database("Accel", json!([1, 2, 3])).await;

    assert!(matches!(
        saved,
        Err(ScyllaError::HttpError(StatusCode::BAD_REQUEST, _))
    ));
}

#[tokio::test]
async fn a_valid_graph_reaches_the_database() {
    let saved = save_without_database("Accel", json!({ "series": [] })).await;

    assert!(matches!(
        saved,
        Err(ScyllaError::HttpError(StatusCode::SERVICE_UNAVAILABLE, _))
    ));
}

#[test]
fn an_exported_file_parses_as_a_save_payload() {
    let exported = r#"{"id":4,"name":"Accel","savedAt":1712345678901,"graph":{"series":[]}}"#;

    let payload: SaveGraphPayload = serde_json::from_str(exported).unwrap();

    assert_eq!(payload.name, "Accel");
    assert_eq!(payload.graph, json!({ "series": [] }));
}
