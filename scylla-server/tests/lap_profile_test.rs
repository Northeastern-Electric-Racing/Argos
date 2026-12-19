use scylla_server::{
    lap_energy::EnergyMeter,
    lap_profile::{LapPath, LapProfile},
    lap_readings::Readings,
    lap_timing::{GeoPoint, GpsFix, METRES_PER_DEGREE},
};

const REFERENCE: GeoPoint = GeoPoint {
    lat: 42.0,
    lon: -84.0,
};

fn fix(east_m: f64, north_m: f64, time_ms: f64) -> GpsFix {
    GpsFix {
        point: GeoPoint {
            lat: REFERENCE.lat + north_m / METRES_PER_DEGREE,
            lon: REFERENCE.lon + east_m / (METRES_PER_DEGREE * REFERENCE.lat.to_radians().cos()),
        },
        time_ms,
    }
}

/// Driving east at 10 m/s from `from_m` at `from_ms` to `to_m`, a fix every 250 ms (2.5 m)
fn drive(from_m: f64, to_m: f64, from_ms: f64) -> Vec<GpsFix> {
    (0..=((to_m - from_m) / 2.5) as i32)
        .map(|step| f64::from(step) * 2.5)
        .map(|along_m| fix(from_m + along_m, 0.0, from_ms + along_m * 100.0))
        .collect()
}

fn assert_near(actual: &[f64], expected: &[f64]) {
    assert_eq!(actual.len(), expected.len(), "{actual:?} vs {expected:?}");
    for (actual, expected) in actual.iter().zip(expected) {
        assert!(
            (actual - expected).abs() < 1e-3,
            "{actual:?} vs {expected:?}"
        );
    }
}

fn assert_near_options(actual: &[Option<f64>], expected: &[Option<f64>]) {
    assert_eq!(actual.len(), expected.len(), "{actual:?} vs {expected:?}");
    for (actual, expected) in actual.iter().zip(expected) {
        match (actual, expected) {
            (Some(actual), Some(expected)) => {
                assert!((actual - expected).abs() < 1e-3, "{actual} vs {expected}");
            }
            _ => assert_eq!(actual, expected),
        }
    }
}

fn profile(path: &LapPath) -> LapProfile {
    path.profile(
        &EnergyMeter::default(),
        &Readings::default(),
        &Readings::default(),
    )
}

#[test]
fn a_laps_distance_runs_along_its_fixes_from_the_start_crossing_to_the_end_crossing() {
    // crossings between fixes, 1 m and 46 m along
    let path = LapPath::new(&drive(-5.0, 60.0, -500.0), 100.0, 4600.0);

    assert_near(&[path.distance_m()], &[45.0]);
}

#[test]
fn a_fast_stretch_between_fixes_a_moment_apart_counts_in_full() {
    // GPS noise puts the car 10.8 m on in a fifth of a second, faster than it goes: only a dropout can hide a jump
    let fixes = [(0.0, 0.0), (4.9, 100.0), (10.8, 200.0)].map(|(m, ms)| fix(m, 0.0, ms));

    assert_near(&[LapPath::new(&fixes, 0.0, 200.0).distance_m()], &[10.8]);
}

#[test]
fn the_profile_has_the_time_since_the_start_every_10_m() {
    let path = LapPath::new(&drive(-5.0, 60.0, -500.0), 100.0, 4600.0);

    assert_eq!(profile(&path).elapsed_ms, [0, 1000, 2000, 3000, 4000]);
}

#[test]
fn gps_jitter_while_the_car_sits_still_adds_no_distance() {
    // three minutes stopped at 20 m, a fix every 100 ms, each up to 1.5 m off it east and north and as far from the one
    // before as such jitter gets, then on
    let mut fixes = drive(0.0, 20.0, 0.0);
    let jitter = [(1.5, 1.5), (-1.5, -1.5), (1.5, -1.5), (-1.5, 1.5)];
    fixes.extend((1..=1800).map(|step| {
        let (east_m, north_m) = jitter[step % 4];
        fix(20.0 + east_m, north_m, 2000.0 + 100.0 * step as f64)
    }));
    fixes.extend(drive(22.5, 40.0, 182_250.0));

    let path = LapPath::new(&fixes, 0.0, 184_000.0);

    assert_near(&[path.distance_m()], &[40.0]);
    assert_eq!(profile(&path).elapsed_ms, [0, 1000, 2000, 183_000, 184_000]);
}

