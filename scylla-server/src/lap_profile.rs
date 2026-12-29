//! How far along a lap the car had come, and the lap's profile: its time, energy, pack temperature, speed and HV power
//! every [`PROFILE_STEP_M`] along it. The same point on two laps is the same distance from the start line, so the map
//! page's Compare reads a past lap at the live lap's distance from its profile; Color by colors a lap's line by its
//! speed or HV power, and the hover readout reads all three at a point. It's worked out here, beside lap timing,
//! because only scylla has every GPS fix and the motor controller's readings at their full rate.

use serde::Serialize;

use crate::{
    lap_energy::EnergyMeter,
    lap_readings::Readings,
    lap_timing::{GpsFix, is_dropout},
    track_handler::is_jump,
};

/// How far apart along a lap its profile is sampled: short enough for a corner, and a 1 km lap is 100 samples
pub const PROFILE_STEP_M: f64 = 10.0;
/// The BMS sends its average temperature about every second, so one older than this at a point is out of date
const PACK_TEMP_MAX_AGE_MS: f64 = 5_000.0;
/// The VCU sends the car's speed about 4 times a second, so readings further apart than this have a gap between them
const SPEED_MAX_GAP_MS: f64 = 1_000.0;
/// Slower than this is standing still: it would read as 0 km/h
const STOPPED_KMH: f64 = 0.5;
/// A fix adds to the distance only once the car is this far from the last fix counted. A stopped car's GPS wanders up
/// to ±1.5 m east and north, so two of its fixes are at most 4.2 m apart: with any less, a car waiting in the pits
/// would gain meters every few fixes
const MIN_MOVE_M: f64 = 5.0;

/// One lap sampled every `step_m` along it: index i is where the car was `i × step_m` from the start line
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct LapProfile {
    #[serde(rename = "stepM")]
    pub step_m: f64,
    /// Since the lap's start, to the millisecond
    #[serde(rename = "elapsedMs")]
    pub elapsed_ms: Vec<u32>,
    /// Used since the lap's start, less regen; none from a gap in the motor controller's readings on
    #[serde(rename = "energyWh")]
    pub energy_wh: Vec<Option<f64>>,
    /// The newest pack temperature read in the lap up to there, if a recent one
    #[serde(rename = "packTempC")]
    pub pack_temp_c: Vec<Option<f64>>,
    /// The speed there, between the readings either side of it, or 0 if the car stopped nearer there than any other
    /// sample: a stop is one point along the lap, which samples every `step_m` would miss
    #[serde(rename = "speedKmh")]
    pub speed_kmh: Vec<Option<i32>>,
    /// The power the motor controller drew there, negative under regen; none in a gap in its readings
    #[serde(rename = "hvPowerKw")]
    pub hv_power_kw: Vec<Option<i32>>,
}

impl LapProfile {
    /// When the car reached `distance_m` along the lap, in ms since its start: between the samples either side, past the
    /// last sample toward the lap's end (`end_m` along at `end_elapsed_ms`), and at the end for a distance past it. The
    /// client's Compare reads a past lap the same way, so its Time Δ against the best lap matches the live lap's Δ best
    #[must_use]
    pub fn elapsed_at(&self, distance_m: f64, end_m: f64, end_elapsed_ms: f64) -> Option<f64> {
        let distance_m = distance_m.min(end_m);
        let index =
            ((distance_m / self.step_m) as usize).min(self.elapsed_ms.len().checked_sub(1)?);
        let (from_m, from_ms) = (
            index as f64 * self.step_m,
            f64::from(self.elapsed_ms[index]),
        );
        let (to_m, to_ms) = self
            .elapsed_ms
            .get(index + 1)
            .map_or((end_m, end_elapsed_ms), |&to_ms| {
                (from_m + self.step_m, f64::from(to_ms))
            });
        Some(if to_m > from_m {
            from_ms + (distance_m - from_m) / (to_m - from_m) * (to_ms - from_ms)
        } else {
            from_ms
        })
    }
}

/// The car's way through one lap: how far it had come from the start line at each point counted
pub struct LapPath {
    /// `(time_ms, meters along)`, oldest first, from the start at 0 m to the end
    marks: Vec<(f64, f64)>,
}

