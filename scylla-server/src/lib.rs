use std::{
    sync::{Arc, OnceLock},
    time::Duration,
};

use axum::http::StatusCode;
use chrono::serde::ts_milliseconds;
use diesel_async::pooled_connection::{AsyncDieselConnectionManager, PoolError};

use crate::error::ScyllaError;

pub mod argos_database;
pub mod controllers;
pub mod error;
pub mod lap_timing;
pub mod services;

pub mod argos_inserter;
pub mod db_handler;
pub mod zenoh_processor;

pub mod metadata_structs;
pub mod rule_structs;
pub mod socket_handler;
pub mod socket_subscriptions;
pub mod track_handler;

#[allow(non_snake_case)]
pub mod argos_schema;
#[allow(non_snake_case)]
pub mod models;
#[allow(non_snake_case)]
pub mod schema;

#[allow(clippy::pedantic)]
pub mod proto;

pub mod transformers;

/// The type descriptor of the database passed to the middlelayer through axum state
pub type Database<'a> =
    diesel_async::pooled_connection::bb8::PooledConnection<'a, diesel_async::AsyncPgConnection>;

pub type PoolHandle = diesel_async::pooled_connection::bb8::Pool<diesel_async::AsyncPgConnection>;

/// A pool of connections to `database_url`, as scylla uses for each of its databases
pub async fn build_pool(database_url: &str) -> Result<PoolHandle, PoolError> {
    PoolHandle::builder()
        .max_size(10)
        .min_idle(Some(2))
        .max_lifetime(Some(Duration::from_hours(24)))
        .idle_timeout(Some(Duration::from_mins(2)))
        .build(AsyncDieselConnectionManager::new(database_url))
        .await
}

/// The argos database's pool, set once scylla connects to it, which it keeps trying in the background.
/// Its own type so routes can take it as an extension beside the car pool state.
#[derive(Clone, Default)]
pub struct ArgosPoolHandle(pub Arc<OnceLock<PoolHandle>>);

impl ArgosPoolHandle {
    pub async fn get(&self) -> Result<Database<'_>, ScyllaError> {
        let Some(pool) = self.0.get() else {
            return Err(ScyllaError::HttpError(
                StatusCode::SERVICE_UNAVAILABLE,
                "The argos database is unavailable".to_owned(),
            ));
        };
        Ok(pool.get().await?)
    }
}

#[derive(clap::ValueEnum, Debug, PartialEq, Copy, Clone, Default)]
#[repr(u8)]
#[clap(rename_all = "kebab_case")]
pub enum RateLimitMode {
    /// static rate limiting based on a set value
    Static,
    /// no rate limiting
    #[default]
    None,
}
impl TryFrom<u8> for RateLimitMode {
    type Error = &'static str;

    fn try_from(value: u8) -> Result<Self, Self::Error> {
        match value {
            0 => Ok(RateLimitMode::Static),
            1 => Ok(RateLimitMode::None),
            _ => Err("Invalid enum!"),
        }
    }
}

// GLOBAL VARIABLES

/// Atomic to keep track the current run id across EVERYTHING (very scary)
pub static RUN_ID: std::sync::atomic::AtomicI32 = std::sync::atomic::AtomicI32::new(-1);

/// true if data upload (batching) should be disabled
pub static DATA_UPLOAD_DISABLE: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(false);

/// the amount of time in between batch upserts
pub static BATCH_UPSERT_TIME: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(10);

/// the `RateLimitMode` to use
pub static RATE_LIMIT_MODE: std::sync::atomic::AtomicU8 = std::sync::atomic::AtomicU8::new(1);
/// the value to rate limit in static mode, (in ms)
pub static STATIC_RATE_LIMIT_VALUE: std::sync::atomic::AtomicU16 =
    std::sync::atomic::AtomicU16::new(100);

