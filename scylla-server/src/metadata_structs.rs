use ::serde::Serialize;
use chrono::{DateTime, Utc, serde::ts_milliseconds};
use rustc_hash::FxHashMap;
use std::time::{Duration, Instant};

use crate::track_handler::Place;

pub const DATA_SOCKET_KEY: &str = "data";

#[derive(Serialize, Clone)]
pub struct TotalTimerData {
    #[serde(with = "ts_milliseconds")]
    pub start_time: DateTime<Utc>,
    #[serde(with = "ts_milliseconds")]
    pub end_time: DateTime<Utc>,
}

#[derive(Serialize)]
pub struct TimerData {
    /// the topic being timed
    pub topic: &'static str,
    /// the last time the value changed
    #[serde(with = "ts_milliseconds")]
    pub last_change: DateTime<Utc>,
    /// the value at the above time
    pub last_value: f32,
    /// The total amount of time that a value for this topic has been that value. String value of value stored as key
    pub total_time_per_value_map: FxHashMap<String, Vec<TotalTimerData>>,
}
pub const TIMER_SOCKET_KEY: &str = "timers";
pub const TIMERS_TOPICS: &[&str] = &[
    "BMS/Status/Balancing",
    "BMS/Status/State",
    "BMS/Charging/Control",
];

#[derive(Serialize, PartialEq, Clone, Debug)]
pub enum Node {
    Bms,
    Dti,
    Mpu,
    Charger,
}

#[derive(Serialize, Clone)]
pub struct FaultData {
    /// the node the fault came from
    pub node: Node,
    /// the word describing the fault
    pub name: String,
    /// when the fault occured
    #[serde(with = "ts_milliseconds")]
    pub occured_at: DateTime<Utc>,
    /// when the fault was last seen
    #[serde(with = "ts_milliseconds")]
    pub last_seen: DateTime<Utc>,
    /// whether the fault has stopped recurring, i.e. went unseen for more than [`FAULT_MIN_REG_GAP`]
    pub expired: bool,
    /// when scylla last received the fault, on scylla's own clock; expiry is measured from this
    /// rather than `last_seen`, which is the car's clock
    #[serde(skip)]
    pub last_received: Instant,
}

/// A fault as sent to the client, with where the car was as it began: worked out here, as only scylla has every GPS fix
/// of the run. None for a fault from before the run's first
#[derive(Serialize)]
pub struct PlacedFault<'a> {
    #[serde(flatten)]
    pub fault: &'a FaultData,
    pub place: Option<Place>,
}

pub const FAULT_SOCKET_KEY: &str = "faults";
/// how long a Fault can go unseen before it expires
pub const FAULT_MIN_REG_GAP: Duration = Duration::from_secs(8);

pub const FAULT_BINS: &[&str] = &["DTI/Fault/FaultCode"];
#[must_use]
#[allow(clippy::match_same_arms)]
pub const fn map_dti_flt(index: usize) -> Option<&'static str> {
    match index {
        0 => None,
        1 => Some("Overvoltage"),
        2 => None,
        3 => Some("DRV"),
        4 => Some("ABS_Overcurrent"),
        5 => Some("CTLR_Overtemp"),
        6 => Some("Motor_Overtemp"),
        7 => Some("Sensor_wire"),
        8 => Some("Sensor_general"),
        9 => Some("CAN_command"),
        0x0A => Some("Analog_input"),
        _ => None,
    }
}

pub const METADATA_SOCKET_KEY: &str = "metadata";
