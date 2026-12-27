use chrono::{DateTime, Utc};
use diesel::prelude::*;
use serde::Serialize;

use crate::{
    DataValue,
    lap_timing::{GeoPoint, TimingLine},
};

/// Use this struct when querying data
#[derive(Debug, Identifiable, Insertable, Selectable, Serialize, AsChangeset, Queryable)]
#[diesel(table_name = crate::schema::data)]
#[diesel(belongs_to(DataType, foreign_key = dataTypeName))]
#[diesel(check_for_backend(diesel::pg::Pg))]
#[diesel(primary_key(dataTypeName, time))]
pub struct Data {
    pub time: i64,
    pub dataTypeName: String,
    pub runId: i32,
    /// Set for float datapoints; exactly one of `float_value` and `int_value` is set
    pub float_value: Option<f32>,
    /// Set for int datapoints; exactly one of `float_value` and `int_value` is set
    pub int_value: Option<i32>,
}

impl Data {
    /// The datapoint's value; `None` only if the row breaks the table's one-value check
    #[must_use]
    pub fn value(&self) -> Option<DataValue> {
        DataValue::from_columns(self.float_value, self.int_value)
    }
}

/// Use this struct when inserting data
#[derive(Insertable)]
#[diesel(table_name = crate::schema::data)]
#[diesel(belongs_to(DataType, foreign_key = dataTypeName))]
#[diesel(check_for_backend(diesel::pg::Pg))]
#[diesel(primary_key(dataTypeName, time))]
pub struct DataInsert {
    pub dataTypeName: String,
    pub time: i64,
    pub runId: i32,
    pub float_value: Option<f32>,
    pub int_value: Option<i32>,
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
