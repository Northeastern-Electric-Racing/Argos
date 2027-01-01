use std::{
    collections::{BTreeMap, HashSet},
    sync::Arc,
    time::Duration,
};

use serde::Serialize;
use serde_json::json;
use socketioxide::{BroadcastError, SocketIo, socket::Sid};
use tokio::sync::{Mutex, MutexGuard, Notify, broadcast};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, trace, warn};

use crate::{
    ArgosPoolHandle, ClientData,
    braking::{BRAKE_PRESSURE_TOPIC, BrakeOnsets, place},
    error::ScyllaError,
    lap_energy::{DC_CURRENT_TOPIC, EnergyMeter, INPUT_VOLTAGE_TOPIC},
    lap_profile::{LapPath, LapProfile},
    lap_readings::Readings,
    lap_timing::{
        DROPOUT_MS, GeoPoint, GpsFix, GpsFixPairer, Lap, LapTimer, MAX_LAP_MS, TimingLine,
    },
    models::NewLap,
    services::{lap_service, track_service},
    transformers::track_transformer::PublicTrack,
};

const TRACKS_SOCKET_KEY: &str = "tracks";
const LAPS_SOCKET_KEY: &str = "laps";
const GPS_FIX_SOCKET_KEY: &str = "gps_fix";
/// `laps` without its completed laps
const LIVE_LAPS_SOCKET_KEY: &str = "live_laps";
/// The pack temperature in °C, for each lap's Max pack °C. A placeholder: the electrical team may want the hottest cell,
/// `BMS/Cells/Temp_High_Value`, instead
pub const PACK_TEMP_TOPIC: &str = "BMS/Status/Temp_Average";
/// The pack's state of charge, for what each lap ended at. The BMS sends it from 0 to 1, though its message definition
/// says %; the client's laps table reads it too, for the live lap
pub const SOC_TOPIC: &str = "BMS/Pack/SoC";
/// How old the newest state of charge can be at a lap's end: an older one is out of date, and the lap has none rather
/// than an old one. The rate the firmware sends it at is unconfirmed; at one a second, this rides out a few lost
/// readings
const SOC_MAX_AGE_MS: f64 = 5_000.0;
/// A reading can change a lap that ended a little before it: speed, energy and braking are read between the readings either
/// side of a point, at most 1 s apart. Longer than that, to be safe
const LAP_SETTLES_MS: f64 = 5_000.0;
/// The car's speed, which the VCU sends in mph; the map shows km/h
pub const SPEED_TOPIC: &str = "VCU/CarState/speed";
const KMH_PER_MPH: f64 = 1.609_344;

/// GPS fixes queue behind a track load in this task, so a database that stops answering must not hold it longer
const LOAD_TRACKS_TIMEOUT: Duration = Duration::from_secs(1);
/// Faster than any FSAE car, so a fix that implies more is a GPS jump
const MAX_SPEED_M_PER_S: f64 = 40.0;
/// GPS jitter between fixes, under 1.7 m 95% of the time while the car is stopped, so a fix this far past the speed
/// limit isn't taken for a jump
const GPS_JITTER_M: f64 = 2.0;
/// A shift this far out of the car's reach from the last fix kept is a GPS jump. A smaller one can last as long, and
/// dropping it whole would cost seconds of fixes to spare a few meters
const JUMP_M: f64 = 10.0;
/// A fix this far ahead of the one before it has a bad clock, and kept, it would hold back every fix after it
pub const MAX_TIME_JUMP_MS: f64 = 60_000.0;

/// Wakes the track handler to reload the tracks after a route changes them
#[derive(Clone, Default)]
pub struct TracksChanged(pub Arc<Notify>);

/// The live run, kept by the track handler and read by the trace and lap routes and the faults' places
#[derive(Clone, Default)]
pub struct LiveRunHandle(pub Arc<Mutex<LiveRun>>);