#[test]
fn the_live_laps_distance_runs_to_the_newest_fix_however_close() {
    let fixes = [fix(0.0, 0.0, 0.0), fix(1.5, 0.0, 150.0)];

    assert_near(&[LapPath::new(&fixes, 0.0, 150.0).distance_m()], &[1.5]);
}

#[test]
fn the_profiles_energy_takes_regen_back_and_is_null_from_a_gap_on() {
    // 1 Wh a second while driving, then regen, then no readings from 3.4 to 4 s
    let mut energy = EnergyMeter::default();
    for (from_ms, to_ms, amps) in [(0, 2000, 10.0), (2100, 3400, -10.0), (4000, 6000, 10.0)] {
        for time_ms in (from_ms..=to_ms).step_by(100) {
            energy.push_voltage(f64::from(time_ms), 360.0);
            energy.push_current(f64::from(time_ms), amps);
        }
    }
    let path = LapPath::new(&drive(0.0, 60.0, 0.0), 0.0, 5000.0);

    assert_near_options(
        &path
            .profile(&energy, &Readings::default(), &Readings::default())
            .energy_wh,
        &[Some(0.0), Some(1.0), Some(2.0), Some(1.1), None, None],
    );
}

#[test]
fn the_profiles_pack_temperature_is_the_newest_reading_there_and_null_without_a_recent_one() {
    let mut pack_temp = Readings::default();
    pack_temp.push(0.0, 30.0);
    pack_temp.push(2000.0, 31.0);
    let path = LapPath::new(&drive(0.0, 95.0, 0.0), 0.0, 9500.0);

    assert_eq!(
        path.profile(&EnergyMeter::default(), &pack_temp, &Readings::default())
            .pack_temp_c,
        [
            Some(30.0),
            Some(30.0),
            Some(31.0),
            Some(31.0),
            Some(31.0),
            Some(31.0),
            Some(31.0),
            Some(31.0),
            None,
            None
        ]
    );
    assert_eq!(profile(&path).pack_temp_c, [None; 10]);
}

#[test]
fn a_lap_reached_a_distance_between_its_samples_and_past_the_last_toward_its_end() {
    let path = LapPath::new(&drive(-5.0, 60.0, -500.0), 100.0, 4600.0);
    let profile = profile(&path);

    assert_near(
        &[profile.elapsed_at(15.0, 45.0, 4500.0).unwrap()],
        &[1500.0],
    );
    assert_near(
        &[profile.elapsed_at(42.5, 45.0, 4500.0).unwrap()],
        &[4250.0],
    );
    assert_near(
        &[profile.elapsed_at(45.0, 45.0, 4500.0).unwrap()],
        &[4500.0],
    );
}

#[test]
fn the_profiles_pack_temperature_is_only_ever_one_read_in_the_lap() {
    let mut pack_temp = Readings::default();
    pack_temp.push(-1000.0, 29.0);
    pack_temp.push(2000.0, 31.0);
    let path = LapPath::new(&drive(0.0, 40.0, 0.0), 0.0, 4000.0);

    assert_eq!(
        path.profile(&EnergyMeter::default(), &pack_temp, &Readings::default())
            .pack_temp_c,
        [None, None, Some(31.0), Some(31.0), Some(31.0)]
    );
}

