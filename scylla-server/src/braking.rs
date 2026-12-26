//! Braking points: where the driver started braking, drawn as ▼ on the map page's lap lines. The track handler feeds
//! [`BrakeOnsets`] the front brake pressure at the full rate the car sends it, which the browser never gets. The points
//! where braking began in a lap, placed on the run's GPS fixes, go out with the live lap and with a past lap's detail.

use crate::{
    lap_energy::MAX_GAP_MS,
    lap_timing::{GpsFix, is_dropout},
    track_handler::MAX_TIME_JUMP_MS,
};

/// The front brake line pressure in psi, which the VCU sends with the pedal positions
pub const BRAKE_PRESSURE_TOPIC: &str = "VCU/Pedals/PSI/Brake_Front";
/// Braking starts as the front pressure rises through this: where the VCU calls the brake pressed and lights the brake
/// light, at 15% of the sensor's 5 V, by its own formula of psi = 1250 × V − 625. Vehicle dynamics can still change it.
///
/// Every rise through it after letting off counts, however brief: a driver who eases off and brakes again in one corner
/// gets two braking points there, and a single noisy reading can make one. Whether to ask for a minimum hold, or a
/// higher release, is vehicle dynamics' call too
pub const BRAKE_ONSET_PSI: f64 = 312.5;
/// The driver has let off once the pressure falls below this, and the next rise through the onset is a new braking
/// point. Half the onset, so pressure wavering around it while the driver holds the pedal is one braking point, not a
/// burst
const BRAKE_RELEASE_PSI: f64 = BRAKE_ONSET_PSI / 2.0;

/// When the driver started braking, from the front brake pressure as it arrives
#[derive(Default)]
pub struct BrakeOnsets {
    braking: bool,
    /// When the last reading was taken, by the car's clock
    last_ms: Option<f64>,
    /// Oldest first
    onsets_ms: Vec<f64>,
}

impl BrakeOnsets {
    /// Takes a front brake pressure reading; one that reaches the onset while the driver is off the brake starts
    /// braking there. A reading that isn't a number, or stamped more than [`MAX_TIME_JUMP_MS`] after the one before it
    /// (a bad clock), is dropped
    pub fn push(&mut self, time_ms: f64, psi: f64) {
        if !psi.is_finite() {
            return;
        }
        let elapsed_ms = self
            .last_ms
            .replace(time_ms)
            .map(|last_ms| time_ms - last_ms);
        if elapsed_ms.is_some_and(|elapsed_ms| elapsed_ms > MAX_TIME_JUMP_MS) {
            return;
        }
        if psi >= BRAKE_ONSET_PSI && !self.braking {
            self.braking = true;
            // After a gap in the readings, or at the first one, the pressure rose through the onset at some unknown
            // time before this one, maybe tens of meters back, so it isn't placed
            if elapsed_ms.is_none_or(|elapsed_ms| elapsed_ms > MAX_GAP_MS) {
                return;
            }
            // in time order, not arrival order, so a reading stamped ahead can't hide the onsets after it
            let index = self
                .onsets_ms
                .partition_point(|&onset_ms| onset_ms < time_ms);
            self.onsets_ms.insert(index, time_ms);
        } else if psi < BRAKE_RELEASE_PSI {
            self.braking = false;
        }
    }

    /// Where the car was at each onset from `start_ms` up to (not including) `end_ms`, between the time-sorted `fixes`
    /// either side of it. An onset in a GPS dropout, or with no fix after it yet, has no known place and is left out
    #[must_use]
    pub fn points(&self, fixes: &[GpsFix], start_ms: f64, end_ms: f64) -> Vec<GpsFix> {
        let from = self
            .onsets_ms
            .partition_point(|&onset_ms| onset_ms < start_ms);
        let to = self
            .onsets_ms
            .partition_point(|&onset_ms| onset_ms < end_ms);
        self.onsets_ms[from..to]
            .iter()
            .filter_map(|&time_ms| place(fixes, time_ms))
            .collect()
    }
}

/// Where the car was at `time_ms`, on a straight line between the fixes either side of it
fn place(fixes: &[GpsFix], time_ms: f64) -> Option<GpsFix> {
    let next = fixes.partition_point(|fix| fix.time_ms < time_ms);
    let (&before, &after) = (fixes.get(next.checked_sub(1)?)?, fixes.get(next)?);
    (!is_dropout(before, after)).then(|| before.toward(after, time_ms))
}