/// A completed lap, as sent to the client
#[derive(Serialize, Debug, Clone, PartialEq)]
pub struct MeteredLap {
    #[serde(flatten)]
    pub lap: Lap,
    /// Less regen; none while the motor controller's readings have a gap in the lap or don't yet cover it
    #[serde(rename = "energyWh")]
    pub energy_wh: Option<f64>,
    /// Along the lap's GPS fixes, from crossing to crossing
    #[serde(rename = "distanceM")]
    pub distance_m: f64,
    /// The hottest pack temperature read during the lap, if any was
    #[serde(rename = "maxPackTempC")]
    pub max_pack_temp_c: Option<f64>,
    /// The lap at each distance along it, for the live lap's Δ best and [`LapRanges`]. Most of a lap's size, so the
    /// client gets it only in a ticked lap's [`LapDetail`]
    #[serde(skip)]
    pub profile: LapProfile,
    /// Where the car was as each braking began, oldest first. Also sent in [`LapDetail`], and kept here so that one from a late
    /// reading counts as a change to the laps
    #[serde(skip)]
    pub braking_points: Vec<GpsFix>,
    /// The newest state of charge read at or before the lap's end, if a recent one. It's worked out here because a
    /// browser only has the readings since it opened
    #[serde(rename = "socEndPct")]
    pub soc_end_pct: Option<f64>,
}

/// What the map draws and compares a completed lap by, as sent to the client when the lap is ticked
#[derive(Serialize, Debug, PartialEq)]
pub struct LapDetail {
    /// The lap's GPS fixes, with the one either side of it, as it starts and ends between two
    pub path: Vec<GpsFix>,
    /// The lap at each distance along it, for Compare, Color by and the hover readout
    pub profile: LapProfile,
    #[serde(rename = "brakingPoints")]
    pub braking_points: Vec<GpsFix>,
}

/// The lap being driven on one track, as sent to the client: from its start crossing to the run's newest fix
#[derive(Serialize, Debug, PartialEq)]
pub struct LiveLap {
    #[serde(rename = "startMs")]
    pub start_ms: f64,
    #[serde(rename = "lastFixMs")]
    pub last_fix_ms: f64,
    /// As a completed lap's, from `start_ms` to `last_fix_ms`
    #[serde(rename = "energyWh")]
    pub energy_wh: Option<f64>,
    /// As a completed lap's, so far
    #[serde(rename = "distanceM")]
    pub distance_m: f64,
    /// The time so far less the best lap's at the same distance, or past the best lap's distance, less its whole time,
    /// as Compare reads a past lap; none in the first lap or once the lap is untimed
    #[serde(rename = "deltaBestMs")]
    pub delta_best_ms: Option<f64>,
    /// As a completed lap's, so far
    #[serde(rename = "maxPackTempC")]
    pub max_pack_temp_c: Option<f64>,
    /// The GPS dropped out in this lap, so it won't be timed, and its distance across the gap is a guess
    pub untimed: bool,
    /// As a completed lap's, so far
    #[serde(rename = "brakingPoints")]
    pub braking_points: Vec<GpsFix>,
    /// As a completed lap's, so far: Color by colors the live lap's line from it
    pub profile: LapProfile,
}

/// The current run's laps on each track, as sent to the client
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct RunLaps {
    #[serde(rename = "runId")]
    pub run_id: i32,
    /// By track id
    pub laps: BTreeMap<i32, Vec<MeteredLap>>,
    /// By track id
    pub ranges: BTreeMap<i32, LapRanges>,
    /// By track id: the lap being driven
    pub live: BTreeMap<i32, LiveLap>,
}

/// The lowest and highest of every sample in a track's timed laps, or none without any. Color by's scale covers all of
/// the laps that can be ticked, and the client has only the ticked ones' profiles
#[derive(Serialize, Debug, Default, PartialEq)]
pub struct LapRanges {
    #[serde(rename = "speedKmh")]
    pub speed_kmh: Option<(i32, i32)>,
    #[serde(rename = "hvPowerKw")]
    pub hv_power_kw: Option<(i32, i32)>,
}

impl LapRanges {
    fn new(laps: &[MeteredLap]) -> Self {
        let range = |series: fn(&LapProfile) -> &Vec<Option<i32>>| {
            let timed = laps.iter().filter(|lap| !lap.lap.untimed);
            let values = timed.flat_map(|lap| series(&lap.profile)).flatten();
            Some((*values.clone().min()?, *values.max()?))
        };
        LapRanges {
            speed_kmh: range(|profile| &profile.speed_kmh),
            hv_power_kw: range(|profile| &profile.hv_power_kw),
        }
    }
}

