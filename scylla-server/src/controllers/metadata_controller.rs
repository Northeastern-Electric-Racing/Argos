use axum::{
    Extension, Json, Router,
    extract::{DefaultBodyLimit, Path, Query},
    http::StatusCode,
    routing::{get, post, put},
};
use chrono::{DateTime, Utc};
use serde::Deserialize;
use serde_json::value::RawValue;

use crate::{
    ArgosPoolHandle,
    error::ScyllaError,
    metadata_kinds::{KINDS, Kind, MAX_REQUEST_BYTES},
    models::Metadata,
    services::metadata_service::{self, MetadataFilter},
    transformers::metadata_transformer::{
        PublicMetadata, PublicMetadataKind, PublicMetadataPage, read_metadata,
    },
};

const DEFAULT_PAGE_ROWS: u32 = 100;

/// Postgres takes at most 65,535 values in one statement, and each row has four
const MAX_ADDED_RECORDS: usize = 10_000;

/// The routes every kind of metadata shares. A kind to turn off would be refused in `find_kind`, which they all use.
pub fn metadata_router<S>(argos_pool: ArgosPoolHandle) -> Router<S>
where
    S: Clone + Send + Sync + 'static,
{
    Router::new()
        .route("/metadata", get(list_kinds))
        .route("/metadata/{kind}", get(list_metadata))
        .route("/metadata/{kind}/{id}", get(get_metadata))
        .route(
            "/metadata/{kind}/add",
            put(add_metadata).layer(DefaultBodyLimit::max(MAX_REQUEST_BYTES)),
        )
        .route("/metadata/{kind}/delete/{id}", post(delete_metadata))
        .layer(Extension(argos_pool))
}

fn bad_request(reason: String) -> ScyllaError {
    ScyllaError::HttpError(StatusCode::BAD_REQUEST, reason)
}

fn find_kind(name: &str) -> Result<&'static Kind, ScyllaError> {
    Kind::find(name).ok_or_else(|| {
        ScyllaError::HttpError(
            StatusCode::NOT_FOUND,
            format!("There is no metadata kind {name}"),
        )
    })
}

fn time_from_ms(name: &str, time_ms: i64) -> Result<DateTime<Utc>, ScyllaError> {
    DateTime::from_timestamp_millis(time_ms)
        .ok_or_else(|| bad_request(format!("{name} is out of range")))
}

/// list the kinds of metadata, each with an example of its data
pub async fn list_kinds() -> Result<Json<Vec<PublicMetadataKind>>, ScyllaError> {
    KINDS
        .iter()
        .map(PublicMetadataKind::try_from)
        .collect::<Result<Vec<_>, _>>()
        .map(Json)
        .map_err(|e| ScyllaError::HttpError(StatusCode::INTERNAL_SERVER_ERROR, e.to_string()))
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct AddMetadataPayload {
    /// when it happened, or now if left out
    pub time_ms: Option<i64>,
    pub data: Box<RawValue>,
}

/// save records of one kind, all or none, and return their ids
pub async fn add_metadata(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path(kind_name): Path<String>,
    Json(records): Json<Vec<AddMetadataPayload>>,
) -> Result<Json<Vec<i64>>, ScyllaError> {
    let kind = find_kind(&kind_name)?;
    if records.len() > MAX_ADDED_RECORDS {
        return Err(bad_request(format!(
            "Add at most {MAX_ADDED_RECORDS} records at once"
        )));
    }
    let now_ms = Utc::now().timestamp_millis();
    let rows = records
        .into_iter()
        .enumerate()
        .map(|(i, record)| {
            let time = time_from_ms("timeMs", record.time_ms.unwrap_or(now_ms))?;
            kind.new_row(time, record.data)
                .map_err(|reason| bad_request(format!("record {i}: {reason}")))
        })
        .collect::<Result<Vec<_>, _>>()?;

    let mut db = argos_pool.get().await?;
    Ok(Json::from(
        metadata_service::add_metadata(&mut db, &rows).await?,
    ))
}

#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct ListMetadataQuery {
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
    /// a list's `nextPage`
    pub page: Option<String>,
    pub limit: Option<u32>,
}

/// The `page` that starts after a row: its time in microseconds and its id, which sorts rows of the same time
fn page_after(row: &Metadata) -> String {
    format!("{}_{}", row.time.timestamp_micros(), row.id)
}

fn parse_page(page: &str) -> Option<(DateTime<Utc>, i64)> {
    let (time_us, id) = page.split_once('_')?;
    Some((
        DateTime::from_timestamp_micros(time_us.parse().ok()?)?,
        id.parse().ok()?,
    ))
}

/// list one kind's records, newest first, a page at a time
pub async fn list_metadata(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path(kind_name): Path<String>,
    Query(query): Query<ListMetadataQuery>,
) -> Result<Json<PublicMetadataPage>, ScyllaError> {
    let kind = find_kind(&kind_name)?;
    let limit = query
        .limit
        .unwrap_or(DEFAULT_PAGE_ROWS)
        .clamp(1, kind.page_rows());
    let filter = MetadataFilter {
        from: query
            .from_ms
            .map(|ms| time_from_ms("fromMs", ms))
            .transpose()?,
        to: query.to_ms.map(|ms| time_from_ms("toMs", ms)).transpose()?,
        before: query
            .page
            .map(|page| {
                parse_page(&page)
                    .ok_or_else(|| bad_request("page must be a list's nextPage".to_owned()))
            })
            .transpose()?,
        limit,
    };

    let mut db = argos_pool.get().await?;
    let rows = metadata_service::list_metadata(&mut db, kind, filter).await?;
    let next_page = rows
        .last()
        .filter(|_| rows.len() == limit as usize)
        .map(page_after);

    Ok(Json::from(PublicMetadataPage::new(kind, &rows, next_page)))
}

/// get one record given its kind and id
pub async fn get_metadata(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path((kind_name, id)): Path<(String, i64)>,
) -> Result<Json<PublicMetadata>, ScyllaError> {
    let kind = find_kind(&kind_name)?;
    let mut db = argos_pool.get().await?;
    let row = metadata_service::get_metadata(&mut db, kind, id)
        .await?
        .ok_or(ScyllaError::EmptyResult)?;

    read_metadata(kind, &row).map(Json::from).map_err(|e| {
        ScyllaError::HttpError(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("{} {} can't be read: {}", kind.name, e.id, e.reason),
        )
    })
}

/// delete one record given its kind and id
pub async fn delete_metadata(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path((kind_name, id)): Path<(String, i64)>,
) -> Result<Json<String>, ScyllaError> {
    let kind = find_kind(&kind_name)?;
    let mut db = argos_pool.get().await?;
    if !metadata_service::delete_metadata(&mut db, kind, id).await? {
        return Err(ScyllaError::EmptyResult);
    }

    Ok(Json::from("Metadata deleted!".to_owned()))
}
