use axum::{
    Extension, Json, Router,
    extract::{Path, Query, State},
    http::StatusCode,
    routing::{get, post},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::Value;

use crate::{
    Database, MetadataPoolHandle, PoolHandle,
    error::ScyllaError,
    models::MetadataRecord,
    services::{
        metadata_service::{self, RecordFilter},
        run_service,
    },
    transformers::metadata_transformer::{
        PublicMetadataBucket, PublicMetadataKind, PublicMetadataPage, PublicMetadataRecord,
        PublicStoredMetadata,
    },
};

/// Kinds and sources are short labels; Postgres also can't index a source of more than about 2,700 bytes
const MAX_NAME_LEN: usize = 100;
const DEFAULT_PAGE: usize = 100;
const MAX_PAGE: usize = 1000;
const DEFAULT_BUCKETS: i64 = 200;
const MAX_BUCKETS: i64 = 2000;
/// The end of the year 9999
const MAX_TIME_MS: f64 = 253_402_300_799_999.0;

/// The routes for experimental metadata, kept in the argos database. The car database, as the state, only says when
/// a run was
pub fn metadata_router(metadata_pool: MetadataPoolHandle) -> Router<PoolHandle> {
    Router::new()
        .route("/metadata", get(get_kinds))
        .route(
            "/metadata/{kind}",
            get(get_records).post(add_records).put(add_kind),
        )
        .route("/metadata/{kind}/buckets", get(get_buckets))
        .route("/metadata/{kind}/delete", post(delete_kind))
        .layer(Extension(metadata_pool))
}

fn bad_request(reason: impl Into<String>) -> ScyllaError {
    ScyllaError::HttpError(StatusCode::BAD_REQUEST, reason.into())
}

/// What a client should make of a failed metadata query. What it sent is checked before the database sees it, so the
/// failure isn't in the request, and it can send it again
fn query_error(error: &diesel::result::Error) -> ScyllaError {
    ScyllaError::HttpError(
        StatusCode::SERVICE_UNAVAILABLE,
        format!("The argos database failed: {error}"),
    )
}

/// As [`query_error`], but a read that took too long would only do so again
fn read_error(error: &diesel::result::Error) -> ScyllaError {
    if error.to_string().contains("statement timeout") {
        return ScyllaError::HttpError(
            StatusCode::GATEWAY_TIMEOUT,
            "That reads too many records: ask for a shorter time".to_owned(),
        );
    }
    query_error(error)
}

fn time_from_ms(ms: f64) -> Result<DateTime<Utc>, ScyllaError> {
    (0.0..=MAX_TIME_MS)
        .contains(&ms)
        .then(|| DateTime::from_timestamp_micros((ms * 1000.0).round() as i64))
        .flatten()
        .ok_or_else(|| bad_request(format!("{ms} is not a time in milliseconds since 1970")))
}

/// Whether there is a NUL in the text of `value`, which JSON allows and Postgres can't store
fn has_nul(value: &Value) -> bool {
    match value {
        Value::String(text) => text.contains('\0'),
        Value::Array(items) => items.iter().any(has_nul),
        Value::Object(fields) => fields
            .iter()
            .any(|(name, value)| name.contains('\0') || has_nul(value)),
        Value::Null | Value::Bool(_) | Value::Number(_) => false,
    }
}

/// Checks a record as sent
fn record_to_store(record: PublicMetadataRecord) -> Result<MetadataRecord, ScyllaError> {
    let time = time_from_ms(record.time_ms)?;
    if record.source.len() > MAX_NAME_LEN {
        return Err(bad_request(format!(
            "A source is at most {MAX_NAME_LEN} bytes"
        )));
    }
    let data = Value::Object(record.data);
    if record.source.contains('\0') || has_nul(&data) {
        return Err(bad_request("Text can't have a NUL character in it"));
    }
    Ok(MetadataRecord {
        time,
        source: record.source,
        data,
    })
}

async fn kind_id(db: &mut Database<'_>, kind: &str) -> Result<i32, ScyllaError> {
    metadata_service::find_kind(db, kind)
        .await
        .map_err(|err| query_error(&err))?
        .ok_or_else(|| {
            ScyllaError::HttpError(StatusCode::NOT_FOUND, format!("No metadata kind {kind}"))
        })
}

/// list the kinds of metadata
pub async fn get_kinds(
    Extension(metadata_pool): Extension<MetadataPoolHandle>,
) -> Result<Json<Vec<PublicMetadataKind>>, ScyllaError> {
    let mut db = metadata_pool.get().await?;
    let kinds = metadata_service::list_kinds(&mut db)
        .await
        .map_err(|err| query_error(&err))?;

    Ok(Json::from(
        kinds
            .into_iter()
            .map(PublicMetadataKind::from)
            .collect::<Vec<_>>(),
    ))
}

/// start collecting a kind of metadata, if it isn't already
pub async fn add_kind(
    Extension(metadata_pool): Extension<MetadataPoolHandle>,
    Path(kind): Path<String>,
) -> Result<Json<String>, ScyllaError> {
    if kind.len() > MAX_NAME_LEN
        || !kind
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
    {
        return Err(bad_request(format!(
            "A kind's name is at most {MAX_NAME_LEN} lowercase letters, digits and dashes"
        )));
    }
    let mut db = metadata_pool.get().await?;
    metadata_service::add_kind(&mut db, &kind)
        .await
        .map_err(|err| query_error(&err))?;

    Ok(Json::from("Metadata kind added!".to_owned()))
}

/// delete a kind of metadata and all of its records
pub async fn delete_kind(
    Extension(metadata_pool): Extension<MetadataPoolHandle>,
    Path(kind): Path<String>,
) -> Result<Json<String>, ScyllaError> {
    let mut db = metadata_pool.get().await?;
    if !metadata_service::delete_kind(&mut db, &kind)
        .await
        .map_err(|err| query_error(&err))?
    {
        return Err(ScyllaError::EmptyResult);
    }

    Ok(Json::from("Metadata kind deleted!".to_owned()))
}

/// store a batch of records, all or none of them; sending it again after a failure stores nothing twice
pub async fn add_records(
    Extension(metadata_pool): Extension<MetadataPoolHandle>,
    Path(kind): Path<String>,
    Json(records): Json<Vec<PublicMetadataRecord>>,
) -> Result<Json<PublicStoredMetadata>, ScyllaError> {
    let records = records
        .into_iter()
        .map(record_to_store)
        .collect::<Result<Vec<_>, _>>()?;

    let mut db = metadata_pool.get().await?;
    let kind_id = kind_id(&mut db, &kind).await?;
    let stored = metadata_service::add_records(&mut db, kind_id, &records)
        .await
        .map_err(|err| query_error(&err))?;

    Ok(Json::from(PublicStoredMetadata {
        stored,
        duplicates: records.len() - stored,
    }))
}

/// The time to read records from: `from` up to but not including `to`, and within a run if one is given
#[derive(Deserialize)]
pub struct SpanQuery {
    from: Option<f64>,
    to: Option<f64>,
    #[serde(rename = "runId")]
    run_id: Option<i32>,
}

type Span = (Option<DateTime<Utc>>, Option<DateTime<Utc>>);

impl SpanQuery {
    async fn resolve(&self, car_pool: &PoolHandle) -> Result<Span, ScyllaError> {
        let from = self.from.map(time_from_ms).transpose()?;
        let to = self.to.map(time_from_ms).transpose()?;
        let Some(run_id) = self.run_id else {
            return Ok((from, to));
        };
        let (start, end) = run_service::get_run_span(&mut car_pool.get().await?, run_id)
            .await?
            .ok_or(ScyllaError::EmptyResult)?;
        Ok((
            from.max(Some(start)),
            // no end comes before any end as an Option, so not Option's min
            [to, end].into_iter().flatten().min(),
        ))
    }
}

#[derive(Deserialize)]
pub struct RecordsQuery {
    source: Option<String>,
    /// JSON the records' data must contain, such as `{"page":"map"}`
    #[serde(rename = "where")]
    contains: Option<String>,
    limit: Option<usize>,
    /// A page's `next`, to read the page after it
    before: Option<String>,
}

/// Where a page ended: the last record's time in microseconds and its source
fn cursor(last: &MetadataRecord) -> String {
    format!("{}-{}", last.time.timestamp_micros(), last.source)
}

fn parse_cursor(cursor: &str) -> Result<(DateTime<Utc>, String), ScyllaError> {
    cursor
        .split_once('-')
        .and_then(|(time_us, source)| {
            let time = DateTime::from_timestamp_micros(time_us.parse().ok()?)?;
            Some((time, source.to_owned()))
        })
        .ok_or_else(|| bad_request("before must be a page's next"))
}

/// get a page of a kind's records, newest first
pub async fn get_records(
    State(car_pool): State<PoolHandle>,
    Extension(metadata_pool): Extension<MetadataPoolHandle>,
    Path(kind): Path<String>,
    Query(span): Query<SpanQuery>,
    Query(query): Query<RecordsQuery>,
) -> Result<Json<PublicMetadataPage>, ScyllaError> {
    let limit = query.limit.unwrap_or(DEFAULT_PAGE).clamp(1, MAX_PAGE);
    let contains = query
        .contains
        .map(|json| serde_json::from_str::<Value>(&json))
        .transpose()
        .map_err(|err| bad_request(format!("where must be JSON: {err}")))?;
    let before = query.before.as_deref().map(parse_cursor).transpose()?;
    if contains.as_ref().is_some_and(has_nul)
        || query.source.as_deref().is_some_and(|s| s.contains('\0'))
        || before.as_ref().is_some_and(|(_, s)| s.contains('\0'))
    {
        return Err(bad_request("Text can't have a NUL character in it"));
    }
    let (from, to) = span.resolve(&car_pool).await?;

    let mut db = metadata_pool.get().await?;
    let kind_id = kind_id(&mut db, &kind).await?;
    let filter = RecordFilter {
        from,
        to,
        source: query.source,
        contains,
        before,
    };
    // one more than the page, to know whether there is another
    let mut records = metadata_service::get_records(&mut db, kind_id, filter, limit + 1)
        .await
        .map_err(|err| read_error(&err))?;
    let more = records.len() > limit;
    records.truncate(limit);
    let next = records.last().filter(|_| more).map(cursor);

    Ok(Json::from(PublicMetadataPage {
        records: records
            .into_iter()
            .map(PublicMetadataRecord::from)
            .collect(),
        next,
    }))
}

#[derive(Deserialize)]
pub struct BucketsQuery {
    field: String,
    buckets: Option<i64>,
}

/// get a numeric field's count, minimum, mean and maximum over equal spans of time, as a graph of it needs
pub async fn get_buckets(
    State(car_pool): State<PoolHandle>,
    Extension(metadata_pool): Extension<MetadataPoolHandle>,
    Path(kind): Path<String>,
    Query(span): Query<SpanQuery>,
    Query(BucketsQuery { field, buckets }): Query<BucketsQuery>,
) -> Result<Json<Vec<PublicMetadataBucket>>, ScyllaError> {
    if field.contains('\0') {
        return Err(bad_request("Text can't have a NUL character in it"));
    }
    let (Some(from), to) = span.resolve(&car_pool).await? else {
        return Err(bad_request("Buckets need a from, or a runId"));
    };
    let to = to.unwrap_or_else(Utc::now);
    let buckets = buckets.unwrap_or(DEFAULT_BUCKETS).clamp(1, MAX_BUCKETS);
    // both ends are before the year 10000, so this can't overflow
    let span_us = to.timestamp_micros() - from.timestamp_micros();
    // rounded up, so there is never one more than asked for
    let width_us = ((span_us + buckets - 1) / buckets).max(1);

    let mut db = metadata_pool.get().await?;
    let kind_id = kind_id(&mut db, &kind).await?;
    let found = metadata_service::get_buckets(&mut db, kind_id, &field, from, to, width_us)
        .await
        .map_err(|err| read_error(&err))?;

    Ok(Json::from(
        found
            .into_iter()
            .map(PublicMetadataBucket::from)
            .collect::<Vec<_>>(),
    ))
}

#[cfg(test)]
mod tests {
    use axum::{body::Body, http::Request};
    use diesel_async::pooled_connection::AsyncDieselConnectionManager;
    use serde_json::json;
    use tower::ServiceExt;

    use super::*;

    /// Sends a request with neither database there, so only the checks made before them can answer
    async fn status_without_databases(method: &str, uri: &str, body: &Value) -> StatusCode {
        let nowhere = AsyncDieselConnectionManager::new("postgresql://127.0.0.1:1/none");
        let routes = metadata_router(MetadataPoolHandle::default())
            .with_state(PoolHandle::builder().build_unchecked(nowhere));
        let request = Request::builder()
            .method(method)
            .uri(uri)
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        routes.oneshot(request).await.unwrap().status()
    }

    #[tokio::test]
    async fn without_the_argos_database_every_route_is_unavailable() {
        for (method, uri) in [
            ("GET", "/metadata"),
            ("PUT", "/metadata/weather"),
            ("GET", "/metadata/weather"),
            ("GET", "/metadata/weather/buckets?field=airC&from=0"),
            ("POST", "/metadata/weather/delete"),
            ("POST", "/metadata/weather"),
        ] {
            assert_eq!(
                status_without_databases(method, uri, &json!([])).await,
                StatusCode::SERVICE_UNAVAILABLE,
                "{method} {uri}"
            );
        }
    }

    #[tokio::test]
    async fn records_postgres_would_refuse_are_a_bad_request() {
        for record in [
            json!({ "timeMs": -1, "data": {} }),
            json!({ "timeMs": 1e300, "data": {} }),
            json!({ "timeMs": 0, "source": "s".repeat(101), "data": {} }),
            json!({ "timeMs": 0, "source": "a\0b", "data": {} }),
            json!({ "timeMs": 0, "data": { "note": ["a\0b"] } }),
            json!({ "timeMs": 0, "data": { "a\0b": 1 } }),
        ] {
            assert_eq!(
                status_without_databases("POST", "/metadata/weather", &json!([record])).await,
                StatusCode::BAD_REQUEST,
                "{record}"
            );
        }
    }

    #[tokio::test]
    async fn records_of_the_wrong_shape_are_unprocessable() {
        for record in [json!({ "timeMs": 0, "data": 3 }), json!({ "data": {} })] {
            assert_eq!(
                status_without_databases("POST", "/metadata/weather", &json!([record])).await,
                StatusCode::UNPROCESSABLE_ENTITY,
                "{record}"
            );
        }
    }

    #[tokio::test]
    async fn malformed_reads_and_names_are_a_bad_request() {
        for (method, uri) in [
            ("PUT", "/metadata/Tire%20Temps"),
            ("GET", "/metadata/weather?where=page"),
            ("GET", "/metadata/weather?before=yesterday"),
            ("GET", "/metadata/weather?from=noon"),
            ("GET", "/metadata/weather?source=%00"),
            ("GET", "/metadata/weather/buckets?field=airC"),
        ] {
            assert_eq!(
                status_without_databases(method, uri, &json!([])).await,
                StatusCode::BAD_REQUEST,
                "{method} {uri}"
            );
        }
    }
}
