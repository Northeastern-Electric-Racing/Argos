use std::{collections::BTreeMap, sync::Arc, time::Duration};

use diesel_async::pooled_connection::AsyncDieselConnectionManager;
use engineioxide::Packet;
use scylla_server::{
    ArgosPoolHandle, ClientData, DataValue, PoolHandle,
    braking::BRAKE_PRESSURE_TOPIC,
    lap_energy::{DC_CURRENT_TOPIC, INPUT_VOLTAGE_TOPIC},
    lap_timing::{
        GPS_LATITUDE_TOPIC, GPS_LONGITUDE_TOPIC, GeoPoint, GpsFix, Lap, MAX_LAP_MS,
        METRES_PER_DEGREE, TimingLine,
    },
    track_handler::{
        LapRanges, LiveLap, LiveRun, LiveRunHandle, PACK_TEMP_TOPIC, Place, SOC_TOPIC, SPEED_TOPIC,
        TracksChanged, track_handler,
    },
    transformers::track_transformer::PublicTrack,
};
use serde_json::json;
use socketioxide::{SocketIo, extract::SocketRef};
use tokio::sync::{broadcast, mpsc::Receiver};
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
        untimed: false,
    };
    (lap, energy_wh)
}

/// The times and energy of the run's laps on `track_id`
fn laps_on(live_run: &mut LiveRun, track_id: i32) -> Vec<Timed> {
    live_run.run_laps(0.0).laps[&track_id]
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

    assert_eq!(live_run.run_laps(0.0).run_id, 3);
    assert_eq!(
        laps_on(&mut live_run, 7),
        [lap(1000.0, 3000.0), lap(3000.0, 5000.0)]
    );
    assert_eq!(laps_on(&mut live_run, 8), []);
    assert!(!live_run.run_laps(0.0).laps.contains_key(&9));
}

#[test]
fn each_lap_has_the_energy_used_between_its_crossings_once_the_readings_cover_it() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    push_power(&mut live_run, 3, 0, 4875);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    assert_eq!(
        laps_on(&mut live_run, 7),
        [
            metered_lap(1000.0, 3000.0, Some(16.0)),
            metered_lap(3000.0, 5000.0, None)
        ]
    );

    // the first reading after the lap's end, which the energy up to its end is read from
    push_power(&mut live_run, 3, 5125, 5125);

    assert_eq!(
        laps_on(&mut live_run, 7)[1],
        metered_lap(3000.0, 5000.0, Some(16.0))
    );
}

#[test]
fn late_readings_correct_a_lap_that_ended_long_ago_and_leave_the_rest() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    // a gap in the second lap, which the late readings fill
    push_power(&mut live_run, 3, 0, 4000);
    push_power(&mut live_run, 3, 4625, 20_000);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6, 8, 20]);
    let used = Some(16.0);
    let laps = |second_wh| {
        [
            metered_lap(1000.0, 3000.0, used),
            metered_lap(3000.0, 5000.0, second_wh),
            metered_lap(5000.0, 7000.0, used),
        ]
    };
    assert_eq!(laps_on(&mut live_run, 7), laps(None));

    push_power(&mut live_run, 3, 4125, 4500);

    assert_eq!(laps_on(&mut live_run, 7), laps(used));
}

/// Where the car was braking `time_ms` into the run, three quarters of the way from a fix west of the line to the next,
/// east of it: 1.5 s after the fix at 0 s, or at 4 s
fn braking_point(time_ms: f64) -> GpsFix {
    GpsFix {
        point: GeoPoint {
            lat: 42.0,
            lon: LINE_LON + STEP / 2.0,
        },
        time_ms,
    }
}

/// The braking points of the run's laps on `track_id`, lap by lap
fn braking_on(live_run: &mut LiveRun, track_id: i32) -> Vec<Vec<GpsFix>> {
    live_run.run_laps(0.0).laps[&track_id]
        .iter()
        .map(|metered| metered.braking_points.clone())
        .collect()
}

/// The front brake pressure readings of `run_id` as (ms, psi): braking 1.5 s and 5.5 s in, letting off in between
fn brake_at_1_5_and_5_5_s(live_run: &mut LiveRun, run_id: i32) {
    for (time_ms, psi) in [
        (1450.0, 125.0),
        (1550.0, 500.0),
        (2000.0, 0.0),
        (5450.0, 125.0),
        (5550.0, 500.0),
    ] {
        live_run.push_brake(run_id, time_ms, psi);
    }
}

