use scylla_server::{
    braking::BrakeOnsets,
    lap_timing::{GeoPoint, GpsFix},
};

/// Where the car is at `time_ms`, heading east 1/2^21° (about 4 m) every 100 ms, so points between fixes are exact
fn fix_at(time_ms: f64) -> GpsFix {
    GpsFix {
        point: GeoPoint {
            lat: 42.0,
            lon: -71.0 + time_ms / 2_097_152.0,
        },
        time_ms,
    }
}

/// A fix every 100 ms from `from_ms` to `to_ms` inclusive
fn fixes(from_ms: i32, to_ms: i32) -> Vec<GpsFix> {
    (from_ms..=to_ms)
        .step_by(100)
        .map(|time_ms| fix_at(f64::from(time_ms)))
        .collect()
}

/// The onsets after the front pressure readings of (ms, psi). Going from 125 to 500 psi passes the 312.5 psi onset halfway
fn onsets(readings: &[(f64, f64)]) -> BrakeOnsets {
    let mut onsets = BrakeOnsets::default();
    for &(time_ms, psi) in readings {
        onsets.push(time_ms, psi);
    }
    onsets
}

#[test]
fn braking_starts_where_the_pressure_passed_the_onset_between_the_readings_around_it() {
    let onsets = onsets(&[
        (50.0, 0.0),
        (150.0, 125.0),
        (250.0, 500.0),
        (350.0, 800.0),
        (450.0, 0.0),
    ]);

    assert_eq!(onsets.points(&fixes(0, 1000), 0.0, 1000.0), [fix_at(200.0)]);
}

#[test]
fn pressure_wavering_around_the_onset_is_one_braking_point_until_the_driver_lets_off() {
    // above, below, above the 312.5 psi onset without falling below half of it, then off and on again
    let onsets = onsets(&[
        (100.0, 305.0),
        (200.0, 320.0),
        (250.0, 300.0),
        (350.0, 320.0),
        (450.0, 160.0),
        (550.0, 320.0),
        (700.0, 10.0),
        (800.0, 615.0),
    ]);

    assert_eq!(
        onsets.points(&fixes(0, 1000), 0.0, 1000.0),
        [fix_at(150.0), fix_at(750.0)]
    );
}

#[test]
fn a_laps_braking_points_are_those_from_its_start_up_to_its_end() {
    let onsets = onsets(&[
        (200.0, 125.0),
        (300.0, 500.0),
        (350.0, 0.0),
        (1200.0, 125.0),
        (1300.0, 500.0),
    ]);

    assert_eq!(onsets.points(&fixes(0, 2000), 0.0, 1250.0), [fix_at(250.0)]);
    assert_eq!(
        onsets.points(&fixes(0, 2000), 1250.0, 2000.0),
        [fix_at(1250.0)]
    );
}

#[test]
fn braking_in_a_gps_dropout_has_no_position() {
    let onsets = onsets(&[
        (200.0, 125.0),
        (300.0, 500.0),
        (350.0, 0.0),
        (1950.0, 0.0),
        (2050.0, 400.0),
    ]);
    // 2.5 s and about 100 m without a fix, so the car's path is unknown
    let fixes = [fixes(0, 1000), fixes(3500, 4000)].concat();

    assert_eq!(onsets.points(&fixes, 0.0, 4000.0), [fix_at(250.0)]);
}

#[test]
fn braking_after_the_newest_fix_has_a_position_once_the_fix_after_it_arrives() {
    let onsets = onsets(&[(1000.0, 125.0), (1100.0, 500.0)]);

    assert_eq!(onsets.points(&fixes(0, 1000), 0.0, 2000.0), []);
    assert_eq!(
        onsets.points(&fixes(0, 1100), 0.0, 2000.0),
        [fix_at(1050.0)]
    );
}

#[test]
fn braking_after_a_gap_in_the_readings_is_left_out_as_it_began_somewhere_in_the_gap() {
    // already braking at the first reading, then a second without one before the next rise through the onset
    let onsets = onsets(&[
        (50.0, 400.0),
        (150.0, 0.0),
        (1150.0, 400.0),
        (1300.0, 125.0),
        (1400.0, 500.0),
    ]);

    assert_eq!(
        onsets.points(&fixes(0, 2000), 0.0, 2000.0),
        [fix_at(1350.0)]
    );
}

#[test]
fn readings_stamped_ahead_dont_hide_the_braking_after_them() {
    let onsets = onsets(&[
        (50.0, 0.0),
        (30_150.0, 0.0),
        (30_250.0, 400.0),
        (30_350.0, 0.0),
        (200.0, 125.0),
        (300.0, 500.0),
    ]);

    assert_eq!(onsets.points(&fixes(0, 1000), 0.0, 1000.0), [fix_at(250.0)]);
}

#[test]
fn a_reading_stamped_over_a_minute_after_the_one_before_is_dropped_so_it_cant_brake_in_a_later_lap()
{
    // kept, the bad reading would also count the driver as braking already, hiding the real braking just after it
    let onsets = onsets(&[(50.0, 0.0), (150.0, 0.0), (60_200.0, 400.0), (250.0, 400.0)]);

    assert_eq!(
        onsets.points(&fixes(0, 61_000), 0.0, 61_000.0),
        [fix_at(250.0)]
    );
}

#[test]
fn a_reading_that_isnt_a_number_changes_nothing() {
    let onsets = onsets(&[
        (100.0, 125.0),
        (200.0, 500.0),
        (250.0, f64::NAN),
        (350.0, 400.0),
    ]);

    assert_eq!(onsets.points(&fixes(0, 1000), 0.0, 1000.0), [fix_at(150.0)]);
}
