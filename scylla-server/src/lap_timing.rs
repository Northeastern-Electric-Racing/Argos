use serde::{Deserialize, Serialize};

use crate::DataValue;

/// The data type GPS latitude is stored as, in degrees (published on `NER_DATA/` + this)
pub const GPS_LATITUDE_TOPIC: &str = "TPU/GPS/Latitude";
/// The data type GPS longitude is stored as, in degrees (published on `NER_DATA/` + this)
pub const GPS_LONGITUDE_TOPIC: &str = "TPU/GPS/Longitude";

/// Metres along a meridian per degree of latitude, on a spherical Earth of radius 6371 km
pub const METRES_PER_DEGREE: f64 = 6_371_000.0 * std::f64::consts::PI / 180.0;

/// Shorter laps are dropped, as GPS noise while the car sits on a start line crosses it repeatedly
const MIN_LAP_MS: f64 = 2_000.0;
/// Longer laps are dropped, as they span a stop, such as a break, rather than a lap. A few real ones run past 5 minutes,
/// as with a car that limps back
pub const MAX_LAP_MS: f64 = 10.0 * 60_000.0;
/// A crossing ends a lap only once the car has been this far from the start line since the lap began, as GPS wander
/// while the car sits on the line crosses it every few seconds
const LEAVE_START_M: f64 = 5.0;
/// A dropout while driving, this long and this far between fixes, leaves the car's path unknown, so a lap through it
/// could be missing a crossing or have one in the wrong place and is left untimed
pub const DROPOUT_MS: f64 = 2_000.0;
const DROPOUT_M: f64 = 10.0;

#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct GeoPoint {
    pub lat: f64,
    pub lon: f64,
}

impl GeoPoint {
    #[must_use]
    pub fn is_in_range(&self) -> bool {
        self.lat.abs() <= 90.0 && self.lon.abs() <= 180.0
    }

    /// Metres to `other` on a flat local projection, close enough at the scale of a track
    #[must_use]
    pub fn distance_m(self, other: GeoPoint) -> f64 {
        let east = (other.lon - self.lon) * self.lat.to_radians().cos();
        east.hypot(other.lat - self.lat) * METRES_PER_DEGREE
    }
}

/// A timing line from A to B, crossed in either direction
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq)]
pub struct TimingLine {
    pub a: GeoPoint,
    pub b: GeoPoint,
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
pub struct GpsFix {
    #[serde(flatten)]
    pub point: GeoPoint,
    #[serde(rename = "timeMs")]
    pub time_ms: f64,
}

impl GpsFix {
    /// A fix as scylla receives and stores it: degrees as f32, and microseconds since epoch
    #[must_use]
    pub fn new(lat: f32, lon: f32, time_us: i64) -> Self {
        GpsFix {
            point: GeoPoint {
                lat: f64::from(lat),
                lon: f64::from(lon),
            },
            time_ms: time_us as f64 / 1000.0,
        }
    }

