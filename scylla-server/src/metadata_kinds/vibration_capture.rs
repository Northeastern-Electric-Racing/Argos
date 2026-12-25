use serde::{Deserialize, Serialize};

use super::MetadataKind;

/// A burst from an accelerometer strapped to the car, too fast for CAN: about 1 MB for 5 seconds at 10 kHz
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct VibrationCapture {
    pub mounted_on: String,
    pub sample_rate_hz: f64,
    /// `[x, y, z]` in m/s²
    pub samples: Vec<[f32; 3]>,
}

impl MetadataKind for VibrationCapture {
    const NAME: &'static str = "vibration-capture";
    const MAX_BYTES: usize = 4 * 1024 * 1024;

    fn example() -> Self {
        VibrationCapture {
            mounted_on: "Rear left upright".to_owned(),
            sample_rate_hz: 10_000.0,
            samples: vec![[0.12, -0.4, 9.81], [0.15, -0.38, 9.79]],
        }
    }

    fn check(&self) -> Result<(), String> {
        if self.sample_rate_hz <= 0.0 {
            return Err("sampleRateHz must be above 0".to_owned());
        }
        Ok(())
    }
}