#[test]
fn each_lap_has_the_braking_points_in_it_and_the_live_lap_those_so_far() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    brake_at_1_5_and_5_5_s(&mut live_run, 3);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    assert_eq!(
        braking_on(&mut live_run, 7),
        [vec![braking_point(1500.0)], vec![]]
    );
    assert_eq!(
        live_run.run_laps(6000.0).live[&7].braking_points,
        [braking_point(5500.0)]
    );
}

#[test]
fn setting_the_tracks_places_the_braking_so_far_in_the_laps_they_time() {
    let mut live_run = LiveRun::default();
    brake_at_1_5_and_5_5_s(&mut live_run, 3);
    push_seconds(&mut live_run, 3, &[0, 2, 4]);

    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    assert_eq!(laps_on(&mut live_run, 7), [lap(1000.0, 3000.0)]);
    assert_eq!(braking_on(&mut live_run, 7), [vec![braking_point(1500.0)]]);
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
        laps_on(&mut live_run, 7),
        [lap(1000.0, 3000.0), lap(3000.0, 5000.0)]
    );
}

#[test]
fn setting_the_tracks_times_the_run_so_far() {
    let mut live_run = LiveRun::default();
    push_seconds(&mut live_run, 3, &[0, 2, 4]);
    assert_eq!(live_run.run_laps(0.0).laps, BTreeMap::new());

    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    assert_eq!(laps_on(&mut live_run, 7), [lap(1000.0, 3000.0)]);
}

/// Metres from the line to a fix either side of it
fn half_step_m() -> f64 {
    STEP * 42_f64.to_radians().cos() * METRES_PER_DEGREE
}

fn assert_near(actual: f64, expected: f64) {
    assert!((actual - expected).abs() < 1e-6, "{actual} vs {expected}");
}

#[test]
fn each_lap_is_measured_along_its_fixes_with_the_hottest_pack_temperature_read_in_it() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    for (time_ms, celsius) in [(0.0, 30.0), (2000.0, 33.0), (2500.0, 31.0), (4000.0, 35.0)] {
        live_run.push_pack_temp(3, time_ms, celsius);
    }

    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    let laps = live_run.run_laps(0.0).laps.remove(&7).unwrap();
    // from the line out to a fix and back
    assert_near(laps[0].distance_m, 2.0 * half_step_m());
    assert_eq!(
        laps.iter()
            .map(|lap| lap.max_pack_temp_c)
            .collect::<Vec<_>>(),
        [Some(33.0), Some(35.0)]
    );
    // at 0, 10 and 20 m along: the lap starts at 1 s, after the reading at 0 s, and reaches 10 m just before 2 s
    assert_eq!(laps[0].profile.pack_temp_c, [None, None, Some(31.0)]);
}

#[test]
fn a_lap_without_pack_temperature_readings_has_no_max() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);

    push_seconds(&mut live_run, 3, &[0, 2, 4]);

    let laps = live_run.run_laps(0.0).laps.remove(&7).unwrap();
    assert_eq!(laps[0].max_pack_temp_c, None);
    assert_eq!(laps[0].profile.pack_temp_c, [None; 3]);
}

/// The state of charge at the end of each lap the run has on `track_id`
fn soc_ends_on(live_run: &mut LiveRun, track_id: i32) -> Vec<Option<f64>> {
    live_run.run_laps(0.0).laps[&track_id]
        .iter()
        .map(|lap| lap.soc_end_pct)
        .collect()
}

#[test]
fn each_lap_ends_at_the_newest_state_of_charge_read_up_to_5_s_before_its_end() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    for (time_ms, charge) in [
        (0.0, 0.82),
        (2500.0, 0.815),
        (3000.0, 0.81),
        (3500.0, 0.805),
    ] {
        live_run.push_soc(3, time_ms, charge);
    }

    push_seconds(&mut live_run, 3, &[0, 2, 4, 6, 8, 10]);

    // laps end at 3, 5, 7 and 9 s: the reading at an end counts, one after it doesn't, and by 9 s the last is 5.5 s old
    assert_eq!(
        soc_ends_on(&mut live_run, 7),
        [Some(81.0), Some(80.5), Some(80.5), None]
    );
}