#[test]
fn the_profile_is_rounded_to_the_digits_the_map_needs() {
    // 1 Wh a second from a start 0.3 ms after a fix, and the pack temperature and speed f32s, as the car sends them
    let mut energy = EnergyMeter::default();
    for time_ms in (0..=3000).step_by(100) {
        energy.push_voltage(f64::from(time_ms), 360.0);
        energy.push_current(f64::from(time_ms), 10.0);
    }
    let mut pack_temp = Readings::default();
    pack_temp.push(0.3, f64::from(31.3_f32));
    let mut speed = Readings::default();
    for time_ms in [0.3, 900.0, 1900.0] {
        speed.push(time_ms, f64::from(36.1_f32) * 1.609_344);
    }
    let path = LapPath::new(&drive(0.0, 30.0, 0.0), 0.3, 3000.0);

    assert_eq!(
        path.profile(&energy, &pack_temp, &speed),
        LapProfile {
            step_m: 10.0,
            elapsed_ms: vec![0, 1000, 2000],
            energy_wh: vec![Some(0.0), Some(1.0), Some(2.0)],
            pack_temp_c: vec![Some(31.3); 3],
            speed_kmh: vec![Some(58); 3],
            hv_power_kw: vec![Some(4); 3],
        }
    );
}

#[test]
fn the_profiles_speed_is_between_the_readings_either_side_and_null_in_a_gap() {
    // read every 500 ms until 2 s, from before the lap's start, then not for over a second
    let mut speed = Readings::default();
    for (time_ms, kmh) in [
        (-100.0, 30.0),
        (400.0, 35.0),
        (900.0, 36.0),
        (1400.0, 38.0),
        (1900.0, 40.0),
    ] {
        speed.push(time_ms, kmh);
    }
    speed.push(3600.0, 41.0);
    let path = LapPath::new(&drive(0.0, 40.0, 0.0), 0.0, 4000.0);

    assert_eq!(
        path.profile(&EnergyMeter::default(), &Readings::default(), &speed)
            .speed_kmh,
        // at 0, 1, 2, 3 and 4 s
        [Some(31), Some(36), None, None, Some(41)]
    );
}

#[test]
fn a_stop_between_two_samples_reads_0_at_the_nearer_one_only() {
    // 36 km/h to 23 m, five seconds stood there, then on; the speed read every 250 ms
    let mut fixes = drive(0.0, 23.0, 0.0);
    fixes.extend(drive(23.0, 60.0, 7300.0));
    let mut speed = Readings::default();
    for time_ms in (0..=11_000).step_by(250).map(f64::from) {
        let stopped = (2300.0..=7300.0).contains(&time_ms);
        speed.push(time_ms, if stopped { 0.0 } else { 36.0 });
    }
    let speeds = |to_ms: f64| {
        LapPath::new(&fixes, 0.0, to_ms)
            .profile(&EnergyMeter::default(), &Readings::default(), &speed)
            .speed_kmh
    };

    assert_eq!(speeds(11_000.0), [36, 36, 0, 36, 36, 36].map(Some));
    // the lap being driven, while it stands there
    assert_eq!(speeds(5000.0), [36, 36, 0].map(Some));
}

#[test]
fn the_profiles_hv_power_is_the_motor_controllers_newest_less_regen_and_null_in_a_gap() {
    // 36 kW until 2 s, regen from 2.1 s, then no readings from 3.4 to 4.1 s
    let mut energy = EnergyMeter::default();
    for (from_ms, to_ms, amps) in [(0, 2000, 100.0), (2100, 3400, -100.0), (4100, 6000, 100.0)] {
        for time_ms in (from_ms..=to_ms).step_by(100) {
            energy.push_voltage(f64::from(time_ms), 360.0);
            energy.push_current(f64::from(time_ms), amps);
        }
    }
    let path = LapPath::new(&drive(0.0, 60.0, 0.0), 0.0, 6000.0);

    assert_eq!(
        path.profile(&energy, &Readings::default(), &Readings::default())
            .hv_power_kw,
        [
            Some(36),
            Some(36),
            Some(36),
            Some(-36),
            None,
            Some(36),
            Some(36)
        ]
    );
}