/// Where the car was at some time
#[derive(Serialize, Debug, PartialEq)]
pub struct Place {
    #[serde(flatten)]
    pub point: GeoPoint,
    /// False in a GPS dropout, and after the newest fix: `point` is then where the car was last seen
    pub gps: bool,
}

/// The current run's GPS fixes and the laps they time on each track with a start line, with the readings each lap is
/// measured by: the energy it used, its pack temperatures and speeds, where the driver braked, and the state of charge
/// it ended at
#[derive(Default)]
pub struct LiveRun {
    run_id: i32,
    fixes: Vec<GpsFix>,
    last_received: Option<GpsFix>,
    /// Whether that one is in a GPS jump
    in_jump: bool,
    energy: EnergyMeter,
    pack_temp: Readings,
    /// The car's speed in km/h, for the lap profiles
    speed: Readings,
    braking: BrakeOnsets,
    soc: Readings,
    lines: Vec<(i32, TimingLine, Option<TimingLine>)>,
    timers: BTreeMap<i32, LapTimer>,
    /// By track id: the completed laps as last measured, up to the first one a reading since then can have changed.
    /// Measuring every lap of a long run each second would hold up the readings
    measured: BTreeMap<i32, Vec<MeteredLap>>,
}

impl LiveRun {
    /// Times a fix of `run_id`, starting over when a new run begins, and returns whether it was kept. A fix off the
    /// globe, at (0, 0) where a receiver without a fix reports, no newer than the last, or implausible after the fix
    /// before it is dropped, as is every fix of a GPS jump that lasts, though each can follow the one before it. After a
    /// dropout's time the jump is kept, as the car may really be there, and the lap is left untimed as for a dropout
    pub fn push(&mut self, run_id: i32, fix: GpsFix) -> bool {
        self.follow(run_id, fix.time_ms);
        if !fix.point.is_in_range() || fix.point == (GeoPoint { lat: 0.0, lon: 0.0 }) {
            return false;
        }
        let last = self.fixes.last().copied();
        // One that arrives late says nothing of where the car is now, so it can't begin or end a jump
        if last.is_some_and(|last| fix.time_ms <= last.time_ms) {
            return false;
        }
        if self
            .last_received
            .replace(fix)
            .is_some_and(|previous| !plausible(previous, fix))
        {
            // Judged as the jump begins, as a second later the car could have driven there
            self.in_jump = last.is_some_and(|last| is_jump(last, fix));
            return false;
        }
        if last.is_some_and(|last| {
            (self.in_jump || is_jump(last, fix)) && fix.time_ms - last.time_ms <= DROPOUT_MS
        }) {
            return false;
        }
        self.in_jump = false;
        self.fixes.push(fix);
        for timer in self.timers.values_mut() {
            timer.push(fix);
        }
        true
    }

    /// Meters a motor controller DC current reading of `run_id`, starting over when a new run begins
    pub fn push_current(&mut self, run_id: i32, time_ms: f64, amps: f64) {
        self.follow(run_id, time_ms);
        self.energy.push_current(time_ms, amps);
    }

    /// Takes a motor controller DC input voltage reading of `run_id`, starting over when a new run begins
    pub fn push_voltage(&mut self, run_id: i32, time_ms: f64, volts: f64) {
        self.follow(run_id, time_ms);
        self.energy.push_voltage(time_ms, volts);
    }

    /// Takes a pack temperature reading of `run_id`, starting over when a new run begins
    pub fn push_pack_temp(&mut self, run_id: i32, time_ms: f64, celsius: f64) {
        self.follow(run_id, time_ms);
        self.pack_temp.push(time_ms, celsius);
    }

    /// Takes a state of charge reading of `run_id` from 0 to 1, as the BMS sends it, starting over when a new run begins
    pub fn push_soc(&mut self, run_id: i32, time_ms: f64, charge: f64) {
        self.follow(run_id, time_ms);
        self.soc.push(time_ms, charge * 100.0);
    }

    /// Takes a speed reading of `run_id` in mph, as the VCU sends it, starting over when a new run begins
    pub fn push_speed(&mut self, run_id: i32, time_ms: f64, mph: f64) {
        self.follow(run_id, time_ms);
        self.speed.push(time_ms, mph * KMH_PER_MPH);
    }

