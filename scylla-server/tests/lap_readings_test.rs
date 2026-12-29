use scylla_server::lap_readings::Readings;

fn readings(values: &[(f64, f64)]) -> Readings {
    let mut readings = Readings::default();
    for &(time_ms, value) in values {
        readings.push(time_ms, value);
    }
    readings
}

#[test]
fn the_latest_in_a_span_is_the_newest_reading_inside_it() {
    let readings = readings(&[(1000.0, 30.0), (2000.0, 31.0), (3000.0, 32.0)]);

    assert_eq!(readings.latest_in(0.0, 2000.0), Some(31.0));
    assert_eq!(readings.latest_in(2000.0, 2999.0), Some(31.0));
    assert_eq!(readings.latest_in(0.0, 999.0), None);
    assert_eq!(readings.latest_in(2001.0, 2999.0), None);
}

#[test]
fn the_value_at_a_time_is_between_the_readings_either_side_or_soon_after_the_newest_and_null_in_a_gap()
 {
    let readings = readings(&[(1000.0, 30.0), (1250.0, 40.0), (4000.0, 10.0)]);

    assert_eq!(readings.at(1000.0, 1000.0), Some(30.0));
    assert_eq!(readings.at(1100.0, 1000.0), Some(34.0));
    // just into the gap, where the value may already have changed
    assert_eq!(readings.at(1300.0, 1000.0), None);
    // past the newest, for as long as a gap may be
    assert_eq!(readings.at(5000.0, 1000.0), Some(10.0));
    assert_eq!(readings.at(5001.0, 1000.0), None);
    assert_eq!(readings.at(999.0, 1000.0), None);
}

#[test]
fn the_max_in_a_span_is_over_the_readings_inside_it() {
    let readings = readings(&[
        (1000.0, 36.0),
        (2000.0, 31.0),
        (3000.0, 33.0),
        (4000.0, 35.0),
    ]);

    assert_eq!(readings.max_in(2000.0, 3000.0), Some(33.0));
    assert_eq!(readings.max_in(2500.0, 2900.0), None);
    assert_eq!(Readings::default().max_in(0.0, 1e9), None);
}

#[test]
fn a_value_falls_below_a_limit_at_the_first_reading_under_it() {
    let readings = readings(&[(1000.0, 5.0), (2000.0, 0.0), (3000.0, 0.0), (4000.0, 5.0)]);

    assert!(readings.fell_below(0.5, 1500.0, 2000.0));
    assert!(!readings.fell_below(0.5, 0.0, 1999.0));
    // still under it, not falling again
    assert!(!readings.fell_below(0.5, 2500.0, 5000.0));
}

#[test]
fn a_reading_stamped_far_ahead_doesnt_hide_the_ones_after_it() {
    let readings = readings(&[(1000.0, 30.0), (3_600_000.0, 99.0), (2000.0, 31.0)]);

    assert_eq!(readings.latest_in(0.0, 2000.0), Some(31.0));
    assert_eq!(readings.max_in(0.0, 3000.0), Some(31.0));
}

#[test]
fn a_reading_that_is_not_a_number_is_dropped() {
    let readings = readings(&[(1000.0, 30.0), (2000.0, f64::NAN)]);

    assert_eq!(readings.latest_in(0.0, 3000.0), Some(30.0));
}
