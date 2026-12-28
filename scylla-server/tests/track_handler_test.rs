use std::{collections::BTreeMap, sync::Arc, time::Duration};

use diesel_async::pooled_connection::AsyncDieselConnectionManager;
use scylla_server::{
    ArgosPoolHandle, ClientData, PoolHandle,
    lap_energy::{DC_CURRENT_TOPIC, INPUT_VOLTAGE_TOPIC},
    lap_timing::{GPS_LOCATION_TOPIC, GeoPoint, GpsFix, Lap, METRES_PER_DEGREE, TimingLine},
    track_handler::{LiveRun, LiveRunHandle, TracksChanged, track_handler},
    transformers::track_transformer::PublicTrack,
};
use socketioxide::{SocketIo, extract::SocketRef};
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

const LINE_LON: f64 = -71.0;
/// A power of two, so a fix either side of the line crosses it exactly halfway in time; about 10 m east-west here
const STEP: f64 = 1.0 / 8192.0;

fn track(id: i32, start_line: Option<TimingLine>) -> PublicTrack {
    PublicTrack {
        id,
        name: "Endurance".to_owned(),
        start_line,
        finish_line: None,
    }
}

fn start_line(lon: f64) -> TimingLine {
    TimingLine {
        a: GeoPoint {
            lat: 42.0 + STEP,
            lon,
        },
        b: GeoPoint {
            lat: 42.0 - STEP,
            lon,
        },
    }
}

/// A fix west of the line at 0, 4, 8, … s and east of it at 2, 6, 10, … s, so fixes 2 s apart cross it halfway between
fn fix(second: i64) -> GpsFix {
    let side = if (second / 2) % 2 == 0 { -STEP } else { STEP };
    GpsFix {
        point: GeoPoint {
            lat: 42.0,
            lon: LINE_LON + side,
        },
        time_ms: second as f64 * 1000.0,
    }
}

fn push_seconds(live_run: &mut LiveRun, run_id: i32, seconds: &[i64]) {
    for &second in seconds {
        live_run.push(run_id, fix(second));
    }
}

/// A lap's times and energy, what most tests here check of it
type Timed = (Lap, Option<f64>);

/// A lap without its energy, as the run has no motor controller readings in it
fn lap(start_ms: f64, end_ms: f64) -> Timed {
    metered_lap(start_ms, end_ms, None)
}

fn metered_lap(start_ms: f64, end_ms: f64, energy_wh: Option<f64>) -> Timed {
    let lap = Lap {
        start_ms,
        end_ms,
        duration_ms: end_ms - start_ms,
    };
    (lap, energy_wh)
}

/// The times and energy of the run's laps on `track_id`
fn laps_on(live_run: &LiveRun, track_id: i32) -> Vec<Timed> {
    live_run.run_laps().laps[&track_id]
        .iter()
        .map(|metered| (metered.lap, metered.energy_wh))
        .collect()
}

/// 360 V at 80 A every 125 ms, so 1 Wh exactly between readings and 8 Wh a second
const VOLTS: f64 = 360.0;
const AMPS: f64 = 80.0;
const READING_MS: usize = 125;

/// The motor controller's readings of `run_id` from `from_ms` to `to_ms` inclusive
fn push_power(live_run: &mut LiveRun, run_id: i32, from_ms: i32, to_ms: i32) {
    push_current(live_run, run_id, from_ms, to_ms, AMPS);
}

/// As [`push_power`], at `amps`: negative while the motor regenerates
fn push_current(live_run: &mut LiveRun, run_id: i32, from_ms: i32, to_ms: i32, amps: f64) {
    for time_ms in (from_ms..=to_ms).step_by(READING_MS) {
        live_run.push_voltage(run_id, f64::from(time_ms), VOLTS);
        live_run.push_current(run_id, f64::from(time_ms), amps);
    }
}

#[test]
fn laps_are_timed_on_every_track_with_a_start_line_as_fixes_arrive() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[
        track(7, Some(start_line(LINE_LON))),
        track(8, Some(start_line(LINE_LON + 1.0))),
        track(9, None),
    ]);

    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    assert_eq!(live_run.run_laps().run_id, 3);
    assert_eq!(
        laps_on(&live_run, 7),
        [lap(1000.0, 3000.0), lap(3000.0, 5000.0)]
    );
    assert_eq!(laps_on(&live_run, 8), []);
    assert!(!live_run.run_laps().laps.contains_key(&9));
}