/// the percentage of messages to discard in send over the socket to the client
pub static SOCKET_DISCARD_PERCENT: std::sync::atomic::AtomicU8 =
    std::sync::atomic::AtomicU8::new(0);

/// One datapoint's value, from the protobuf's `oneof data` and stored in the `float_value` or `int_value` column.
///
/// Serializes as a plain JSON number, so ints reach the client exactly (an `f32` holds integers only up to 2^24).
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
#[serde(untagged)]
pub enum DataValue {
    Float(f32),
    Int(i32),
}

impl DataValue {
    /// The value as an `f64`, which holds every `f32` and `i32` exactly
    #[must_use]
    pub fn as_f64(self) -> f64 {
        match self {
            DataValue::Float(f) => f64::from(f),
            DataValue::Int(i) => f64::from(i),
        }
    }

    /// The value as an `f32`, for code that only does float math on it; large ints lose precision
    #[must_use]
    pub fn as_f32(self) -> f32 {
        match self {
            DataValue::Float(f) => f,
            DataValue::Int(i) => i as f32,
        }
    }

    /// The `(float_value, int_value)` columns, exactly one of which is set
    #[must_use]
    pub fn into_columns(self) -> (Option<f32>, Option<i32>) {
        match self {
            DataValue::Float(f) => (Some(f), None),
            DataValue::Int(i) => (None, Some(i)),
        }
    }

    /// The inverse of [`DataValue::into_columns`]; `None` if neither column is set
    #[must_use]
    pub fn from_columns(float_value: Option<f32>, int_value: Option<i32>) -> Option<Self> {
        float_value
            .map(DataValue::Float)
            .or(int_value.map(DataValue::Int))
    }
}

impl From<proto::serverdata::server_data::Data> for DataValue {
    fn from(data: proto::serverdata::server_data::Data) -> Self {
        use proto::serverdata::server_data::Data;
        match data {
            Data::ValF(f) => DataValue::Float(f),
            Data::ValI(i) => DataValue::Int(i),
        }
    }
}

impl From<proto::playback_data::playback_data::Data> for DataValue {
    fn from(data: proto::playback_data::playback_data::Data) -> Self {
        use proto::playback_data::playback_data::Data;
        match data {
            Data::ValF(f) => DataValue::Float(f),
            Data::ValI(i) => DataValue::Int(i),
        }
    }
}

/// Serializes one value as a one-element array, the `values` shape the client reads today.
/// Drop this once the client reads a single typed value.
pub fn serialize_as_values<S: serde::Serializer>(
    value: &DataValue,
    serializer: S,
) -> Result<S::Ok, S::Error> {
    serializer.collect_seq(std::iter::once(value))
}

/// Represents the client data
/// This has the dual purposes of
/// * - representing the packet sent over the socket for live data
/// * - representing the struct for the service layer to unpack for insertion
///     Note: node name is only considered for database storage and convenience, it is not serialized in a socket packet
#[derive(serde::Serialize, Clone, Debug)]
pub struct ClientData {
    #[serde(rename = "runId")]
    pub run_id: i32,
    pub name: String,
    pub unit: String,
    /// Sent to the client as `values: [value]`
    #[serde(rename = "values", serialize_with = "serialize_as_values")]
    pub value: DataValue,
    /// Client expects time in milliseconds, so serialize as such
    #[serde(with = "ts_milliseconds")]
    pub timestamp: chrono::DateTime<chrono::Utc>,
}

/// this is the main conversion code to insert data.
///
/// it is essential this conversion does no re-allocate
impl From<ClientData> for models::DataInsert {
    fn from(val: ClientData) -> Self {
        let (float_value, int_value) = val.value.into_columns();
        models::DataInsert {
            dataTypeName: val.name,
            time: val.timestamp.timestamp_micros(),
            runId: val.run_id,
            float_value,
            int_value,
        }
    }
}

/// A sendable, for now command data only
pub struct SirenSendable {
    pub command_data: proto::command_data::CommandData,
    pub topic: String,
}