    /// Takes a front brake pressure reading of `run_id`, starting over when a new run begins
    pub fn push_brake(&mut self, run_id: i32, time_ms: f64, psi: f64) {
        self.follow(run_id, time_ms);
        self.braking.push(time_ms, psi);
    }

    #[must_use]
    pub fn run_id(&self) -> i32 {
        self.run_id
    }

    /// Times the run's fixes again on the lines of `tracks`
    pub fn set_tracks(&mut self, tracks: &[PublicTrack]) {
        self.lines = tracks
            .iter()
            .filter_map(|track| Some((track.id, track.start_line?, track.finish_line)))
            .collect();
        self.retime();
    }

    /// The fixes of `run_id` in the [`MAX_LAP_MS`] up to its newest, or none if it isn't the live run. That far back, they
    /// hold the whole of any lap being driven, and the reply stays small however long the run. Every one, as the map draws
    /// the car's path from them, and leaving any out would cut the corners
    #[must_use]
    pub fn trace(&self, run_id: i32) -> Vec<GpsFix> {
        let Some(newest) = self.fixes.last().filter(|_| run_id == self.run_id) else {
            return Vec::new();
        };
        let from_ms = newest.time_ms - MAX_LAP_MS;
        let first = self.fixes.partition_point(|fix| fix.time_ms < from_ms);
        self.fixes[first..].to_vec()
    }

    /// The lap of `run_id` from `start_ms` to `end_ms` in detail, or none if it isn't the live run. It's measured again
    /// on each call, as its energy can still arrive after it ends
    #[must_use]
    pub fn lap_detail(&self, run_id: i32, start_ms: f64, end_ms: f64) -> Option<LapDetail> {
        // the times come from a URL, so they can be the wrong way round, too far apart for a lap, or not numbers
        let is_lap = start_ms < end_ms && end_ms - start_ms <= MAX_LAP_MS;
        if run_id != self.run_id || !is_lap {
            return None;
        }
        let first = self.fixes.partition_point(|fix| fix.time_ms <= start_ms);
        let end = self.fixes.partition_point(|fix| fix.time_ms < end_ms);
        Some(LapDetail {
            path: self.fixes[first.saturating_sub(1)..self.fixes.len().min(end + 1)].to_vec(),
            profile: LapPath::new(&self.fixes, start_ms, end_ms).profile(
                &self.energy,
                &self.pack_temp,
                &self.speed,
            ),
            braking_points: self.braking.points(&self.fixes, start_ms, end_ms),
        })
    }

    /// Where the car was at `time_ms` in the live run, or none before its first fix
    #[must_use]
    pub fn place_at(&self, time_ms: f64) -> Option<Place> {
        let placed = place(&self.fixes, time_ms);
        let seen = self.fixes.partition_point(|fix| fix.time_ms <= time_ms);
        let fix = placed.or_else(|| self.fixes[..seen].last().copied())?;
        Some(Place {
            point: fix.point,
            gps: placed.is_some(),
        })
    }

    /// The run's laps as of `latest_ms`, the time of the last datapoint received on any topic
    #[must_use]
    pub fn run_laps(&mut self, latest_ms: f64) -> RunLaps {
        let mut run_laps = RunLaps {
            run_id: self.run_id,
            laps: BTreeMap::new(),
            ranges: BTreeMap::new(),
            live: BTreeMap::new(),
        };
        for (&track_id, timer) in &self.timers {
            let mut laps = self.measured.remove(&track_id).unwrap_or_default();
            let unmeasured = &timer.laps()[laps.len()..];
            laps.extend(unmeasured.iter().map(|&lap| self.metered(lap)));
            if let Some(live) = self.live_lap(timer, &laps, latest_ms) {
                run_laps.live.insert(track_id, live);
            }
            run_laps.ranges.insert(track_id, LapRanges::new(&laps));
            run_laps.laps.insert(track_id, laps);
        }
        self.measured.clone_from(&run_laps.laps);
        run_laps
    }

