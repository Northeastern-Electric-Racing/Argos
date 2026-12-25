//! One topic's readings over a run, kept by the track handler so each lap can say what the topic read during it: the
//! pack temperature, for the map page's Max pack °C and the lap profile; and the state of charge at each lap's end, for
//! the laps table

/// One value's readings
#[derive(Default)]
pub struct Readings {
    /// `(time_ms, value)`, in time order, not arrival order, so a reading stamped far ahead can't hide the ones after it
    readings: Vec<(f64, f64)>,
}

impl Readings {
    /// Keeps a reading, unless it isn't a number
    pub fn push(&mut self, time_ms: f64, value: f64) {
        if value.is_finite() {
            let index = self
                .readings
                .partition_point(|&(at_ms, _)| at_ms <= time_ms);
            self.readings.insert(index, (time_ms, value));
        }
    }

    /// The newest reading from `from_ms` to `to_ms`, if there's one in that span
    #[must_use]
    pub fn latest_in(&self, from_ms: f64, to_ms: f64) -> Option<f64> {
        let after = self.readings.partition_point(|&(at_ms, _)| at_ms <= to_ms);
        let &(at_ms, value) = self.readings.get(after.checked_sub(1)?)?;
        (at_ms >= from_ms).then_some(value)
    }

    /// The highest reading from `from_ms` to `to_ms`, if there's one in that span
    #[must_use]
    pub fn max_in(&self, from_ms: f64, to_ms: f64) -> Option<f64> {
        let first = self.readings.partition_point(|&(at_ms, _)| at_ms < from_ms);
        self.readings[first..]
            .iter()
            .take_while(|&&(at_ms, _)| at_ms <= to_ms)
            .map(|&(_, value)| value)
            .reduce(f64::max)
    }
}