    /// Where the car was at `time_ms`, on a straight line from this fix to `next`
    #[must_use]
    pub fn toward(self, next: GpsFix, time_ms: f64) -> GpsFix {
        let fraction = (time_ms - self.time_ms) / (next.time_ms - self.time_ms);
        let between = |from: f64, to: f64| from + fraction * (to - from);
        GpsFix {
            point: GeoPoint {
                lat: between(self.point.lat, next.point.lat),
                lon: between(self.point.lon, next.point.lon),
            },
            time_ms,
        }
    }
}

/// Pairs GPS latitude and longitude datapoints back into fixes.
///
/// The TPU publishes each fix as a latitude and a longitude with the same timestamp, in either order.
/// Only the latest of each is kept, so a fix missing a half (e.g. one dropped by the rate limit) is skipped
/// rather than paired with another fix's half.
#[derive(Default, Debug)]
pub struct GpsFixPairer {
    /// The latest unpaired latitude: (time in microseconds, degrees)
    lat: Option<(i64, f32)>,
    /// The latest unpaired longitude: (time in microseconds, degrees)
    lon: Option<(i64, f32)>,
}

impl GpsFixPairer {
    /// Takes any datapoint, returning a fix once both its halves have arrived
    pub fn push(&mut self, data_type: &str, value: DataValue, time_us: i64) -> Option<GpsFix> {
        let half = Some((time_us, value.as_f32()));
        match data_type {
            GPS_LATITUDE_TOPIC => self.lat = half,
            GPS_LONGITUDE_TOPIC => self.lon = half,
            _ => return None,
        }
        match (self.lat, self.lon) {
            (Some((lat_time_us, lat)), Some((lon_time_us, lon))) if lat_time_us == lon_time_us => {
                self.lat = None;
                self.lon = None;
                Some(GpsFix::new(lat, lon, time_us))
            }
            _ => None,
        }
    }
}

/// Whether the car's path from one fix to the next is unknown: a dropout while driving, over [`DROPOUT_MS`] and
/// [`DROPOUT_M`]
#[must_use]
pub fn is_dropout(from: GpsFix, to: GpsFix) -> bool {
    to.time_ms - from.time_ms > DROPOUT_MS && from.point.distance_m(to.point) > DROPOUT_M
}

#[derive(Serialize, Debug, Clone, Copy, PartialEq)]
pub struct Lap {
    #[serde(rename = "startMs")]
    pub start_ms: f64,
    #[serde(rename = "endMs")]
    pub end_ms: f64,
    #[serde(rename = "durationMs")]
    pub duration_ms: f64,
    /// The GPS dropped out in it, so its crossings and its time can be wrong. It's kept so the laps after it count it
    pub untimed: bool,
}

#[derive(Debug, Clone, Copy)]
struct Metres {
    x: f64,
    y: f64,
}

impl Metres {
    fn minus(self, other: Metres) -> Metres {
        Metres {
            x: self.x - other.x,
            y: self.y - other.y,
        }
    }

    fn cross(self, other: Metres) -> f64 {
        self.x * other.y - self.y * other.x
    }
}

/// Equirectangular projection to metres around a reference point
struct LocalProjection {
    reference: GeoPoint,
    cos_reference_lat: f64,
}

impl LocalProjection {
    fn around(reference: GeoPoint) -> Self {
        LocalProjection {
            reference,
            cos_reference_lat: reference.lat.to_radians().cos(),
        }
    }

    fn project(&self, point: GeoPoint) -> Metres {
        Metres {
            x: (point.lon - self.reference.lon) * self.cos_reference_lat * METRES_PER_DEGREE,
            y: (point.lat - self.reference.lat) * METRES_PER_DEGREE,
        }
    }
}

pub struct ProjectedLine {
    projection: LocalProjection,
    a: Metres,
    b: Metres,
}

impl ProjectedLine {
    #[must_use]
    pub fn new(line: TimingLine) -> Self {
        let projection = LocalProjection::around(GeoPoint {
            lat: f64::midpoint(line.a.lat, line.b.lat),
            lon: f64::midpoint(line.a.lon, line.b.lon),
        });
        ProjectedLine {
            a: projection.project(line.a),
            b: projection.project(line.b),
            projection,
        }
    }

    /// The interpolated time the car crossed the line going from `from` to `to`, if it did
    #[must_use]
    pub fn crossing_time_ms(&self, from: GpsFix, to: GpsFix) -> Option<f64> {
        let from_point = self.projection.project(from.point);
        let to_point = self.projection.project(to.point);
        let line_direction = self.b.minus(self.a);
        let side_from = line_direction.cross(from_point.minus(self.a));
        let side_to = line_direction.cross(to_point.minus(self.a));
        // a fix on the line ends one crossing and must not start another
        if side_from == 0.0 || side_from * side_to > 0.0 {
            return None;
        }

        let travel = to_point.minus(from_point);
        let denominator = travel.cross(line_direction);
        let fraction_along_travel = self.a.minus(from_point).cross(line_direction) / denominator;
        let fraction_along_line = self.a.minus(from_point).cross(travel) / denominator;
        if !(0.0..=1.0).contains(&fraction_along_line) {
            return None;
        }

        Some(from.time_ms + fraction_along_travel * (to.time_ms - from.time_ms))
    }