impl LapPath {
    /// The way along the time-sorted `fixes` from `start_ms` to `end_ms`: from the start crossing, through each fix the
    /// car has moved [`MIN_MOVE_M`] to, to the end crossing, or for the lap being driven, the newest fix. A GPS jump
    /// across a dropout, the only kind the live run keeps, adds nothing: one to 0° N 71° W would add thousands of
    /// kilometers, and a profile sample for every 10 m of them
    #[must_use]
    pub fn new(fixes: &[GpsFix], start_ms: f64, end_ms: f64) -> Self {
        let mut marks = vec![(start_ms, 0.0)];
        let Some(mut counted) = fix_at(fixes, start_ms) else {
            return LapPath { marks };
        };
        let jumped = |from: GpsFix, to: GpsFix| is_dropout(from, to) && is_jump(from, to);
        let mut last = counted;
        let mut along_m = 0.0;
        let first = fixes.partition_point(|fix| fix.time_ms <= start_ms);
        for &fix in fixes[first..].iter().take_while(|fix| fix.time_ms < end_ms) {
            // Seconds after a jump the car could have driven there, so it's judged from the fix before, not the last counted
            if jumped(last, fix) {
                counted = fix;
            }
            last = fix;
            let moved_m = counted.point.distance_m(fix.point);
            if moved_m >= MIN_MOVE_M {
                along_m += moved_m;
                marks.push((fix.time_ms, along_m));
                counted = fix;
            }
        }
        // the end always counts, however close, so the live lap's distance reaches the car
        if let Some(end) = fix_at(fixes, end_ms) {
            if jumped(last, end) {
                counted = end;
            }
            marks.push((end_ms, along_m + counted.point.distance_m(end.point)));
        }
        LapPath { marks }
    }

    #[must_use]
    pub fn distance_m(&self) -> f64 {
        self.marks.last().map_or(0.0, |&(_, along_m)| along_m)
    }

    /// The lap sampled every [`PROFILE_STEP_M`], from its start to as far as it went
    #[must_use]
    pub fn profile(
        &self,
        energy: &EnergyMeter,
        pack_temp: &Readings,
        speed: &Readings,
    ) -> LapProfile {
        let (start_ms, end_ms) = (self.marks[0].0, self.marks[self.marks.len() - 1].0);
        let times_ms: Vec<f64> = (0..)
            .map_while(|step| self.time_at(f64::from(step) * PROFILE_STEP_M))
            .collect();
        // Rounded to more places than the map shows, as f64's 17 digits, such as 31.299999237060547 for a 31.3 °C f32
        // reading, would triple the size
        let sample = |at: &dyn Fn(f64) -> Option<f64>, places: i32| -> Vec<Option<f64>> {
            let scale = 10_f64.powi(places);
            times_ms
                .iter()
                .map(|&time_ms| at(time_ms).map(|value| (value * scale).round() / scale))
                .collect()
        };
        // In whole units, as the hover readout shows them, and as integers, as serde writes a whole f64 with its ".0"
        let whole = |at: &dyn Fn(usize, f64) -> Option<f64>| -> Vec<Option<i32>> {
            (0..)
                .zip(&times_ms)
                .map(|(step, &time_ms)| at(step, time_ms).map(|value| value.round() as i32))
                .collect()
        };
        let stopped_near = |step: usize| {
            let along_m = step as f64 * PROFILE_STEP_M;
            let from_ms = self.time_at(along_m - PROFILE_STEP_M / 2.0);
            let to_ms = self.time_at(along_m + PROFILE_STEP_M / 2.0);
            speed.fell_below(
                STOPPED_KMH,
                from_ms.unwrap_or(start_ms),
                to_ms.unwrap_or(end_ms),
            )
        };
        LapProfile {
            step_m: PROFILE_STEP_M,
            elapsed_ms: times_ms
                .iter()
                .map(|time_ms| (time_ms - start_ms).round() as u32)
                .collect(),
            energy_wh: sample(&|time_ms| energy.energy_wh(start_ms, time_ms), 2),
            pack_temp_c: sample(
                &|time_ms| {
                    pack_temp.latest_in(start_ms.max(time_ms - PACK_TEMP_MAX_AGE_MS), time_ms)
                },
                1,
            ),
            // A reading from just before the start crossing counts, as it still tells how fast the car crossed the
            // line. The pack temperature's doesn't, as Compare takes the hottest of the lap's
            speed_kmh: whole(&|step, time_ms| {
                if stopped_near(step) {
                    Some(0.0)
                } else {
                    speed.at(time_ms, SPEED_MAX_GAP_MS)
                }
            }),
            hv_power_kw: whole(&|_, time_ms| energy.kw_at(time_ms)),
        }
    }

    /// When the car was `distance_m` along, between the marks either side, if it got that far
    fn time_at(&self, distance_m: f64) -> Option<f64> {
        let after = self
            .marks
            .partition_point(|&(_, along_m)| along_m < distance_m);
        let &(to_ms, to_m) = self.marks.get(after)?;
        let Some(&(from_ms, from_m)) = after.checked_sub(1).map(|before| &self.marks[before])
        else {
            return Some(to_ms);
        };
        Some(from_ms + (distance_m - from_m) / (to_m - from_m) * (to_ms - from_ms))
    }
}

/// Where the car was at `time_ms`, on a straight line between the fixes either side
fn fix_at(fixes: &[GpsFix], time_ms: f64) -> Option<GpsFix> {
    let after = fixes.partition_point(|fix| fix.time_ms < time_ms);
    let &to = fixes.get(after)?;
    let Some(from) = after.checked_sub(1).map(|before| fixes[before]) else {
        // no fix before `time_ms`: the first fix, if it was then
        return (to.time_ms <= time_ms).then_some(to);
    };
    Some(from.toward(to, time_ms))
}
