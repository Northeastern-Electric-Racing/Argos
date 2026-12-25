use chrono::{DateTime, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use crate::models::{MetadataBucket, MetadataKindSummary, MetadataRecord};

/// A time in milliseconds since the epoch, to the microsecond as it is stored
fn to_ms(time: DateTime<Utc>) -> f64 {
    time.timestamp_micros() as f64 / 1000.0
}

/// A metadata record as sent to scylla and read back
#[derive(Serialize, Deserialize, Debug)]
pub struct PublicMetadataRecord {
    #[serde(rename = "timeMs")]
    pub time_ms: f64,
    #[serde(default)]
    pub source: String,
    pub data: Map<String, Value>,
}

impl From<MetadataRecord> for PublicMetadataRecord {
    fn from(value: MetadataRecord) -> Self {
        PublicMetadataRecord {
            time_ms: to_ms(value.time),
            source: value.source,
            data: match value.data {
                Value::Object(data) => data,
                // only objects are stored
                _ => Map::new(),
            },
        }
    }
}

/// A page of a kind's records, newest first
#[derive(Serialize, Debug)]
pub struct PublicMetadataPage {
    pub records: Vec<PublicMetadataRecord>,
    /// The `before` that reads the next page, or null on the last one
    pub next: Option<String>,
}

/// How much of a batch was new
#[derive(Serialize, Debug)]
pub struct PublicStoredMetadata {
    pub stored: usize,
    /// Records already stored with the same time and source, which were left as they are
    pub duplicates: usize,
}

/// A kind of metadata and what it holds
#[derive(Serialize, Debug)]
pub struct PublicMetadataKind {
    pub name: String,
    #[serde(rename = "approxRecords")]
    pub approx_records: i64,
    pub bytes: i64,
    #[serde(rename = "oldestMs")]
    pub oldest_ms: Option<f64>,
    #[serde(rename = "newestMs")]
    pub newest_ms: Option<f64>,
}

impl From<MetadataKindSummary> for PublicMetadataKind {
    fn from(value: MetadataKindSummary) -> Self {
        PublicMetadataKind {
            name: value.name,
            approx_records: value.approxRecords,
            bytes: value.bytes,
            oldest_ms: value.oldest.map(to_ms),
            newest_ms: value.newest.map(to_ms),
        }
    }
}

/// A numeric field's values over one span of time
#[derive(Serialize, Debug)]
pub struct PublicMetadataBucket {
    #[serde(rename = "startMs")]
    pub start_ms: f64,
    pub count: i64,
    pub min: f64,
    pub mean: f64,
    pub max: f64,
}

impl From<MetadataBucket> for PublicMetadataBucket {
    fn from(value: MetadataBucket) -> Self {
        PublicMetadataBucket {
            start_ms: to_ms(value.start),
            count: value.count,
            min: value.min,
            mean: value.mean,
            max: value.max,
        }
    }
}