#[test]
fn a_state_of_charge_read_exactly_5_s_before_a_lap_ends_counts() {
    for (read_ms, last_lap) in [(4000.0, Some(70.0)), (3999.0, None)] {
        let mut live_run = LiveRun::default();
        live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
        live_run.push_soc(3, read_ms, 0.7);

        push_seconds(&mut live_run, 3, &[0, 2, 4, 6, 8, 10]);

        // laps end at 3, 5, 7 and 9 s: the last, 5 s after the reading at 4 s, has it, and not one a moment older
        assert_eq!(
            soc_ends_on(&mut live_run, 7),
            [None, Some(70.0), Some(70.0), last_lap]
        );
    }
}

#[test]
fn moving_the_start_line_reads_the_state_of_charge_at_the_retimed_laps_ends() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    for (time_ms, charge) in [(3000.0, 0.81), (5500.0, 0.79)] {
        live_run.push_soc(3, time_ms, charge);
    }
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6, 8]);

    // the lap from 2.5 to 5.5 s, as in the test above
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON + STEP / 2.0)))]);

    assert_eq!(soc_ends_on(&mut live_run, 7), [Some(79.0)]);
}

#[test]
fn moving_the_start_line_measures_the_retimed_laps_from_their_new_crossings() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6, 8]);
    assert_eq!(laps_on(&mut live_run, 7).len(), 3);

    // a quarter of the way to the fixes east of it, so the run crosses it at 1.5, 2.5, 5.5 and 6.5 s, and only the lap
    // from 2.5 to 5.5 s is long enough to time
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON + STEP / 2.0)))]);

    let laps = live_run.run_laps(0.0).laps.remove(&7).unwrap();
    assert_eq!(
        laps.iter().map(|lap| lap.lap).collect::<Vec<_>>(),
        [lap(2500.0, 5500.0).0]
    );
    assert_near(laps[0].distance_m, 3.0 * half_step_m());
}

#[test]
fn the_lap_being_driven_is_measured_so_far() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    live_run.push_pack_temp(3, 4500.0, 34.0);
    live_run.push_pack_temp(3, 5500.0, 32.0);

    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    let live = &live_run.run_laps(6000.0).live[&7];
    // from the line at 5 s to the fix east of it at 6 s
    assert_near(live.distance_m, half_step_m());
    assert_eq!(live.max_pack_temp_c, Some(32.0));
}

#[test]
fn each_lap_and_the_lap_being_driven_have_their_speed_in_km_h_and_power_along_them() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    for (time_ms, mph) in [
        (900.0, 10.0),
        (1900.0, 20.0),
        (2900.0, 30.0),
        (4950.0, 40.0),
        (5950.0, 50.0),
    ] {
        live_run.push_speed(3, time_ms, mph);
    }
    push_power(&mut live_run, 3, 0, 6000);

    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    // the first lap reaches 0 and 10 m along a tenth of the way from one reading to the next, and 20 m in a gap; the lap
    // being driven reaches 0 m between two and 10 m just after the newest
    let laps = live_run.run_laps(0.0).laps.remove(&7).unwrap();
    assert_eq!(laps[0].profile.speed_kmh, [Some(18), Some(34), None]);
    let live = &live_run.run_laps(6000.0).live[&7];
    assert_eq!(live.profile.speed_kmh, [Some(65), Some(80)]);
    assert_eq!(live.profile.hv_power_kw, [Some(29); 2]);
}

#[test]
fn a_tracks_ranges_are_the_lowest_and_highest_samples_of_its_completed_laps() {
    let mut live_run = LiveRun::default();
    let far = track(8, Some(start_line(LINE_LON + 1.0)));
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON))), far]);
    // the last is in the lap being driven, which the client has the samples of
    for (time_ms, mph) in [
        (0.0, 10.0),
        (1000.0, 10.0),
        (2000.0, 20.0),
        (3000.0, 30.0),
        (4000.0, 30.0),
        (5000.0, 30.0),
        (5500.0, 90.0),
    ] {
        live_run.push_speed(3, time_ms, mph);
    }
    push_power(&mut live_run, 3, 0, 6000);

    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    let ranges = live_run.run_laps(6000.0).ranges;
    assert_eq!(ranges[&7].speed_kmh, Some((16, 48)));
    assert_eq!(ranges[&7].hv_power_kw, Some((29, 29)));
    assert_eq!(ranges[&8], LapRanges::default());
}

