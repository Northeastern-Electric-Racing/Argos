use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::CONTENT_TYPE},
};
use scylla_server::{
    ArgosPoolHandle, controllers::metadata_controller::metadata_router, metadata_kinds::KINDS,
};
use serde_json::{Value, json};
use tower::ServiceExt;

/// Calls the routes with no argos database, so only what is answered before it can succeed
async fn call(method: &str, uri: &str, body: Body) -> (StatusCode, String) {
    let app: Router = metadata_router(ArgosPoolHandle::default());
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header(CONTENT_TYPE, "application/json")
        .body(body)
        .unwrap();
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, String::from_utf8(body.to_vec()).unwrap())
}

async fn add(kind: &str, records: Value) -> (StatusCode, String) {
    call(
        "PUT",
        &format!("/metadata/{kind}/add"),
        Body::from(records.to_string()),
    )
    .await
}

#[tokio::test]
async fn the_kinds_are_listed_with_an_example_of_each() {
    let (status, body) = call("GET", "/metadata", Body::empty()).await;

    assert_eq!(status, StatusCode::OK);
    let kinds: Vec<Value> = serde_json::from_str(&body).unwrap();
    assert_eq!(kinds.len(), KINDS.len());
    assert_eq!(kinds[0]["name"], "pit-note");
    assert_eq!(kinds[0]["version"], 1);
    assert!(kinds[0]["example"]["text"].is_string());
}

#[tokio::test]
async fn an_unknown_kind_is_not_found() {
    for (method, uri) in [
        ("GET", "/metadata/nope"),
        ("GET", "/metadata/nope/1"),
        ("POST", "/metadata/nope/delete/1"),
    ] {
        let (status, body) = call(method, uri, Body::empty()).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}");
        assert!(body.contains("nope"), "{body}");
    }
    let (status, _) = add("nope", json!([{ "data": {} }])).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn one_bad_record_refuses_the_whole_request_before_the_database() {
    let good = json!({ "data": { "text": "Fine" } });

    let (status, body) = add("pit-note", json!([good, { "data": { "txt": "Typo" } }])).await;

    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        body.contains("record 1") && body.contains("unknown field `txt`"),
        "{body}"
    );
}

#[tokio::test]
async fn a_time_no_calendar_reaches_is_refused() {
    let (status, body) = add(
        "pit-note",
        json!([{ "timeMs": i64::MAX, "data": { "text": "Fine" } }]),
    )
    .await;

    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(body.contains("timeMs"), "{body}");
}

#[tokio::test]
async fn a_page_that_did_not_come_from_a_list_is_refused() {
    let (status, _) = call("GET", "/metadata/pit-note?page=2", Body::empty()).await;

    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn good_records_reach_the_database() {
    let (status, _) = add("pit-note", json!([{ "data": { "text": "Fine" } }])).await;

    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
}

#[tokio::test]
async fn a_payload_over_axums_default_limit_is_let_through() {
    let samples = vec![[1.234_567, 2.345_678, 3.456_789]; 90_000];
    let records = json!([{
        "data": { "mountedOn": "Upright", "sampleRateHz": 10_000, "samples": samples }
    }]);
    assert!(records.to_string().len() > 2 * 1024 * 1024);

    let (status, body) = add("vibration-capture", records).await;

    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
}
