/// The motor controller's DC current in A: positive while it drives the motor, negative while it regenerates
pub const DC_CURRENT_TOPIC: &str = "DTI/Power/DC_Current";
/// The motor controller's DC input voltage in V, sent as often as its current
pub const INPUT_VOLTAGE_TOPIC: &str = "DTI/Power/Input_Voltage";

/// Readings further apart are a gap in the data. The motor controller sends each about every 26 ms, and in half a second
/// the power can swing from full throttle to regen, so it can't be taken as steady across a gap
const MAX_GAP_MS: f64 = 500.0;
const MS_PER_HOUR: f64 = 3_600_000.0;

#[derive(Debug, Clone, Copy)]
struct Reading {
    time_ms: f64,
    watts: f64,
    /// Used since the first reading, less regen, not counting gaps
    wh: f64,
}

/// The energy the motor controller draws from the pack, from its DC voltage and current as they arrive, oldest first.
///
/// Each current reading is multiplied by the last voltage, and the power between readings is integrated as a straight
/// line from one to the next.
#[derive(Default)]
pub struct EnergyMeter {
    /// The last voltage and when it was read
    voltage: Option<(f64, f64)>,
    readings: Vec<Reading>,
    /// The times of the readings either side of each gap, oldest first
    gaps: Vec<(f64, f64)>,
}

impl EnergyMeter {
    pub fn push_voltage(&mut self, time_ms: f64, volts: f64) {
        if volts.is_finite() {
            self.voltage = Some((time_ms, volts));
        }
    }

    /// Meters the power since the last current reading. A reading without a voltage from within [`MAX_GAP_MS`] of it,
    /// that isn't a number, or no newer than the last is dropped
    pub fn push_current(&mut self, time_ms: f64, amps: f64) {
        let Some((voltage_ms, volts)) = self.voltage else {
            return;
        };
        if !amps.is_finite() || (time_ms - voltage_ms).abs() > MAX_GAP_MS {
            return;
        }
        let watts = volts * amps;
        let wh = match self.readings.last() {
            None => 0.0,
            Some(last) if time_ms <= last.time_ms => return,
            Some(last) if time_ms - last.time_ms > MAX_GAP_MS => {
                self.gaps.push((last.time_ms, time_ms));
                last.wh
            }
            Some(last) => {
                last.wh + f64::midpoint(last.watts, watts) * (time_ms - last.time_ms) / MS_PER_HOUR
            }
        };
        self.readings.push(Reading { time_ms, watts, wh });
    }

    /// The Wh used from `start_ms` to `end_ms`, less regen, if readings cover that span without a gap
    #[must_use]
    pub fn energy_wh(&self, start_ms: f64, end_ms: f64) -> Option<f64> {
        let first_gap_after_start = self.gaps.partition_point(|&(_, to_ms)| to_ms <= start_ms);
        if self
            .gaps
            .get(first_gap_after_start)
            .is_some_and(|&(from_ms, _)| from_ms < end_ms)
        {
            return None;
        }
        Some(self.wh_at(end_ms)? - self.wh_at(start_ms)?)
    }

    /// The Wh used up to `time_ms`, between the readings either side of it
    fn wh_at(&self, time_ms: f64) -> Option<f64> {
        let index = self
            .readings
            .partition_point(|reading| reading.time_ms < time_ms);
        let next = self.readings.get(index)?;
        let Some(previous) = index.checked_sub(1).map(|before| self.readings[before]) else {
            // at or before the first reading, which is never after `time_ms`
            return (next.time_ms <= time_ms).then_some(next.wh);
        };
        let fraction = (time_ms - previous.time_ms) / (next.time_ms - previous.time_ms);
        Some(previous.wh + fraction * (next.wh - previous.wh))
    }
}