#[test]
fn a_new_run_starts_its_laps_and_every_reading_over() {
    let [mut live_run, mut fresh] = [(); 2].map(|()| {
        let mut live_run = LiveRun::default();
        live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
        live_run
    });
    push_power(&mut live_run, 3, 0, 4000);
    brake_at_1_5_and_5_5_s(&mut live_run, 3);
    live_run.push_pack_temp(3, 2000.0, 50.0);
    live_run.push_soc(3, 2000.0, 0.6);
    live_run.push_speed(3, 900.0, 10.0);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);

    // no lap yet, then one with the same times as run 3's first
    for seconds in [&[0][..], &[2, 4]] {
        push_seconds(&mut live_run, 4, seconds);
        push_seconds(&mut fresh, 4, seconds);

        assert_eq!(live_run.run_laps(0.0), fresh.run_laps(0.0));
    }
}

/// A live lap's start, newest fix and energy so far, what the live lap tests here check of it
type LiveTimed = (f64, f64, Option<f64>);

/// The run's live laps as of `latest_ms`, by track
fn live_laps(live_run: &mut LiveRun, latest_ms: f64) -> BTreeMap<i32, LiveTimed> {
    live_run
        .run_laps(latest_ms)
        .live
        .into_iter()
        .map(|(track_id, live)| (track_id, (live.start_ms, live.last_fix_ms, live.energy_wh)))
        .collect()
}

/// Track 7's lap being driven since `start_ms`, as of the fix at `last_fix_ms`
fn live_on_7(start_ms: f64, last_fix_ms: f64, energy_wh: Option<f64>) -> BTreeMap<i32, LiveTimed> {
    BTreeMap::from([(7, (start_ms, last_fix_ms, energy_wh))])
}

/// A run timed on track 7 with fixes at 0, 2, 4 and 6 s: laps from 1 to 3 s and 3 to 5 s, and one open since 5 s
fn run_driving_since_5_s() -> LiveRun {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[
        track(7, Some(start_line(LINE_LON))),
        track(8, Some(start_line(LINE_LON + 1.0))),
    ]);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);
    live_run
}

#[test]
fn there_is_no_live_lap_before_the_first_start_crossing() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    push_seconds(&mut live_run, 3, &[0]);

    assert_eq!(live_laps(&mut live_run, 0.0), BTreeMap::new());
}

#[test]
fn a_separate_finish_line_ends_the_live_lap_until_the_next_start_crossing() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[PublicTrack {
        finish_line: Some(start_line(LINE_LON + 2.0 * STEP)),
        ..track(7, Some(start_line(LINE_LON)))
    }]);
    // east over the start line at 1 s and the finish line at 3 s, then back over them at 5 and 7 s
    let mut live_after = |second: i64, steps_east: f64| {
        let point = GeoPoint {
            lat: 42.0,
            lon: LINE_LON + steps_east * STEP,
        };
        let time_ms = second as f64 * 1000.0;
        live_run.push(3, fix_at(point, time_ms));
        live_laps(&mut live_run, time_ms)
    };

    assert_eq!(live_after(0, -1.0), BTreeMap::new());
    assert_eq!(live_after(2, 1.0), live_on_7(1000.0, 2000.0, None));
    assert_eq!(live_after(4, 3.0), BTreeMap::new());
    assert_eq!(live_after(6, 1.0), BTreeMap::new());
    assert_eq!(live_after(8, -1.0), live_on_7(7000.0, 8000.0, None));
}

#[test]
fn the_live_lap_runs_from_the_last_start_crossing_to_the_newest_fix_on_each_track_driven() {
    let mut live_run = run_driving_since_5_s();

    assert_eq!(
        live_laps(&mut live_run, 6000.0),
        live_on_7(5000.0, 6000.0, None)
    );
}

#[test]
fn the_live_laps_energy_so_far_is_net_of_regen_and_none_across_a_gap() {
    let mut live_run = run_driving_since_5_s();
    push_power(&mut live_run, 3, 0, 5000);
    // 7 readings of regen after 5 s, each giving back 1 Wh
    push_current(&mut live_run, 3, 5125, 6000, -AMPS);

    assert_eq!(
        live_laps(&mut live_run, 6000.0),
        live_on_7(5000.0, 6000.0, Some(-7.0))
    );

    let mut live_run = run_driving_since_5_s();
    push_power(&mut live_run, 3, 0, 5000);
    push_power(&mut live_run, 3, 5625, 6000);

    assert_eq!(
        live_laps(&mut live_run, 6000.0),
        live_on_7(5000.0, 6000.0, None)
    );
}

