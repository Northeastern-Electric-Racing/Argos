use std::cmp::Ordering;

use serde::Serialize;

use crate::{ClientData, DataValue};

/// The struct defining the data format sent to the client
#[derive(Serialize, Debug)]
pub struct PublicData {
    #[serde(rename = "time")]
    pub time_ms: i64,
    pub value: DataValue,
}

/// The response of the run data endpoint: the points of one data type in one run,
/// with the downsampling applied to them
#[derive(Serialize, Debug)]
pub struct PublicRunData {
    pub downsampling: DownsamplingInfo,
    pub points: Vec<PublicData>,
}

/// Information about downsampling applied to the dataset
#[derive(Serialize, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DownsamplingInfo {
    pub is_downsampled: bool,
    pub sampling_rate: u32,
    pub original_count: u32,
    pub returned_count: u32,
}

// custom impls to avoid comparing value fields
impl Ord for PublicData {
    fn cmp(&self, other: &Self) -> Ordering {
        self.time_ms.cmp(&other.time_ms)
    }
}

impl PartialOrd for PublicData {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl PartialEq for PublicData {
    fn eq(&self, other: &Self) -> bool {
        self.time_ms == other.time_ms
    }
}

impl Eq for PublicData {}

/// convert the database type to the client type for JSON encoding.
/// Panics on a row with no value, which the table's `data_one_value` check makes impossible.
impl From<crate::models::Data> for PublicData {
    fn from(data: crate::models::Data) -> Self {
        PublicData {
            value: data
                .value()
                .expect("data_one_value guarantees every row has exactly one value"),
            time_ms: chrono::DateTime::from_timestamp_micros(data.time)
                .unwrap()
                .timestamp_millis(),
        }
    }
}

/// convert from the client (socket) type to the client type, for debugging and testing only probably
impl From<ClientData> for PublicData {
    fn from(value: ClientData) -> Self {
        PublicData {
            time_ms: value.timestamp.timestamp_millis(),
            value: value.value,
        }
    }
}