    /// The lap being driven after `timer`'s completed `laps`, if one is open. One that began more than [`MAX_LAP_MS`]
    /// before `latest_ms` is left out, as a car parked with its GPS off never ends its lap
    fn live_lap(&self, timer: &LapTimer, laps: &[MeteredLap], latest_ms: f64) -> Option<LiveLap> {
        let start_ms = timer.open_lap_start_ms()?;
        let last_fix_ms = self.fixes.last()?.time_ms;
        if latest_ms - start_ms > MAX_LAP_MS {
            return None;
        }
        let path = LapPath::new(&self.fixes, start_ms, last_fix_ms);
        let distance_m = path.distance_m();
        let untimed = timer.dropout_in_lap();
        let best_ms = if untimed {
            None
        } else {
            best_elapsed_ms(laps, distance_m)
        };
        Some(LiveLap {
            start_ms,
            last_fix_ms,
            energy_wh: self.energy.energy_so_far_wh(start_ms, last_fix_ms),
            distance_m,
            delta_best_ms: best_ms.map(|best_ms| last_fix_ms - start_ms - best_ms),
            max_pack_temp_c: self.pack_temp.max_in(start_ms, last_fix_ms),
            untimed,
            braking_points: self.braking.points(&self.fixes, start_ms, last_fix_ms),
            profile: path.profile(&self.energy, &self.pack_temp, &self.speed),
        })
    }

    /// A completed lap as sent to the client, measured along the run's fixes and readings
    fn metered(&self, lap: Lap) -> MeteredLap {
        let path = LapPath::new(&self.fixes, lap.start_ms, lap.end_ms);
        MeteredLap {
            lap,
            energy_wh: self.energy.energy_wh(lap.start_ms, lap.end_ms),
            distance_m: path.distance_m(),
            max_pack_temp_c: self.pack_temp.max_in(lap.start_ms, lap.end_ms),
            profile: path.profile(&self.energy, &self.pack_temp, &self.speed),
            braking_points: self.braking.points(&self.fixes, lap.start_ms, lap.end_ms),
            soc_end_pct: self.soc.latest_in(lap.end_ms - SOC_MAX_AGE_MS, lap.end_ms),
        }
    }

    /// Makes way for data of `run_id` from `time_ms`: starts over when a new run begins, and drops the measured laps the
    /// data can change, from the first that ended after it or not long before. Late data can reach back to older laps
    fn follow(&mut self, run_id: i32, time_ms: f64) {
        if run_id != self.run_id {
            *self = LiveRun {
                run_id,
                lines: std::mem::take(&mut self.lines),
                ..LiveRun::default()
            };
            self.retime();
        }
        for laps in self.measured.values_mut() {
            laps.truncate(
                laps.partition_point(|measured| measured.lap.end_ms < time_ms - LAP_SETTLES_MS),
            );
        }
    }

    fn retime(&mut self) {
        self.measured.clear();
        self.timers = self
            .lines
            .iter()
            .map(|&(track_id, start, finish)| {
                (track_id, LapTimer::from_fixes(&self.fixes, start, finish))
            })
            .collect();
    }
}

/// When the fastest of `laps` reached `distance_m`, read from its profile as the client's Compare reads a past lap; its
/// whole time for a distance past its end
fn best_elapsed_ms(laps: &[MeteredLap], distance_m: f64) -> Option<f64> {
    let best = laps
        .iter()
        .filter(|lap| !lap.lap.untimed)
        .min_by(|left, right| left.lap.duration_ms.total_cmp(&right.lap.duration_ms))?;
    best.profile
        .elapsed_at(distance_m, best.distance_m, best.lap.duration_ms)
}

/// Takes one reading of a run: its run id, time in ms and value
type PushReading = fn(&mut LiveRun, i32, f64, f64);

/// How the live run takes the readings of `topic`, if laps are measured by them
fn push_reading(topic: &str) -> Option<PushReading> {
    match topic {
        DC_CURRENT_TOPIC => Some(LiveRun::push_current),
        INPUT_VOLTAGE_TOPIC => Some(LiveRun::push_voltage),
        PACK_TEMP_TOPIC => Some(LiveRun::push_pack_temp),
        SPEED_TOPIC => Some(LiveRun::push_speed),
        BRAKE_PRESSURE_TOPIC => Some(LiveRun::push_brake),
        SOC_TOPIC => Some(LiveRun::push_soc),
        _ => None,
    }
}