#[test]
fn the_live_laps_energy_so_far_ends_at_the_newest_reading_while_the_readings_catch_up_with_the_fix()
{
    let mut live_run = run_driving_since_5_s();
    push_power(&mut live_run, 3, 0, 5875);

    assert_eq!(
        live_laps(&mut live_run, 6000.0),
        live_on_7(5000.0, 6000.0, Some(7.0))
    );

    // readings that stopped longer before the fix than a gap in them are a gap
    let mut live_run = run_driving_since_5_s();
    push_power(&mut live_run, 3, 0, 5375);

    assert_eq!(
        live_laps(&mut live_run, 6000.0),
        live_on_7(5000.0, 6000.0, None)
    );
}

#[test]
fn moving_the_start_line_times_the_live_lap_again() {
    let mut live_run = run_driving_since_5_s();

    // a quarter of the way from the fix at 6 s back to the one at 4 s, so the car crossed it at 5.5 s
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON + STEP / 2.0)))]);

    assert_eq!(
        live_laps(&mut live_run, 6000.0),
        live_on_7(5500.0, 6000.0, None)
    );
}

#[test]
fn a_live_lap_ages_out_once_it_began_longer_than_a_lap_before_the_last_datapoint() {
    let mut live_run = run_driving_since_5_s();

    // the GPS is off, but the motor controller still reports
    assert_eq!(
        live_laps(&mut live_run, 5000.0 + MAX_LAP_MS),
        live_on_7(5000.0, 6000.0, None)
    );
    assert_eq!(
        live_laps(&mut live_run, 5001.0 + MAX_LAP_MS),
        BTreeMap::new()
    );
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

#[test]
fn a_jump_longer_than_a_dropout_leaves_the_lap_untimed_and_adds_nothing_to_its_distance() {
    let driven = live_after(&[fix(11)]);
    // off the course from 6.5 s, and taken as the car's place once that's 2 s past its last one
    let jumped = live_after(&[off_course(6500.0), off_course(8100.0), fix(9), fix(11)]);

    assert!(jumped.untimed);
    assert_near(jumped.distance_m, driven.distance_m);
}

#[test]
fn a_jump_the_gps_stays_at_adds_nothing_to_the_live_laps_distance() {
    let driven_m = live_after(&[]).distance_m;
    // taken as the car's place at 8.5 s; by 14 s the car could have driven there from its last one, at 6 s
    let jumped = [6500.0, 8500.0, 10_000.0, 12_000.0, 14_000.0].map(off_course);

    assert_near(live_after(&jumped[..2]).distance_m, driven_m);
    assert_near(live_after(&jumped).distance_m, driven_m);
}

/// Track 7's live lap once `live_run` has taken `fixes` after the fixes at 0, 2, 4 and 6 s: laps from 1 to 3 and 3 to
/// 5 s, the line to the fix east of it and back at the same speed, and the lap being driven since 5 s
fn live_after(fixes: &[GpsFix]) -> LiveLap {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6]);
    for &fix in fixes {
        live_run.push(3, fix);
    }
    live_run.run_laps(10_000.0).live.remove(&7).unwrap()
}

/// To the millisecond the best lap's profile is kept to
fn assert_ms(actual: Option<f64>, expected: f64) {
    let actual = actual.unwrap();
    assert!((actual - expected).abs() < 1.0, "{actual} vs {expected}");
}

#[test]
fn the_live_lap_is_timed_against_the_best_lap_at_the_same_distance() {
    // at the fix east of the line at 6 s, as fast as the best lap
    assert_ms(live_after(&[]).delta_best_ms, 0.0);
    // still there a second later, so a second behind
    assert_ms(live_after(&[fix(7)]).delta_best_ms, 1000.0);
    assert!(!live_after(&[fix(7)]).untimed);
}

#[test]
fn there_is_no_delta_best_in_the_first_lap() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    push_seconds(&mut live_run, 3, &[0, 2]);

    assert_eq!(live_run.run_laps(2000.0).live[&7].delta_best_ms, None);
}