    /// How far `point` is from the line, extended past its ends
    fn distance_m(&self, point: GeoPoint) -> f64 {
        let line_direction = self.b.minus(self.a);
        let offset = self.projection.project(point).minus(self.a);
        (line_direction.cross(offset) / line_direction.x.hypot(line_direction.y)).abs()
    }
}

/// Which of a track's lines, as the client names it
#[derive(Deserialize, Debug, Clone, Copy, PartialEq)]
#[serde(rename_all = "lowercase")]
pub enum LineKind {
    Finish,
    Start,
}

/// Times laps from GPS fixes as they arrive, oldest first.
///
/// A start crossing opens a lap (restarting any open one, unless the GPS dropped out in it), and once the car has left the
/// start line the next finish crossing closes it.
/// Without a finish line the start line is also the finish, so consecutive start crossings bound each lap.
pub struct LapTimer {
    start: ProjectedLine,
    finish: ProjectedLine,
    last_fix: Option<GpsFix>,
    open_lap_start_ms: Option<f64>,
    left_start: bool,
    dropout_in_lap: bool,
    laps: Vec<Lap>,
}

impl LapTimer {
    #[must_use]
    pub fn new(start: TimingLine, finish: Option<TimingLine>) -> Self {
        LapTimer {
            start: ProjectedLine::new(start),
            finish: ProjectedLine::new(finish.unwrap_or(start)),
            last_fix: None,
            open_lap_start_ms: None,
            left_start: false,
            dropout_in_lap: false,
            laps: Vec::new(),
        }
    }

    /// A timer that has timed the time-sorted `fixes`
    #[must_use]
    pub fn from_fixes(fixes: &[GpsFix], start: TimingLine, finish: Option<TimingLine>) -> Self {
        let mut timer = LapTimer::new(start, finish);
        for &fix in fixes {
            timer.push(fix);
        }
        timer
    }

    /// Times the crossings since the previous fix
    pub fn push(&mut self, fix: GpsFix) {
        let Some(last_fix) = self.last_fix.replace(fix) else {
            return;
        };
        let dropout = is_dropout(last_fix, fix);
        self.dropout_in_lap |= dropout;
        let mut crossings: Vec<(f64, LineKind)> = [
            (&self.finish, LineKind::Finish),
            (&self.start, LineKind::Start),
        ]
        .into_iter()
        .filter_map(|(line, kind)| Some((line.crossing_time_ms(last_fix, fix)?, kind)))
        .collect();
        // stable, so at equal times the finish stays first and a shared line closes one lap before opening the next
        crossings.sort_by(|(left_ms, _), (right_ms, _)| left_ms.total_cmp(right_ms));
        for (time_ms, kind) in crossings {
            // A start crossing ends a lap too if the GPS dropped out in it, as that can hide its finish: the laps after it
            // still count it
            if self.left_start
                && (kind == LineKind::Finish || self.dropout_in_lap)
                && let Some(start_ms) = self.open_lap_start_ms.take()
            {
                self.laps
                    .extend(lap(start_ms, time_ms, self.dropout_in_lap));
            }
            if kind == LineKind::Start {
                self.open_lap_start_ms = Some(time_ms);
                self.left_start = false;
                self.dropout_in_lap = dropout;
            }
        }
        self.left_start |= self.start.distance_m(fix.point) >= LEAVE_START_M;
    }

    #[must_use]
    pub fn laps(&self) -> &[Lap] {
        &self.laps
    }

    /// When the lap being driven began: the last start crossing, while that lap is open
    #[must_use]
    pub fn open_lap_start_ms(&self) -> Option<f64> {
        self.open_lap_start_ms
    }

    /// Whether the GPS dropped out in the lap being driven, leaving it untimed
    #[must_use]
    pub fn dropout_in_lap(&self) -> bool {
        self.dropout_in_lap
    }
}

fn lap(start_ms: f64, end_ms: f64, untimed: bool) -> Option<Lap> {
    let duration_ms = end_ms - start_ms;
    (MIN_LAP_MS..=MAX_LAP_MS)
        .contains(&duration_ms)
        .then_some(Lap {
            start_ms,
            end_ms,
            duration_ms,
            untimed,
        })
}
