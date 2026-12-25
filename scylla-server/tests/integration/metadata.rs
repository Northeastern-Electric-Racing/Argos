use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode, header::CONTENT_TYPE},
};
use diesel_async::RunQueryDsl;
use scylla_server::{
    ArgosPoolHandle, controllers::metadata_controller::metadata_router, metadata_kinds::KINDS,
};
use serde_json::{Value, json};
use tower::ServiceExt;

use crate::test_utils::cleanup_and_prepare;

const NOON_MS: i64 = 1_712_345_678_901;

async fn prepare() -> (Router, ArgosPoolHandle) {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    (metadata_router(argos_pool.clone()), argos_pool)
}

async fn call(app: &Router, method: &str, uri: &str, body: Body) -> (StatusCode, Value) {
    let request = Request::builder()
        .method(method)
        .uri(uri)
        .header(CONTENT_TYPE, "application/json")
        .body(body)
        .unwrap();
    let response = app.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body = serde_json::from_slice(&body)
        .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&body).into_owned()));
    (status, body)
}

async fn get(app: &Router, uri: &str) -> Value {
    let (status, body) = call(app, "GET", uri, Body::empty()).await;
    assert_eq!(status, StatusCode::OK, "{uri}: {body}");
    body
}

/// Adds records and returns their ids
async fn add(app: &Router, kind: &str, records: Value) -> Vec<i64> {
    let uri = format!("/metadata/{kind}/add");
    let (status, body) = call(app, "PUT", &uri, Body::from(records.to_string())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    serde_json::from_value(body).unwrap()
}

fn note(time_ms: i64, text: &str) -> Value {
    json!({ "timeMs": time_ms, "data": { "text": text } })
}

fn texts(page: &Value) -> Vec<&str> {
    page["records"]
        .as_array()
        .unwrap()
        .iter()
        .map(|record| record["data"]["text"].as_str().unwrap())
        .collect()
}

/// Saves a row behind the API's back, as an older scylla or a hand-run query would have
async fn insert_row(argos_pool: &ArgosPoolHandle, kind: &str, version: i16, payload: &Value) {
    let mut db = argos_pool.get().await.unwrap();
    diesel::sql_query(format!(
        r#"INSERT INTO "metadata" ("time", "version", "kind", "payload") VALUES (now(), {version}, '{kind}', '{payload}')"#
    ))
    .execute(&mut db)
    .await
    .unwrap();
}

#[tokio::test]
async fn test_every_kind_is_saved_and_read_back_without_code_of_its_own() {
    let (app, _) = prepare().await;

    for kind in KINDS {
        let example: Value = serde_json::from_str(kind.example().unwrap().get()).unwrap();
        let ids = add(
            &app,
            kind.name,
            json!([{ "timeMs": NOON_MS, "data": example }]),
        )
        .await;

        let saved = json!({ "id": ids[0], "timeMs": NOON_MS, "data": example });
        let one = get(&app, &format!("/metadata/{}/{}", kind.name, ids[0])).await;
        let page = get(&app, &format!("/metadata/{}", kind.name)).await;
        assert_eq!(one, saved);
        assert_eq!(page["records"], json!([saved]));
        assert_eq!(page["unreadable"], json!([]));
    }
}

#[tokio::test]
async fn test_a_list_is_one_kinds_rows_newest_first_within_the_times_given() {
    let (app, _) = prepare().await;
    add(
        &app,
        "pit-note",
        json!([
            note(NOON_MS + 2, "third"),
            note(NOON_MS, "first"),
            note(NOON_MS + 1, "second"),
        ]),
    )
    .await;
    let weather = KINDS.iter().find(|kind| kind.name == "weather").unwrap();
    let example: Value = serde_json::from_str(weather.example().unwrap().get()).unwrap();
    add(
        &app,
        "weather",
        json!([{ "timeMs": NOON_MS + 1, "data": example }]),
    )
    .await;

    let all = get(&app, "/metadata/pit-note").await;
    let middle = NOON_MS + 1;
    let from = get(&app, &format!("/metadata/pit-note?fromMs={middle}")).await;
    let to = get(&app, &format!("/metadata/pit-note?toMs={middle}")).await;

    assert_eq!(texts(&all), ["third", "second", "first"]);
    assert_eq!(texts(&from), ["third", "second"]);
    assert_eq!(texts(&to), ["second", "first"]);
}

#[tokio::test]
async fn test_pages_give_every_row_once_even_at_the_same_time() {
    let (app, _) = prepare().await;
    let records: Vec<Value> = (0..7).map(|i| note(NOON_MS, &i.to_string())).collect();
    add(&app, "pit-note", json!(records)).await;

    let mut seen: Vec<String> = vec![];
    let mut uri = "/metadata/pit-note?limit=3".to_owned();
    loop {
        let page = get(&app, &uri).await;
        seen.extend(texts(&page).into_iter().map(ToOwned::to_owned));
        let Some(next) = page["nextPage"].as_str() else {
            break;
        };
        uri = format!("/metadata/pit-note?limit=3&page={next}");
    }

    assert_eq!(seen, ["6", "5", "4", "3", "2", "1", "0"]);
}

#[tokio::test]
async fn test_a_record_without_a_time_is_saved_as_now() {
    let (app, _) = prepare().await;
    let before = chrono::Utc::now().timestamp_millis();

    add(
        &app,
        "pit-note",
        json!([{ "data": { "text": "Just now" } }]),
    )
    .await;

    let page = get(&app, "/metadata/pit-note").await;
    let time_ms = page["records"][0]["timeMs"].as_i64().unwrap();
    assert!((before..=chrono::Utc::now().timestamp_millis()).contains(&time_ms));
}

#[tokio::test]
async fn test_a_row_that_does_not_fit_its_kind_is_reported_beside_the_rest() {
    let (app, argos_pool) = prepare().await;
    add(&app, "pit-note", json!([note(NOON_MS, "Good")])).await;
    insert_row(&argos_pool, "pit-note", 1, &json!({ "note": "Old shape" })).await;

    let page = get(&app, "/metadata/pit-note").await;
    let bad = &page["unreadable"][0];
    let (status, _) = call(
        &app,
        "GET",
        &format!("/metadata/pit-note/{}", bad["id"]),
        Body::empty(),
    )
    .await;

    assert_eq!(texts(&page), ["Good"]);
    assert_eq!(bad["version"], 1);
    assert!(bad["reason"].as_str().unwrap().contains("note"));
    assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
}

#[tokio::test]
async fn test_rows_saved_before_a_kind_changed_read_in_its_current_shape() {
    let (app, argos_pool) = prepare().await;
    let old = json!({ "airC": 18.5, "trackC": 27.1, "humidityPct": 61.0, "windKph": 36.0, "windDeg": 240.0 });
    insert_row(&argos_pool, "weather", 1, &old).await;
    // version 1's shape saved as version 2, as if the kind had changed without a new version
    insert_row(&argos_pool, "weather", 2, &old).await;
    insert_row(&argos_pool, "weather", 3, &old).await;

    let page = get(&app, "/metadata/weather").await;

    assert_eq!(page["records"].as_array().unwrap().len(), 1);
    assert_eq!(page["records"][0]["data"]["windMps"], 10.0);
    assert_eq!(page["records"][0]["data"]["windKph"], Value::Null);
    let reasons: Vec<&str> = page["unreadable"]
        .as_array()
        .unwrap()
        .iter()
        .map(|row| row["reason"].as_str().unwrap())
        .collect();
    assert!(reasons[0].contains("newer scylla"), "{}", reasons[0]);
    assert!(reasons[1].contains("windKph"), "{}", reasons[1]);
}

#[tokio::test]
async fn test_text_postgres_cannot_hold_saves_none_of_the_request() {
    let (app, _) = prepare().await;

    let (status, body) = call(
        &app,
        "PUT",
        "/metadata/pit-note/add",
        Body::from(json!([note(NOON_MS, "Good"), note(NOON_MS, "nul \0")]).to_string()),
    )
    .await;

    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(get(&app, "/metadata/pit-note").await["records"], json!([]));
}

#[tokio::test]
async fn test_adding_nothing_saves_nothing() {
    let (app, _) = prepare().await;

    assert_eq!(add(&app, "pit-note", json!([])).await, [0_i64; 0]);
    assert_eq!(get(&app, "/metadata/pit-note").await["records"], json!([]));
}

#[tokio::test]
async fn test_a_megabyte_payload_comes_back_as_it_was_sent() {
    let (app, _) = prepare().await;
    let samples: Vec<[f32; 3]> = (0..50_000)
        .map(|i| [(i as f32 / 50.0).sin(), (i as f32 / 70.0).cos(), 9.81])
        .collect();
    let capture = json!({ "mountedOn": "Upright", "sampleRateHz": 10_000.0, "samples": samples });
    let sent = json!([{ "data": capture }]).to_string();
    assert!(sent.len() > 1_000_000);

    let ids: Vec<i64> = add(
        &app,
        "vibration-capture",
        serde_json::from_str(&sent).unwrap(),
    )
    .await;

    let one = get(&app, &format!("/metadata/vibration-capture/{}", ids[0])).await;
    let as_f32 = |value: &Value| -> Vec<[f32; 3]> {
        serde_json::from_value(value["samples"].clone()).unwrap()
    };
    assert_eq!(as_f32(&one["data"]), samples);
}

#[tokio::test]
async fn test_a_row_is_only_found_and_deleted_through_its_own_kind() {
    let (app, _) = prepare().await;
    let id = add(&app, "pit-note", json!([note(NOON_MS, "Keep")])).await[0];
    let delete = |kind: &str| format!("/metadata/{kind}/delete/{id}");

    let (wrong_get, _) = call(
        &app,
        "GET",
        &format!("/metadata/weather/{id}"),
        Body::empty(),
    )
    .await;
    let (wrong_delete, _) = call(&app, "POST", &delete("weather"), Body::empty()).await;
    let (deleted, _) = call(&app, "POST", &delete("pit-note"), Body::empty()).await;
    let (again, _) = call(&app, "POST", &delete("pit-note"), Body::empty()).await;

    assert_eq!(wrong_get, StatusCode::NOT_FOUND);
    assert_eq!(wrong_delete, StatusCode::NOT_FOUND);
    assert_eq!(deleted, StatusCode::OK);
    assert_eq!(again, StatusCode::NOT_FOUND);
}