#[test]
fn a_lap_that_lost_gps_stays_in_the_laps_but_is_never_the_best_nor_in_the_ranges() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    for second in 0..=6 {
        live_run.push_speed(3, f64::from(second) * 1000.0, 10.0);
    }
    // 3 s without a fix as the car crosses the line at 3.5 s, then a crossing at 5.5 s
    push_seconds(&mut live_run, 3, &[0, 2, 5, 6]);

    let run_laps = live_run.run_laps(6000.0);
    let laps: Vec<_> = run_laps.laps[&7].iter().map(|lap| lap.lap).collect();
    assert_eq!(laps.len(), 2);
    assert!(laps.iter().all(|lap| lap.untimed));
    assert_eq!(run_laps.ranges[&7], LapRanges::default());
    assert!(!run_laps.live[&7].untimed);
    assert_eq!(run_laps.live[&7].delta_best_ms, None);
}

#[test]
fn past_the_best_laps_distance_the_live_lap_is_timed_against_its_whole_time() {
    // 3 s in and past the 2 s best lap's 2 half steps, as Compare compares it whole
    assert_ms(
        live_after(&[east_of_line(3.0 * half_step_m(), 8000.0)]).delta_best_ms,
        1000.0,
    );
}

#[test]
fn the_live_lap_is_untimed_with_no_delta_best_once_the_gps_drops_out_in_it() {
    // 3 s without a fix and just over 10 m on, still short of the best lap's distance
    let live = live_after(&[east_of_line(half_step_m() + 10.05, 9000.0)]);

    assert!(live.untimed);
    assert_eq!(live.delta_best_ms, None);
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
    assert_eq!(live_run.run_laps(0.0).laps[&7], []);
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

    assert_eq!(laps_on(&mut live_run, 7), []);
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
fn a_push_says_whether_the_trace_kept_the_fix() {
    let mut live_run = LiveRun::default();

    assert!(live_run.push(3, fix(2)));
    // no newer than the last
    assert!(!live_run.push(3, fix(0)));
    assert!(!live_run.push(3, fix_at(GeoPoint { lat: 0.0, lon: 0.0 }, 3000.0)));
    assert!(live_run.push(3, fix(4)));
}

#[test]
fn a_laps_detail_is_its_profile_its_braking_points_and_its_fixes_with_the_one_either_side() {
    let mut live_run = LiveRun::default();
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    brake_at_1_5_and_5_5_s(&mut live_run, 3);
    push_seconds(&mut live_run, 3, &[0, 2, 4, 6, 8]);

    let detail = live_run.lap_detail(3, 5000.0, 7000.0).unwrap();

    assert_eq!(detail.path, [fix(4), fix(6), fix(8)]);
    assert_eq!(detail.braking_points, [braking_point(5500.0)]);
    assert_eq!(
        detail.profile,
        live_run.run_laps(8000.0).laps[&7][2].profile
    );
}

#[test]
fn only_a_lap_of_the_live_run_has_detail() {
    let mut live_run = LiveRun::default();
    push_seconds(&mut live_run, 3, &[0, 2, 4]);

    assert_eq!(live_run.lap_detail(2, 1000.0, 3000.0), None);
    assert_eq!(live_run.lap_detail(3, 3000.0, 1000.0), None);
    assert_eq!(live_run.lap_detail(3, f64::NAN, 3000.0), None);
    // longer than any lap
    assert_eq!(live_run.lap_detail(3, 1000.0, 601_001.0), None);
}

#[test]
fn a_faults_place_is_on_the_line_between_the_fixes_either_side_or_where_the_car_was_last_seen() {
    let mut live_run = LiveRun::default();
    // a dropout from 4 to 10 s, while the car crosses to the other side of the line
    push_seconds(&mut live_run, 3, &[0, 2, 4, 10]);
    let at = |fix: GpsFix, gps| {
        Some(Place {
            point: fix.point,
            gps,
        })
    };

    assert_eq!(live_run.place_at(-1.0), None);
    assert_eq!(live_run.place_at(1500.0), at(braking_point(1500.0), true));
    assert_eq!(live_run.place_at(7000.0), at(fix(4), false));
    assert_eq!(live_run.place_at(11_000.0), at(fix(10), false));
}

#[test]
fn a_long_runs_trace_is_its_last_10_minutes() {
    let mut live_run = LiveRun::default();
    push_seconds(&mut live_run, 3, &(0..=20_000).collect::<Vec<_>>());

    let last_10_minutes: Vec<_> = (19_400..=20_000).map(fix).collect();
    assert_eq!(live_run.trace(3), last_10_minutes);
}

fn client_data(name: &str, value: f32, time_ms: i64) -> ClientData {
    ClientData {
        run_id: 3,
        name: name.to_owned(),
        unit: String::new(),
        value: DataValue::Float(value),
        timestamp: chrono::DateTime::from_timestamp_millis(time_ms).unwrap(),
    }
}

/// `fix(second)` as the car sends it, a latitude and a longitude datapoint; its degrees survive the f32 exactly
fn gps_data(second: i64) -> [ClientData; 2] {
    let fix = fix(second);
    [
        client_data(GPS_LATITUDE_TOPIC, fix.point.lat as f32, second * 1000),
        client_data(GPS_LONGITUDE_TOPIC, fix.point.lon as f32, second * 1000),
    ]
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
    let other_data = std::iter::repeat_n(("BMS/Pack/Voltage", 400.0), 5_000);
    let data = other_data
        .chain([(GPS_LATITUDE_TOPIC, 42.5), (GPS_LONGITUDE_TOPIC, -71.25)])
        .map(|(name, value)| client_data(name, value, 1_000));
    live_run_after(argos_pool, data)
        .await
        .0
        .lock()
        .await
        .trace(3)
}

#[tokio::test]
async fn the_track_handler_takes_every_reading_a_lap_is_measured_by() {
    let power = (0..=4000).step_by(READING_MS).flat_map(|time_ms| {
        [(INPUT_VOLTAGE_TOPIC, VOLTS), (DC_CURRENT_TOPIC, AMPS)]
            .map(|(topic, value)| client_data(topic, value as f32, time_ms))
    });
    let others = [
        (PACK_TEMP_TOPIC, 36.5, 1500),
        (SOC_TOPIC, 0.625, 1500),
        (SPEED_TOPIC, 10.0, 900),
        (BRAKE_PRESSURE_TOPIC, 125.0, 1450),
        (BRAKE_PRESSURE_TOPIC, 500.0, 1550),
    ]
    .map(|(topic, value, time_ms)| client_data(topic, value, time_ms));
    let data = power
        .chain(others)
        .chain([0, 2, 4].into_iter().flat_map(gps_data));

    let live_run = live_run_after(ArgosPoolHandle::default(), data).await;

    let mut live_run = live_run.0.lock().await;
    live_run.set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    let laps = &live_run.run_laps(0.0).laps[&7];
    assert_eq!(laps.len(), 1);
    assert_eq!(laps[0].energy_wh, Some(16.0));
    assert_eq!(laps[0].max_pack_temp_c, Some(36.5));
    assert_eq!(laps[0].soc_end_pct, Some(62.5));
    assert_eq!(laps[0].profile.speed_kmh[0], Some(16));
    assert_eq!(laps[0].braking_points, [braking_point(1500.0)]);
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

/// A track handler that sends to the returned sockets, timing laps on track 7 from the data sent to it
async fn track_handler_on_7() -> (SocketIo, broadcast::Sender<ClientData>) {
    let (_, io) = SocketIo::new_layer();
    io.ns("/", async |_: SocketRef| {});
    let (data_send, data_recv) = broadcast::channel(100);
    let live_run = LiveRunHandle::default();
    tokio::spawn(track_handler(
        CancellationToken::new(),
        data_recv,
        ArgosPoolHandle::default(),
        TracksChanged::default(),
        live_run.clone(),
        io.clone(),
    ));
    // the handler loads no tracks as it starts, without a database, so this sets them after
    tokio::time::sleep(Duration::from_millis(100)).await;
    live_run
        .0
        .lock()
        .await
        .set_tracks(&[track(7, Some(start_line(LINE_LON)))]);
    (io, data_send)
}

/// The next event the track handler sends `rx` about laps, and its data
async fn laps_sent(rx: &mut Receiver<Packet>) -> (String, serde_json::Value) {
    let laps = async {
        loop {
            // an event, `2["laps",{...}]`, after its packet type
            let Some(Packet::Message(message)) = rx.recv().await else {
                continue;
            };
            let event: serde_json::Value =
                serde_json::from_str(message.trim_start_matches(|c: char| c.is_ascii_digit()))
                    .unwrap();
            if let Some(name @ ("laps" | "live_laps")) = event[0].as_str() {
                return (name.to_owned(), event[1].clone());
            }
        }
    };
    tokio::time::timeout(Duration::from_secs(5), laps)
        .await
        .expect("no laps sent")
}

/// How many completed laps on track 7 `sent` holds, if it holds any laps
fn laps_on_7(sent: &serde_json::Value) -> Option<usize> {
    sent["laps"]["7"].as_array().map(Vec::len)
}

#[tokio::test(start_paused = true)]
async fn a_datapoint_stamped_far_ahead_hides_the_live_lap_only_until_the_next() {
    let (io, data_send) = track_handler_on_7().await;
    let other = |time_ms: f64| client_data("BMS/Pack/Voltage", 400.0, time_ms as i64);

    // laps from 1 to 3 s and 3 to 5 s, and one open since 5 s, then a datapoint a lap and more ahead
    let gps = [0, 2, 4, 6].into_iter().flat_map(gps_data);
    for datum in gps.chain([other(6000.0 + MAX_LAP_MS)]) {
        data_send.send(datum).unwrap();
    }
    let (_tx, mut rx) = io.new_dummy_sock("/", ()).await;
    let (_, sent) = laps_sent(&mut rx).await;
    assert_eq!(laps_on_7(&sent), Some(2));
    assert_eq!(sent["live"], json!({}));

    data_send.send(other(6100.0)).unwrap();
    let (_, sent) = laps_sent(&mut rx).await;
    let live = &sent["live"]["7"];
    assert_eq!(
        (&live["startMs"], &live["lastFixMs"]),
        (&json!(5000.0), &json!(6000.0))
    );
}

#[tokio::test(start_paused = true)]
async fn completed_laps_are_sent_again_only_once_one_changes_or_a_client_connects() {
    let (io, data_send) = track_handler_on_7().await;
    // a lap from 1 to 3 s, and one open since
    for second in [0, 2, 4] {
        for datum in gps_data(second) {
            data_send.send(datum).unwrap();
        }
    }
    let (_tx, mut rx) = io.new_dummy_sock("/", ()).await;
    let (event, sent) = laps_sent(&mut rx).await;
    assert_eq!(event, "laps");
    assert_eq!(laps_on_7(&sent), Some(1));

    let (event, sent) = laps_sent(&mut rx).await;
    assert_eq!(event, "live_laps");
    assert_eq!(sent["runId"], 3);
    assert_eq!(sent["live"]["7"]["startMs"], 3000.0);
    assert_eq!(sent.get("laps"), None);

    let (_tx, mut later) = io.new_dummy_sock("/", ()).await;
    let (event, sent) = laps_sent(&mut later).await;
    assert_eq!(event, "laps");
    assert_eq!(laps_on_7(&sent), Some(1));
    assert_eq!(laps_sent(&mut later).await.0, "live_laps");

    for datum in gps_data(6) {
        data_send.send(datum).unwrap();
    }
    let (event, sent) = laps_sent(&mut later).await;
    assert_eq!(event, "laps");
    assert_eq!(laps_on_7(&sent), Some(2));
}

#[tokio::test(start_paused = true)]
async fn completed_laps_a_client_had_no_room_for_are_sent_again() {
    let (io, data_send) = track_handler_on_7().await;
    let (_tx, mut rx) = io.new_dummy_sock("/", ()).await;
    for second in [0, 2, 4] {
        for datum in gps_data(second) {
            data_send.send(datum).unwrap();
        }
    }
    // unread for long enough to fill the socket's queue before the next lap completes
    tokio::time::sleep(Duration::from_secs(200)).await;
    for datum in gps_data(6) {
        data_send.send(datum).unwrap();
    }
    tokio::time::sleep(Duration::from_secs(5)).await;

    let resent = async { while laps_on_7(&laps_sent(&mut rx).await.1) != Some(2) {} };
    tokio::time::timeout(Duration::from_mins(5), resent)
        .await
        .expect("the missed lap was never sent");
}

#[tokio::test(start_paused = true)]
async fn a_client_with_no_room_for_the_completed_laps_doesnt_have_them_sent_to_the_others_again() {
    let (io, data_send) = track_handler_on_7().await;
    let (_stuck_tx, _stuck) = io.new_dummy_sock("/", ()).await;
    let (_tx, mut rx) = io.new_dummy_sock("/", ()).await;
    for second in [0, 2, 4] {
        for datum in gps_data(second) {
            data_send.send(datum).unwrap();
        }
    }
    // long enough to fill the unread socket's queue before the next lap completes
    for _ in 0..200 {
        laps_sent(&mut rx).await;
    }
    for datum in gps_data(6) {
        data_send.send(datum).unwrap();
    }

    let mut times_sent = 0;
    for _ in 0..10 {
        times_sent += usize::from(laps_sent(&mut rx).await.0 == "laps");
    }
    assert_eq!(times_sent, 1);
}