#[test]
fn each_lap_has_the_energy_used_between_its_crossings_once_the_readings_cover_it() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    push_power(&mut live_run, 3, 0, 4000);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    assert_eq!(
        laps_on(&live_run, 7),
        [
            metered_lap(1000.0, 3000.0, Some(16.0)),
            metered_lap(3000.0, 5000.0, None)
        ]
    );

    push_power(&mut live_run, 3, 4125, 5000);

    assert_eq!(
        laps_on(&live_run, 7)[1],
        metered_lap(3000.0, 5000.0, Some(16.0))
    );
}

#[test]
fn a_fix_no_newer_than_the_last_is_dropped() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    push_seconds(&mut live_run, 3, &[0, 2, 4]);
    // where the last fix was, so only its time gives it away
    live_run.push(3, fix_at(fix(4).point, 3000.0));
    push_seconds(&mut live_run, 3, &[6]);

    assert_eq!(
        laps_on(&live_run, 7),
        [lap(1000.0, 3000.0), lap(3000.0, 5000.0)]
    );
}

#[test]
fn setting_the_tracks_times_the_run_so_far() {
    let mut live_run = LiveRun::default();
    push_seconds(&mut live_run, 3, &[0, 2, 4]);
    assert_eq!(live_run.run_laps().laps, BTreeMap::new());

    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    assert_eq!(laps_on(&live_run, 7), [lap(1000.0, 3000.0)]);
}

#[test]
fn a_new_run_starts_its_laps_and_their_energy_over() {
    let [mut live_run, mut fresh] = [(); 2].map(|()| {
        let mut live_run = LiveRun::default();
        live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
        live_run
    });
    push_power(&mut live_run, 3, 0, 4000);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    // no lap yet, then one with the same times as run 3's first
    for seconds in [&[0][..], &[2, 4]] {
        push_seconds(&mut live_run, 4, seconds);
        push_seconds(&mut fresh, 4, seconds);

        assert_eq!(live_run.run_laps(), fresh.run_laps());
    }
}

/// A fix at `point` at `time_ms`
fn fix_at(point: GeoPoint, time_ms: f64) -> GpsFix {
    GpsFix { point, time_ms }
}

#[test]
fn a_gps_jump_is_dropped_with_the_fix_after_it() {
    let mut live_run = LiveRun::default();
    live_run.push(3, fix(0));
    // a kilometre in a second; the next fix is just as far from it, so it goes too
    live_run.push(
        3,
        fix_at(
            GeoPoint {
                lat: 42.01,
                lon: LINE_LON,
            },
            1000.0,
        ),
    );
    push_seconds(&mut live_run, 3, &[2, 4]);

    assert_eq!(live_run.trace(3), [fix(0), fix(4)]);
}

/// A fix 300 m north of the course, at `time_ms`
fn off_course(time_ms: f64) -> GpsFix {
    fix_at(
        GeoPoint {
            lat: fix(0).point.lat + 300.0 / METRES_PER_DEGREE,
            lon: LINE_LON,
        },
        time_ms,
    )
}

#[test]
fn a_jump_that_lasts_several_fixes_is_dropped_whole() {
    let mut live_run = LiveRun::default();
    live_run.push(3, fix(0));
    // the second and third could each follow the one before it, but not the car's last place
    for time_ms in [100.0, 200.0, 300.0] {
        live_run.push(3, off_course(time_ms));
    }
    push_seconds(&mut live_run, 3, &[1, 2]);

    assert_eq!(live_run.trace(3), [fix(0), fix(2)]);
}

#[test]
fn a_small_shift_that_lasts_drops_only_the_fix_it_shows_in() {
    let mut live_run = LiveRun::default();
    // east at 39 m/s, a fix every 0.1 s, and 8 m further on from the sixth: at that speed it stays out of the car's reach
    let fixes: Vec<GpsFix> = (0..10)
        .map(|i| {
            east_of_line(
                f64::from(i) * 3.9 + if i < 5 { 0.0 } else { 8.0 },
                f64::from(i) * 100.0,
            )
        })
        .collect();
    for &fix in &fixes {
        live_run.push(3, fix);
    }

    assert_eq!(live_run.trace(3), [&fixes[..5], &fixes[6..]].concat());
}

