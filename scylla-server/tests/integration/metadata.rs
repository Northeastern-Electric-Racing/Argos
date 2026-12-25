//! The metadata routes, called in-process, against both databases

use std::time::{Duration, Instant};

use crate::test_utils::cleanup_and_prepare;
use axum::{
    Router,
    body::{Body, to_bytes},
    http::{Request, StatusCode},
};
use chrono::DateTime;
use diesel_async::{AsyncConnection, RunQueryDsl, SimpleAsyncConnection};
use scylla_server::{
    ArgosPoolHandle, Database, MetadataPoolHandle, argos_database,
    controllers::metadata_controller::metadata_router,
    error::ScyllaError,
    services::{metadata_service, run_service, track_service},
};
use serde_json::{Value, json};
use tower::ServiceExt;

/// 2026-12-24 14:00 UTC
const START_MS: i64 = 1_798_120_800_000;

struct Api {
    routes: Router,
    metadata_pool: MetadataPoolHandle,
    argos_pool: ArgosPoolHandle,
    car_pool: scylla_server::PoolHandle,
}

impl Api {
    /// The routes on empty databases with the `kinds` added
    async fn with_kinds(kinds: &[&str]) -> Self {
        let (car_pool, argos_pool) = cleanup_and_prepare().await.unwrap();
        let mut db = argos_pool.get().await.unwrap();
        for kind in metadata_service::list_kinds(&mut db).await.unwrap() {
            metadata_service::delete_kind(&mut db, &kind.name)
                .await
                .unwrap();
        }
        drop(db);
        let url = std::env::var("ARGOS_DATABASE_URL").unwrap();
        let metadata_pool = MetadataPoolHandle::default();
        metadata_pool
            .0
            .set(argos_database::build_metadata_pool(&url))
            .unwrap();
        let api = Api {
            routes: metadata_router(metadata_pool.clone()).with_state(car_pool.clone()),
            metadata_pool,
            argos_pool,
            car_pool,
        };
        for kind in kinds {
            let (status, _) = api.send("PUT", &format!("/metadata/{kind}"), None).await;
            assert_eq!(status, StatusCode::OK);
        }
        api
    }

