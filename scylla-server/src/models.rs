use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::Serialize;

use crate::lap_timing::{GeoPoint, TimingLine};

/// Use this struct when querying data
#[derive(Debug, Identifiable, Insertable, Selectable, Serialize, AsChangeset, Queryable)]
#[diesel(table_name = crate::schema::data)]
#[diesel(belongs_to(DataType, foreign_key = dataTypeName))]
#[diesel(check_for_backend(diesel::pg::Pg))]
#[diesel(primary_key(dataTypeName, time))]
pub struct Data {
    pub values: Vec<Option<f32>>,
    pub time: i64,
    pub dataTypeName: String,
    pub runId: i32,
}

/// Use this struct when inserting data.
///
/// This struct is required because Diesel must infer Arrays as Array<Nullable<T>>,
/// and to query such types our signature for values must be Vec<Option<f32>>,
/// but the overhead of mapping Vec<f32> to Vec<Option<f32>> is non-negligible.
#[derive(Insertable)]
#[diesel(table_name = crate::schema::data)]
#[diesel(belongs_to(DataType, foreign_key = dataTypeName))]
#[diesel(check_for_backend(diesel::pg::Pg))]
#[diesel(primary_key(dataTypeName, time))]
pub struct DataInsert {
    pub values: Vec<f32>,
    pub dataTypeName: String,
    pub time: i64,
    pub runId: i32,
}

#[derive(Queryable, Debug, Identifiable, Insertable, Selectable, Serialize, AsChangeset)]
#[diesel(table_name = crate::schema::data_type)]
#[diesel(primary_key(name))]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct DataType {
    pub name: String,
    pub unit: String,
}

#[derive(Queryable, Debug, Identifiable, Insertable, Selectable, Serialize, AsChangeset)]
#[diesel(table_name = crate::schema::run)]
#[diesel(primary_key(runId))]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct Run {
    pub runId: i32,
    pub driverName: String,
    pub locationName: String,
    pub notes: String,
    pub time: DateTime<Utc>,
}

#[derive(Queryable, Debug, Identifiable, Selectable)]
#[diesel(table_name = crate::argos_schema::track)]
#[diesel(primary_key(id))]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct Track {
    pub id: i32,
    pub name: String,
    pub startLine: Option<Vec<Option<f64>>>,
    pub finishLine: Option<Vec<Option<f64>>>,
}

/// A line's `[a.lat, a.lon, b.lat, b.lon]` column; no line is NULL
#[must_use]
pub fn line_to_column(line: Option<TimingLine>) -> Option<Vec<f64>> {
    line.map(|TimingLine { a, b }| vec![a.lat, a.lon, b.lat, b.lon])
}

/// The inverse of `line_to_column`
#[must_use]
pub fn line_from_column(column: Option<&[Option<f64>]>) -> Option<TimingLine> {
    let [Some(a_lat), Some(a_lon), Some(b_lat), Some(b_lon)] = *column? else {
        return None;
    };
    Some(TimingLine {
        a: GeoPoint {
            lat: a_lat,
            lon: a_lon,
        },
        b: GeoPoint {
            lat: b_lat,
            lon: b_lon,
        },
    })
}

/// Use this struct when saving a run's laps
#[derive(Insertable, Debug)]
#[diesel(table_name = crate::argos_schema::lap)]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct NewLap {
    pub runId: i32,
    pub trackId: i32,
    pub startMs: f64,
    pub endMs: f64,
}

/// One record of experimental metadata; its kind is known by where it was read from
#[derive(Queryable, Debug, Selectable)]
#[diesel(table_name = crate::argos_schema::metadata)]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct MetadataRecord {
    pub time: DateTime<Utc>,
    pub source: String,
    pub data: serde_json::Value,
}

/// A kind of metadata and what it holds
#[derive(QueryableByName, Debug)]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct MetadataKindSummary {
    #[diesel(sql_type = diesel::sql_types::Text)]
    pub name: String,
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    pub approxRecords: i64,
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    pub bytes: i64,
    #[diesel(sql_type = diesel::sql_types::Nullable<diesel::sql_types::Timestamptz>)]
    pub oldest: Option<DateTime<Utc>>,
    #[diesel(sql_type = diesel::sql_types::Nullable<diesel::sql_types::Timestamptz>)]
    pub newest: Option<DateTime<Utc>>,
}

/// A numeric field's values over one span of time
#[derive(QueryableByName, Debug)]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct MetadataBucket {
    #[diesel(sql_type = diesel::sql_types::Timestamptz)]
    pub start: DateTime<Utc>,
    #[diesel(sql_type = diesel::sql_types::BigInt)]
    pub count: i64,
    #[diesel(sql_type = diesel::sql_types::Double)]
    pub min: f64,
    #[diesel(sql_type = diesel::sql_types::Double)]
    pub mean: f64,
    #[diesel(sql_type = diesel::sql_types::Double)]
    pub max: f64,
}