/// Whether `fix` can follow `previous`: within the car's reach, give or take [`GPS_JITTER_M`], and no further ahead in
/// time than [`MAX_TIME_JUMP_MS`]
fn plausible(previous: GpsFix, fix: GpsFix) -> bool {
    fix.time_ms - previous.time_ms <= MAX_TIME_JUMP_MS
        && out_of_reach_m(previous, fix) <= GPS_JITTER_M
}

/// Whether `to` is over [`JUMP_M`] further from `from` than the car could have come
pub(crate) fn is_jump(from: GpsFix, to: GpsFix) -> bool {
    out_of_reach_m(from, to) > JUMP_M
}

/// How much further `to` is from `from` than the car could have come; negative if it could have
fn out_of_reach_m(from: GpsFix, to: GpsFix) -> f64 {
    let elapsed_s = (to.time_ms - from.time_ms).max(0.0) / 1000.0;
    from.point.distance_m(to.point) - MAX_SPEED_M_PER_S * elapsed_s
}

/// Times the current run's laps on every track as GPS fixes arrive, sends every client each fix it keeps, meters the energy each uses from the motor
/// controller's readings, finds where the driver braked from the front brake pressure, and sends the clients the tracks
/// and the laps each second and whenever the tracks change (see [`send`])
pub async fn track_handler(
    cancel_token: CancellationToken,
    mut data_channel: broadcast::Receiver<ClientData>,
    argos_pool: ArgosPoolHandle,
    TracksChanged(tracks_changed): TracksChanged,
    LiveRunHandle(live_run): LiveRunHandle,
    io: SocketIo,
) {
    info!(task = "track_handler", "starting");
    let mut tracks: Vec<PublicTrack> = Vec::new();
    let mut tracks_current = false;
    let mut gps_fixes = GpsFixPairer::default();
    let mut send_interval = tokio::time::interval(Duration::from_secs(1));
    // The time of the last datapoint received, on any topic, to age out a live lap the car stopped driving. The last,
    // not the largest, so one datapoint stamped far ahead can't hide the live lap past the next one
    let mut latest_ms = f64::NEG_INFINITY;
    let mut sent = Default::default();
    loop {
        tokio::select! {
            // queued data first, so a slow track load on a tick can't leave GPS fixes waiting behind the next one
            biased;
            () = cancel_token.cancelled() => {
                debug!("Shutting down track handler!");
                save_laps(argos_pool.clone(), lap_rows(&*live_run.lock().await)).await;
                break;
            },
            () = tracks_changed.notified() => {
                tracks_current = reload_tracks(&argos_pool, &mut tracks, &live_run).await;
                send(&io, &tracks, &live_run, latest_ms, &mut sent).await;
            },
            res = data_channel.recv() => {
                match res {
                    Ok(data) => {
                        let (run_id, timestamp_us) = (data.run_id, data.timestamp.timestamp_micros());
                        let time_ms = timestamp_us as f64 / 1000.0;
                        latest_ms = time_ms;
                        // a fix arrives as a latitude and a longitude datapoint, paired back up here
                        if let Some(fix) = gps_fixes.push(&data.name, data.value, timestamp_us) {
                            let kept = following(&live_run, run_id, &argos_pool).await.push(run_id, fix);
                            // only the fixes the trace keeps go to the client, so its live trace matches `/trace`
                            if kept {
                                emit(&io, GPS_FIX_SOCKET_KEY, &fix).await;
                            }
                        } else if let Some(push) = push_reading(&data.name) {
                            let mut live_run = following(&live_run, run_id, &argos_pool).await;
                            push(&mut live_run, run_id, time_ms, f64::from(data.value.as_f32()));
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        warn!("Track handler lagged behind, skipped {} messages!", n);
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        debug!("Socket data channel closed, shutting down track handler!");
                        break;
                    }
                }
            },
            _ = send_interval.tick() => {
                // the first tick is immediate, so this loads the tracks on start and retries a failed load
                if !tracks_current {
                    tracks_current = reload_tracks(&argos_pool, &mut tracks, &live_run).await;
                }
                send(&io, &tracks, &live_run, latest_ms, &mut sent).await;
            },
        }
    }
}

/// The live run, locked to take data of `run_id`. A new run clears the last one's laps, so they're saved first, off the
/// handler's loop
async fn following<'a>(
    live_run: &'a Mutex<LiveRun>,
    run_id: i32,
    argos_pool: &ArgosPoolHandle,
) -> MutexGuard<'a, LiveRun> {
    let live_run = live_run.lock().await;
    if run_id != live_run.run_id() {
        tokio::spawn(save_laps(argos_pool.clone(), lap_rows(&live_run)));
    }
    live_run
}

