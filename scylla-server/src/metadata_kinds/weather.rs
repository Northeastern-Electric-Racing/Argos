use serde::{Deserialize, Serialize};

use super::MetadataKind;

/// One reading from a trackside weather station
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Weather {
    pub air_c: f64,
    pub track_c: f64,
    pub humidity_pct: f64,
    pub wind_kph: f64,
    pub wind_deg: f64,
}

impl MetadataKind for Weather {
    const NAME: &'static str = "weather";

    fn example() -> Self {
        Weather {
            air_c: 18.5,
            track_c: 27.1,
            humidity_pct: 61.0,
            wind_kph: 12.6,
            wind_deg: 240.0,
        }
    }
}