/// A fix `metres` east of the line, level with its middle, at `time_ms`
fn east_of_line(metres: f64, time_ms: f64) -> GpsFix {
    fix_at(
        GeoPoint {
            lat: 42.0,
            lon: LINE_LON + metres / (METRES_PER_DEGREE * 42_f64.to_radians().cos()),
        },
        time_ms,
    )
}

#[test]
fn a_fix_past_the_speed_limit_by_gps_jitter_is_kept() {
    let mut live_run = LiveRun::default();
    // 5 m in 0.1 s: past the 4 m that 40 m/s allows, within it plus the jitter allowance
    let fixes = [east_of_line(-10.0, 0.0), east_of_line(-5.0, 100.0)];
    for fix in fixes {
        live_run.push(3, fix);
    }

    assert_eq!(live_run.trace(3), fixes);
}

#[test]
fn a_jump_past_the_speed_limit_and_gps_jitter_is_dropped_and_times_no_lap() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    // a lap opens at 1 s; kept, the 6.5 m jump in 0.1 s would cross back at 3.015 s and close it
    let fixes = [
        east_of_line(-10.0, 0.0),
        east_of_line(10.0, 2000.0),
        east_of_line(1.0, 3000.0),
    ];
    for fix in fixes {
        live_run.push(3, fix);
    }
    live_run.push(3, east_of_line(-5.5, 3100.0));

    assert_eq!(live_run.trace(3), fixes);
    assert_eq!(live_run.run_laps().laps[&7], []);
}

#[test]
fn a_jump_across_the_line_that_lasts_over_a_second_is_dropped_whole_and_times_no_lap() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    // a lap opens at 1 s, and the car stops 20 m past the line; from 10 s its GPS is 40 m back for 1.5 s, by the end of
    // which the car could have driven there
    let fixes: Vec<GpsFix> = (0..=150_i32)
        .map(|i| {
            let jump_m = if (100..115).contains(&i) { 40.0 } else { 0.0 };
            east_of_line(f64::from(i.min(30)) - 10.0 - jump_m, f64::from(i) * 100.0)
        })
        .collect();
    for &fix in &fixes {
        live_run.push(3, fix);
    }

    assert_eq!(laps_on(&live_run, 7), []);
    assert_eq!(live_run.trace(3), [&fixes[..100], &fixes[116..]].concat());
}

#[test]
fn a_fix_that_arrives_late_is_dropped_alone() {
    let mut live_run = LiveRun::default();
    // east at 30 m/s, a fix every 0.1 s; the one at 0.6 s comes 0.4 s late, 12 m behind the car by then
    let at = |i: i32| east_of_line(f64::from(i) * 3.0, f64::from(i) * 100.0);
    for i in [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 6, 11, 12] {
        live_run.push(3, at(i));
    }

    assert_eq!(
        live_run.trace(3),
        [0, 1, 2, 3, 4, 5, 7, 8, 9, 10, 11, 12].map(at)
    );
}

#[test]
fn a_fix_with_its_clock_far_ahead_doesnt_hold_back_the_fixes_after_it() {
    let mut live_run = LiveRun::default();
    live_run.push(3, fix(0));
    live_run.push(3, fix_at(fix(0).point, 3_600_000.0));
    push_seconds(&mut live_run, 3, &[2, 4]);

    assert_eq!(live_run.trace(3), [fix(0), fix(4)]);
}

#[test]
fn a_fix_off_the_globe_or_at_0_0_is_dropped() {
    let mut live_run = LiveRun::default();
    live_run.push(3, fix(0));
    live_run.push(
        3,
        fix_at(
            GeoPoint {
                lat: f64::NAN,
                lon: LINE_LON,
            },
            1000.0,
        ),
    );
    live_run.push(3, fix_at(GeoPoint { lat: 0.0, lon: 0.0 }, 1500.0));
    push_seconds(&mut live_run, 3, &[2]);

    assert_eq!(live_run.trace(3), [fix(0), fix(2)]);
}

#[test]
fn the_trace_is_the_live_runs_fixes_so_far() {
    let mut live_run = LiveRun::default();
    push_seconds(&mut live_run, 3, &[0, 2, 4]);

    assert_eq!(live_run.trace(3), [fix(0), fix(2), fix(4)]);
    assert_eq!(live_run.trace(2), []);
}