/// Loads the tracks and times the run on them, returning whether it could
async fn reload_tracks(
    argos_pool: &ArgosPoolHandle,
    tracks: &mut Vec<PublicTrack>,
    live_run: &Mutex<LiveRun>,
) -> bool {
    match tokio::time::timeout(LOAD_TRACKS_TIMEOUT, load_tracks(argos_pool)).await {
        Ok(Ok(loaded)) => {
            *tracks = loaded;
            live_run.lock().await.set_tracks(tracks);
            true
        }
        Ok(Err(err)) => {
            warn!("Could not load the tracks: {:?}", err);
            false
        }
        Err(_) => {
            warn!("Timed out loading the tracks");
            false
        }
    }
}

async fn load_tracks(argos_pool: &ArgosPoolHandle) -> Result<Vec<PublicTrack>, ScyllaError> {
    // no tracks until the database connects, which then wakes this handler to load them
    let Some(pool) = argos_pool.0.get() else {
        return Ok(Vec::new());
    };
    let mut db = pool.get().await?;
    let tracks = track_service::get_all_tracks(&mut db).await?;
    Ok(tracks.into_iter().map(PublicTrack::from).collect())
}

/// The timed laps of `live_run` as rows to save
fn lap_rows(live_run: &LiveRun) -> Vec<NewLap> {
    live_run
        .timers
        .iter()
        .flat_map(|(&track_id, timer)| {
            let timed = timer.laps().iter().filter(|lap| !lap.untimed);
            timed.map(move |lap| NewLap {
                runId: live_run.run_id,
                trackId: track_id,
                startMs: lap.start_ms,
                endMs: lap.end_ms,
            })
        })
        .collect()
}

/// Saves a run's laps, so they outlast it
async fn save_laps(argos_pool: ArgosPoolHandle, laps: Vec<NewLap>) {
    if laps.is_empty() {
        return;
    }
    let saved = match argos_pool.get().await {
        Ok(mut db) => lap_service::add_laps(&mut db, &laps)
            .await
            .map_err(ScyllaError::from),
        Err(err) => Err(err),
    };
    if let Err(err) = saved {
        warn!("Could not save {} laps: {:?}", laps.len(), err);
    }
}

/// Sends every client the tracks and the laps. The completed laps of a long run are too large to send over the pit's
/// Wi-Fi every second, 40 KB at 150 laps, so a client that has the latest gets just the laps being driven. `last_sent` is
/// the laps as last sent, and `had_by` the clients that have its completed ones
async fn send(
    io: &SocketIo,
    tracks: &[PublicTrack],
    live_run: &Mutex<LiveRun>,
    latest_ms: f64,
    (last_sent, had_by): &mut (RunLaps, HashSet<Sid>),
) {
    emit(io, TRACKS_SOCKET_KEY, tracks).await;
    let run_laps = live_run.lock().await.run_laps(latest_ms);
    if (last_sent.run_id, &last_sent.laps) != (run_laps.run_id, &run_laps.laps) {
        had_by.clear();
    }
    let live = json!({ "runId": run_laps.run_id, "live": run_laps.live });
    for socket in io.sockets() {
        // a failure is routine, as in `emit`: a client still connecting or with no room gets them next time
        if had_by.contains(&socket.id) {
            socket.emit(LIVE_LAPS_SOCKET_KEY, &live).ok();
        } else if socket.emit(LAPS_SOCKET_KEY, &run_laps).is_ok() {
            had_by.insert(socket.id);
        }
    }
    *last_sent = run_laps;
}

/// Logs a failed emit as `send_socket_msg` does: a transmit error is routine, any other is a bug
async fn emit<T: Serialize + ?Sized>(io: &SocketIo, socket_key: &str, data: &T) {
    match io.emit(socket_key, data).await {
        Ok(()) => (),
        Err(BroadcastError::Socket(e)) => trace!("Socket: Transmit error: {:?}", e),
        Err(err) => warn!("Socket: {} error: {}", socket_key, err),
    }
}
