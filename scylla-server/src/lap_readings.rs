//! One topic's readings over a run, kept by the track handler so each lap can say what the topic read during it: the
//! pack temperature, for the map page's Max pack °C and the lap profile; the car's speed, for the profile; and the
//! state of charge at each lap's end, for the laps table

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

    /// The value at `time_ms`: on a straight line between the readings either side of it, as a value that changes fast has
    /// moved on since the last one, but none if they're over `max_gap_ms` apart; with none after it yet, the last one, if
    /// no older than that
    #[must_use]
    pub fn at(&self, time_ms: f64, max_gap_ms: f64) -> Option<f64> {
        let after = self
            .readings
            .partition_point(|&(at_ms, _)| at_ms <= time_ms);
        let &(from_ms, from) = self.readings.get(after.checked_sub(1)?)?;
        match self.readings.get(after) {
            Some(&(to_ms, to)) if to_ms - from_ms <= max_gap_ms => {
                Some(from + (time_ms - from_ms) / (to_ms - from_ms) * (to - from))
            }
            Some(_) => None,
            None => (time_ms - from_ms <= max_gap_ms).then_some(from),
        }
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

    /// Whether the value fell below `limit` from `from_ms` to `to_ms`: a reading in that span is below it, and the one
    /// before that isn't
    #[must_use]
    pub fn fell_below(&self, limit: f64, from_ms: f64, to_ms: f64) -> bool {
        let first = self.readings.partition_point(|&(at_ms, _)| at_ms < from_ms);
        self.readings[first.saturating_sub(1)..]
            .windows(2)
            .take_while(|pair| pair[1].0 <= to_ms)
            .any(|pair| pair[0].1 >= limit && pair[1].1 < limit)
    }
}