    async fn send(&self, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .body(body.map_or_else(Body::empty, |body| Body::from(body.to_string())))
            .unwrap();
        let response = self.routes.clone().oneshot(request).await.unwrap();
        let status = response.status();
        let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
        let body = serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| Value::String(String::from_utf8_lossy(&bytes).into_owned()));
        (status, body)
    }

    async fn store(&self, kind: &str, records: Value) -> Value {
        let (status, body) = self
            .send("POST", &format!("/metadata/{kind}"), Some(records))
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    async fn read(&self, path_and_query: &str) -> Value {
        let (status, body) = self
            .send("GET", &format!("/metadata/{path_and_query}"), None)
            .await;
        assert_eq!(status, StatusCode::OK, "{body}");
        body
    }

    /// The `n` field of each record read, in the order sent back
    async fn read_ns(&self, path_and_query: &str) -> Vec<i64> {
        self.read(path_and_query).await["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|record| record["data"]["n"].as_i64().unwrap())
            .collect()
    }
}

/// Record `n`, `n` seconds after the start
fn record(n: i64) -> Value {
    json!({ "timeMs": START_MS + n * 1000, "source": "viewer-1", "data": { "n": n } })
}

fn records(ns: std::ops::Range<i64>) -> Value {
    ns.map(record).collect()
}

#[tokio::test]
async fn stored_records_read_back_as_sent_newest_first() {
    let api = Api::with_kinds(&["driver-note"]).await;
    let first = json!({ "timeMs": START_MS as f64 + 0.123, "source": "pit", "data": { "note": "rear steps out", "tags": ["exit", 3], "temp": 21.5 } });
    let second = json!({ "timeMs": START_MS as f64 + 5.0, "source": "", "data": {} });

    let stored = api.store("driver-note", json!([first, second])).await;

    assert_eq!(stored, json!({ "stored": 2, "duplicates": 0 }));
    assert_eq!(
        api.read("driver-note").await,
        json!({ "records": [second, first], "next": null })
    );
}

#[tokio::test]
async fn a_batch_sent_again_is_stored_once() {
    let api = Api::with_kinds(&["lap-times"]).await;
    api.store("lap-times", records(0..3)).await;

    let again = api.store("lap-times", records(0..4)).await;

    assert_eq!(again, json!({ "stored": 1, "duplicates": 3 }));
    assert_eq!(api.read_ns("lap-times").await, [3, 2, 1, 0]);
}

#[tokio::test]
async fn a_batch_past_the_bind_parameter_limit_is_stored() {
    let api = Api::with_kinds(&["bulk"]).await;

    let stored = api.store("bulk", records(0..20_000)).await;

    assert_eq!(stored["stored"], 20_000);
}

#[tokio::test]
async fn an_unknown_kind_is_not_found() {
    let api = Api::with_kinds(&["known"]).await;

    for (method, path, body) in [
        ("POST", "unknown", Some(records(0..1))),
        ("GET", "unknown", None),
        ("GET", "unknown/buckets?field=n&from=0&to=1", None),
        ("POST", "unknown/delete", None),
    ] {
        let (status, _) = api.send(method, &format!("/metadata/{path}"), body).await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{method} {path}");
    }
}

#[tokio::test]
async fn pages_cover_every_record_once_even_at_the_same_time() {
    let api = Api::with_kinds(&["tire-temps"]).await;
    let corners: Value = (0..10)
        .map(|n| json!({ "timeMs": START_MS + n / 4, "source": format!("corner-{}", n % 4), "data": { "n": n } }))
        .collect();
    api.store("tire-temps", corners).await;

    let mut seen = Vec::new();
    let mut query = "tire-temps?limit=3".to_owned();
    loop {
        let page = api.read(&query).await;
        seen.extend(
            page["records"]
                .as_array()
                .unwrap()
                .iter()
                .map(|record| record["data"]["n"].as_i64().unwrap()),
        );
        let Some(next) = page["next"].as_str() else {
            break;
        };
        query = format!("tire-temps?limit=3&before={next}");
    }

    assert_eq!(seen, [9, 8, 7, 6, 5, 4, 3, 2, 1, 0]);
}

#[tokio::test]
async fn records_are_filtered_by_time_source_and_data() {
    let api = Api::with_kinds(&["page-event"]).await;
    api.store("page-event", records(0..6)).await;
    api.store(
        "page-event",
        json!([{ "timeMs": START_MS + 2500, "source": "viewer-2", "data": { "n": 25, "page": "map" } }]),
    )
    .await;

    // from is included, to is not
    let (from, to) = (START_MS + 1000, START_MS + 3000);
    assert_eq!(
        api.read_ns(&format!("page-event?from={from}&to={to}"))
            .await,
        [25, 2, 1]
    );
    assert_eq!(api.read_ns("page-event?source=viewer-2").await, [25]);
    assert_eq!(
        api.read_ns("page-event?where=%7B%22page%22%3A%22map%22%7D")
            .await,
        [25]
    );
}

#[tokio::test]
async fn buckets_summarize_a_numeric_field() {
    let api = Api::with_kinds(&["client-health"]).await;
    api.store("client-health", records(0..10)).await;
    // neither a missing field nor text counts
    api.store(
        "client-health",
        json!([
            { "timeMs": START_MS + 1, "data": { "n": "text" } },
            { "timeMs": START_MS + 2, "data": {} },
        ]),
    )
    .await;

    let buckets = api
        .read(&format!(
            "client-health/buckets?field=n&from={START_MS}&to={}&buckets=2",
            START_MS + 10_000
        ))
        .await;

    assert_eq!(
        buckets,
        json!([
            { "startMs": START_MS as f64, "count": 5, "min": 0.0, "mean": 2.0, "max": 4.0 },
            { "startMs": (START_MS + 5000) as f64, "count": 5, "min": 5.0, "mean": 7.0, "max": 9.0 },
        ])
    );
}

#[tokio::test]
async fn a_run_reads_the_records_between_its_start_and_the_next_runs() -> Result<(), ScyllaError> {
    let api = Api::with_kinds(&["weather"]).await;
    let mut db = api.car_pool.get().await?;
    for (run_id, second) in [(1, 2), (2, 5)] {
        let start = DateTime::from_timestamp_millis(START_MS + second * 1000).unwrap();
        run_service::create_run_with_id(&mut db, start, run_id).await?;
    }
    api.store("weather", records(0..8)).await;

    assert_eq!(api.read_ns("weather?runId=1").await, [4, 3, 2]);
    // the last run has no end yet
    assert_eq!(api.read_ns("weather?runId=2").await, [7, 6, 5]);
    // narrowed further by from and to
    assert_eq!(
        api.read_ns(&format!("weather?runId=1&from={}", START_MS + 4000))
            .await,
        [4]
    );
    let (status, _) = api.send("GET", "/metadata/weather?runId=3", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    Ok(())
}

#[tokio::test]
async fn deleting_a_kind_takes_its_records_and_no_other_kinds() {
    let api = Api::with_kinds(&["dropped", "kept"]).await;
    api.store("dropped", records(0..3)).await;
    api.store("kept", records(0..3)).await;

    let (status, _) = api.send("POST", "/metadata/dropped/delete", None).await;

    assert_eq!(status, StatusCode::OK);
    let (status, _) = api.send("GET", "/metadata/dropped", None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
    assert_eq!(api.read_ns("kept").await, [2, 1, 0]);
    // and added back, it starts empty
    api.send("PUT", "/metadata/dropped", None).await;
    assert!(api.read_ns("dropped").await.is_empty());
}

#[tokio::test]
async fn kinds_are_listed_with_what_they_hold() {
    let api = Api::with_kinds(&["b-empty", "a-full"]).await;
    // adding one again changes nothing
    api.send("PUT", "/metadata/a-full", None).await;
    api.store("a-full", records(0..1000)).await;
    api.argos_pool
        .get()
        .await
        .unwrap()
        .batch_execute("ANALYZE metadata")
        .await
        .unwrap();

    let (_, kinds) = api.send("GET", "/metadata", None).await;

    assert_eq!(kinds.as_array().unwrap().len(), 2, "{kinds}");
    assert_eq!(kinds[0]["name"], "a-full");
    assert_eq!(kinds[0]["approxRecords"], 1000);
    assert!(kinds[0]["bytes"].as_i64().unwrap() > 50_000, "{kinds}");
    assert_eq!(kinds[0]["oldestMs"], START_MS as f64);
    assert_eq!(kinds[0]["newestMs"], (START_MS + 999_000) as f64);
    assert_eq!(kinds[1]["name"], "b-empty");
    assert_eq!(kinds[1]["approxRecords"], 0);
    assert_eq!(kinds[1]["oldestMs"], Value::Null);
}

#[tokio::test]
async fn a_kind_is_added_while_another_is_being_read() -> Result<(), ScyllaError> {
    let api = Api::with_kinds(&["busy"]).await;
    let mut reader = api.argos_pool.get().await?;

    // a transaction that has read the table holds its lock on it until it ends
    let (status, waited) = reader
        .transaction(async |reader| {
            diesel::sql_query("SELECT count(*) FROM metadata")
                .execute(reader)
                .await?;
            let started = Instant::now();
            let (status, _) = api.send("PUT", "/metadata/new", None).await;
            Ok::<_, diesel::result::Error>((status, started.elapsed()))
        })
        .await?;

    assert_eq!(status, StatusCode::OK);
    assert!(waited < Duration::from_secs(1), "waited {waited:?}");
    Ok(())
}

#[tokio::test]
async fn busy_metadata_connections_leave_tracks_alone() -> Result<(), ScyllaError> {
    let api = Api::with_kinds(&["busy"]).await;
    let mut held: Vec<Database<'_>> = Vec::new();
    while let Ok(connection) = api.metadata_pool.get().await {
        held.push(connection);
    }
    assert!(!held.is_empty());

    let started = Instant::now();
    track_service::add_track(&mut api.argos_pool.get().await?, "Accel".to_owned()).await?;
    assert!(started.elapsed() < Duration::from_secs(1));

    // a metadata request gives up instead of queueing behind them
    let (status, _) = api.send("GET", "/metadata/busy", None).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
    drop(held);
    assert!(api.read_ns("busy").await.is_empty());
    Ok(())
}

/// Takes the 10 seconds Postgres gives a metadata query
#[tokio::test]
async fn a_write_that_times_out_can_be_sent_again_but_a_read_should_ask_for_less()
-> Result<(), ScyllaError> {
    let api = Api::with_kinds(&["stalled"]).await;
    let mut blocker = api.argos_pool.get().await?;

    let (read, written) = blocker
        .transaction(async |blocker| {
            blocker
                .batch_execute("LOCK TABLE metadata IN ACCESS EXCLUSIVE MODE")
                .await?;
            Ok::<_, diesel::result::Error>(tokio::join!(
                api.send("GET", "/metadata/stalled", None),
                api.send("POST", "/metadata/stalled", Some(records(0..1))),
            ))
        })
        .await?;

    assert_eq!(read.0, StatusCode::GATEWAY_TIMEOUT, "{}", read.1);
    assert_eq!(written.0, StatusCode::SERVICE_UNAVAILABLE, "{}", written.1);
    assert_eq!(api.store("stalled", records(0..1)).await["stored"], 1);
    Ok(())
}
