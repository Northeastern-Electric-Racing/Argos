//! The energy each lap uses, and the HV power at each point along it, from the motor controller's DC current and voltage.
//! The track handler feeds [`EnergyMeter`] both at the full rate the car sends them, which the browser never gets.

/// The motor controller's DC current in A: positive while it drives the motor, negative while it regenerates
pub const DC_CURRENT_TOPIC: &str = "DTI/Power/DC_Current";
/// The motor controller's DC input voltage in V, sent as often as its current
pub const INPUT_VOLTAGE_TOPIC: &str = "DTI/Power/Input_Voltage";

/// Readings further apart are a gap in the data. The motor controller sends each about every 26 ms, and in half a second
/// the power can swing from full throttle to regen, so it can't be taken as steady across a gap
pub const MAX_GAP_MS: f64 = 500.0;
const MS_PER_HOUR: f64 = 3_600_000.0;

#[derive(Debug, Clone, Copy)]
struct Reading {
    time_ms: f64,
    watts: f64,
    /// Used since the first reading, less regen, not counting gaps
    wh: f64,
    /// The reading after the last gap, or the first of all: there's no gap from there to this one
    since_ms: f64,
}

/// The energy the motor controller draws from the pack, from its DC voltage and current as they arrive.
///
/// Each current reading is multiplied by the last voltage, and the power between readings is integrated as a straight
/// line from one to the next.
#[derive(Default)]
pub struct EnergyMeter {
    /// The last voltage and when it was read
    voltage: Option<(f64, f64)>,
    /// In time order, not arrival order, so a reading stamped far ahead can't stop the metering after it
    readings: Vec<Reading>,
}

impl EnergyMeter {
    pub fn push_voltage(&mut self, time_ms: f64, volts: f64) {
        if volts.is_finite() {
            self.voltage = Some((time_ms, volts));
        }
    }

    /// Meters the power since the current reading before it. A reading without a voltage from within [`MAX_GAP_MS`] of
    /// it, that isn't a number, or for a time that already has one is dropped
    pub fn push_current(&mut self, time_ms: f64, amps: f64) {
        let Some((voltage_ms, volts)) = self.voltage else {
            return;
        };
        if !amps.is_finite() || (time_ms - voltage_ms).abs() > MAX_GAP_MS {
            return;
        }
        let at = self.first_from(time_ms);
        if self
            .readings
            .get(at)
            .is_some_and(|next| next.time_ms <= time_ms)
        {
            return;
        }
        let reading = Reading {
            time_ms,
            watts: volts * amps,
            wh: 0.0,
            since_ms: time_ms,
        };
        self.readings.insert(at, reading);
        // The ones after it add up from it, usually none
        for index in at.max(1)..self.readings.len() {
            let previous = self.readings[index - 1];
            let reading = &mut self.readings[index];
            let elapsed_ms = reading.time_ms - previous.time_ms;
            (reading.wh, reading.since_ms) = if elapsed_ms > MAX_GAP_MS {
                (previous.wh, reading.time_ms)
            } else {
                let watts = f64::midpoint(previous.watts, reading.watts);
                (
                    previous.wh + watts * elapsed_ms / MS_PER_HOUR,
                    previous.since_ms,
                )
            };
        }
    }

    /// The Wh used from `start_ms` to `end_ms`, less regen, if readings cover that span without a gap
    #[must_use]
    pub fn energy_wh(&self, start_ms: f64, end_ms: f64) -> Option<f64> {
        let last = self.readings.get(self.first_from(end_ms))?;
        if last.since_ms > start_ms {
            return None;
        }
        Some(self.wh_at(end_ms)? - self.wh_at(start_ms)?)
    }

    /// The Wh used from `start_ms` to `end_ms`, the newest GPS fix of a lap still being driven. The motor controller's
    /// readings arrive apart from the fixes, so the newest is often a little older than the fix, and the energy so far
    /// then ends at the reading. More than a gap older leaves the energy unknown
    #[must_use]
    pub fn energy_so_far_wh(&self, start_ms: f64, end_ms: f64) -> Option<f64> {
        self.energy_wh(start_ms, end_ms).or_else(|| {
            let newest = self.readings[..self.first_from(end_ms)].last()?;
            (end_ms - newest.time_ms <= MAX_GAP_MS)
                .then(|| self.energy_wh(start_ms, newest.time_ms))?
        })
    }

    /// The power in kW the newest reading at or before `time_ms` drew, negative under regen: the lap profile's HV
    /// power, so it agrees with the lap's energy. None inside a gap, or more than [`MAX_GAP_MS`] past the newest
    /// reading, as the energy is unknown there too
    #[must_use]
    pub fn kw_at(&self, time_ms: f64) -> Option<f64> {
        let after = self
            .readings
            .partition_point(|reading| reading.time_ms <= time_ms);
        let reading = self.readings.get(after.checked_sub(1)?)?;
        // Until the next reading, or for the newest, until `time_ms`
        let until_ms = self
            .readings
            .get(after)
            .map_or(time_ms, |next| next.time_ms);
        (until_ms - reading.time_ms <= MAX_GAP_MS).then_some(reading.watts / 1000.0)
    }

    /// The index of the first reading at or after `time_ms`
    fn first_from(&self, time_ms: f64) -> usize {
        self.readings
            .partition_point(|reading| reading.time_ms < time_ms)
    }

    /// The Wh used up to `time_ms`, between the readings either side of it
    fn wh_at(&self, time_ms: f64) -> Option<f64> {
        let index = self.first_from(time_ms);
        let next = self.readings.get(index)?;
        let Some(previous) = index.checked_sub(1).map(|before| self.readings[before]) else {
            // at or before the first reading, which is never after `time_ms`
            return (next.time_ms <= time_ms).then_some(next.wh);
        };
        let fraction = (time_ms - previous.time_ms) / (next.time_ms - previous.time_ms);
        Some(previous.wh + fraction * (next.wh - previous.wh))
    }
}
