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

/// A graph saved through scylla; its points are in its lines' blocks
#[derive(Queryable, Debug, Identifiable, Selectable)]
#[diesel(table_name = crate::argos_schema::saved_graph)]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct SavedGraph {
    pub id: i32,
    pub name: String,
    pub source: String,
    pub savedAt: DateTime<Utc>,
}

/// One value of one topic in a saved graph, without its points
#[derive(Queryable, Debug, Identifiable, Selectable, Associations)]
#[diesel(table_name = crate::argos_schema::saved_line)]
#[diesel(belongs_to(SavedGraph, foreign_key = graphId))]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct SavedLine {
    pub id: i32,
    pub graphId: i32,
    pub topic: String,
    pub unit: String,
    pub valueIndex: i32,
    pub pointCount: i32,
    pub startMs: f64,
    pub endMs: f64,
}

/// Use this struct when inserting a saved graph's line; Postgres picks its id
#[derive(Insertable)]
#[diesel(table_name = crate::argos_schema::saved_line)]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct NewSavedLine<'a> {
    pub graphId: i32,
    pub topic: &'a str,
    pub unit: &'a str,
    pub valueIndex: i32,
    pub pointCount: i32,
    pub startMs: f64,
    pub endMs: f64,
}

/// A run of a saved line's points, packed (`saved_points::pack`)
#[derive(Queryable, Insertable, Selectable)]
#[diesel(table_name = crate::argos_schema::saved_block)]
#[diesel(check_for_backend(diesel::pg::Pg))]
pub struct SavedBlock {
    pub lineId: i32,
    pub seq: i32,
    pub fromMs: f64,
    pub toMs: f64,
    pub points: Vec<u8>,
}