#[test]
fn a_long_runs_trace_is_its_last_10_minutes() {
    let mut live_run = LiveRun::default();
    push_seconds(&mut live_run, 3, &(0..=20_000).collect::<Vec<_>>());

    let last_10_minutes: Vec<_> = (19_400..=20_000).map(fix).collect();
    assert_eq!(live_run.trace(3), last_10_minutes);
}

fn client_data(name: &str, values: Vec<f32>, time_ms: i64) -> ClientData {
    ClientData {
        run_id: 3,
        name: name.to_owned(),
        unit: String::new(),
        values,
        timestamp: chrono::DateTime::from_timestamp_millis(time_ms).unwrap(),
    }
}

/// `fix(second)` as the car sends it; its degrees survive the f32 exactly
fn gps_data(second: i64) -> ClientData {
    let fix = fix(second);
    client_data(
        GPS_LOCATION_TOPIC,
        vec![fix.point.lat as f32, fix.point.lon as f32],
        second * 1000,
    )
}

/// The live run once the track handler, with `argos_pool` for its tracks, has read `data`
async fn live_run_after(
    argos_pool: ArgosPoolHandle,
    data: impl IntoIterator<Item = ClientData>,
) -> LiveRunHandle {
    let (data_send, data_recv) = broadcast::channel(10_000);
    let (_, io) = SocketIo::new_layer();
    // as main.rs does; the handler's sends go to the default namespace
    io.ns("/", async |_: SocketRef| {});
    let live_run = LiveRunHandle::default();
    let handler = tokio::spawn(track_handler(
        CancellationToken::new(),
        data_recv,
        argos_pool,
        TracksChanged::default(),
        live_run.clone(),
        io,
    ));
    // the handler loads the tracks as it starts, so this data arrives while that load is under way
    tokio::time::sleep(Duration::from_millis(100)).await;
    for datum in data {
        data_send.send(datum).unwrap();
    }

    // the handler stops once it has read every message on the closed channel
    drop(data_send);
    handler.await.unwrap();
    live_run
}

/// The live run's trace once the track handler has read one GPS fix behind a burst of other data, as busy as the car,
/// with `argos_pool` for its tracks
async fn trace_after_one_fix(argos_pool: ArgosPoolHandle) -> Vec<GpsFix> {
    let other_data = std::iter::repeat_n(("BMS/Pack/Voltage", vec![400.0]), 5_000);
    let data = other_data
        .chain([(GPS_LOCATION_TOPIC, vec![42.5, -71.25])])
        .map(|(name, values)| client_data(name, values, 1_000));
    live_run_after(argos_pool, data)
        .await
        .0
        .lock()
        .await
        .trace(3)
}

#[tokio::test]
async fn the_track_handler_meters_each_laps_energy() {
    let power = (0..=4000).step_by(READING_MS).flat_map(|time_ms| {
        [(INPUT_VOLTAGE_TOPIC, VOLTS), (DC_CURRENT_TOPIC, AMPS)]
            .map(|(topic, value)| client_data(topic, vec![value as f32], time_ms))
    });
    let data = power.chain([0, 2, 4].map(gps_data));

    let live_run = live_run_after(ArgosPoolHandle::default(), data).await;

    let mut live_run = live_run.0.lock().await;
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    let laps = &live_run.run_laps().laps[&7];
    assert_eq!(laps.len(), 1);
    assert_eq!(laps[0].energy_wh, Some(16.0));
}

#[tokio::test]
async fn the_track_handler_keeps_the_live_runs_gps_fixes() {
    assert_eq!(
        trace_after_one_fix(ArgosPoolHandle::default()).await,
        [GpsFix::new(42.5, -71.25, 1_000_000)]
    );
}

#[tokio::test]
async fn the_track_handler_keeps_taking_gps_fixes_while_the_tracks_database_hangs() {
    // accepts connections and never answers, like a database that has stopped responding
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!(
        "postgres://postgres@{}/argos",
        listener.local_addr().unwrap()
    );
    let hung = PoolHandle::builder().build_unchecked(AsyncDieselConnectionManager::new(url));

    let trace = tokio::time::timeout(
        Duration::from_secs(5),
        trace_after_one_fix(ArgosPoolHandle(Arc::new(hung.into()))),
    )
    .await;

    assert_eq!(
        trace.expect("GPS intake stalled behind the tracks load"),
        [GpsFix::new(42.5, -71.25, 1_000_000)]
    );
}
