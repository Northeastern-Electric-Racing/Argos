use serde::{Deserialize, Serialize};

use super::MetadataKind;

/// One reading from a trackside weather station
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Weather {
    pub air_c: f64,
    pub track_c: f64,
    pub humidity_pct: f64,
    pub wind_mps: f64,
    pub wind_deg: f64,
}

/// Version 1 kept the wind in km/h
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct WeatherV1 {
    air_c: f64,
    track_c: f64,
    humidity_pct: f64,
    wind_kph: f64,
    wind_deg: f64,
}

impl From<WeatherV1> for Weather {
    fn from(old: WeatherV1) -> Self {
        Weather {
            air_c: old.air_c,
            track_c: old.track_c,
            humidity_pct: old.humidity_pct,
            wind_mps: old.wind_kph / 3.6,
            wind_deg: old.wind_deg,
        }
    }
}

impl MetadataKind for Weather {
    const NAME: &'static str = "weather";
    const VERSION: i16 = 2;

    fn example() -> Self {
        Weather {
            air_c: 18.5,
            track_c: 27.1,
            humidity_pct: 61.0,
            wind_mps: 3.5,
            wind_deg: 240.0,
        }
    }

    fn parse(version: i16, payload: &str) -> serde_json::Result<Self> {
        match version {
            1 => serde_json::from_str::<WeatherV1>(payload).map(Weather::from),
            _ => serde_json::from_str(payload),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_reading_saved_in_kph_reads_in_metres_a_second() {
        let saved = r#"{"airC":18.5,"trackC":27.1,"humidityPct":61,"windKph":36,"windDeg":240}"#;

        let weather = Weather::parse(1, saved).unwrap();

        assert!((weather.wind_mps - 10.0).abs() < 1e-9);
        assert!((weather.track_c - 27.1).abs() < 1e-9);
    }
}
