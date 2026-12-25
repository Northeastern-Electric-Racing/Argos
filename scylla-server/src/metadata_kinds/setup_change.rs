use serde::{Deserialize, Serialize};

use super::MetadataKind;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Corner {
    FrontLeft,
    FrontRight,
    RearLeft,
    RearRight,
}

/// A change to the car's setup between Runs, each sort with its own fields
#[derive(Serialize, Deserialize)]
#[serde(
    tag = "part",
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
pub enum SetupChange {
    Tire {
        corner: Corner,
        pressure_kpa: f64,
    },
    Damper {
        corner: Corner,
        rebound_clicks: u8,
        compression_clicks: u8,
    },
    RearWing {
        angle_deg: f64,
    },
}

impl MetadataKind for SetupChange {
    const NAME: &'static str = "setup-change";

    fn example() -> Self {
        SetupChange::Damper {
            corner: Corner::RearLeft,
            rebound_clicks: 8,
            compression_clicks: 5,
        }
    }
}
