use scylla_server::lap_energy::EnergyMeter;

/// 3600 W, so a second of it is 1 Wh
const VOLTS: f64 = 360.0;
const AMPS: f64 = 10.0;

/// A meter given `VOLTS` and `amps` every 100 ms from `from_ms` to `to_ms` inclusive
fn metered(meter: &mut EnergyMeter, from_ms: i32, to_ms: i32, amps: f64) {
    for time_ms in (from_ms..=to_ms).step_by(100) {
        meter.push_voltage(f64::from(time_ms), VOLTS);
        meter.push_current(f64::from(time_ms), amps);
    }
}

fn assert_wh(actual: Option<f64>, expected: f64) {
    let actual = actual.expect("no energy");
    assert!(
        (actual - expected).abs() < 1e-9,
        "{actual} Wh, expected {expected} Wh"
    );
}

#[test]
fn energy_is_power_integrated_between_two_times() {
    let mut meter = EnergyMeter::default();
    metered(&mut meter, 0, 3000, AMPS);

    assert_wh(meter.energy_wh(0.0, 2000.0), 2.0);
    // between readings too
    assert_wh(meter.energy_wh(1050.0, 1950.0), 0.9);
}

#[test]
fn regen_current_takes_energy_back() {
    let mut meter = EnergyMeter::default();
    metered(&mut meter, 0, 2000, AMPS);
    metered(&mut meter, 2100, 3000, -AMPS);

    assert_wh(meter.energy_wh(2100.0, 3000.0), -0.9);
    // 2 Wh out, nothing net from 2 to 2.1 s as the current swings through zero, then 0.9 Wh back
    assert_wh(meter.energy_wh(0.0, 3000.0), 1.1);
}

#[test]
fn a_gap_in_the_readings_leaves_the_energy_across_it_unknown() {
    let mut meter = EnergyMeter::default();
    metered(&mut meter, 0, 1000, AMPS);
    metered(&mut meter, 2000, 3000, AMPS);

    assert_eq!(meter.energy_wh(0.0, 3000.0), None);
    assert_eq!(meter.energy_wh(900.0, 2100.0), None);
    assert_wh(meter.energy_wh(0.0, 1000.0), 1.0);
    assert_wh(meter.energy_wh(2000.0, 3000.0), 1.0);
}

#[test]
fn the_power_is_the_newest_readings_and_unknown_inside_a_gap_as_the_energy_is() {
    let mut meter = EnergyMeter::default();
    metered(&mut meter, 0, 1000, AMPS);
    metered(&mut meter, 2000, 3000, -AMPS);

    assert_eq!(meter.kw_at(950.0), Some(3.6));
    // within half a second of the reading before the gap, but in the gap
    assert_eq!(meter.kw_at(1200.0), None);
    assert_eq!(meter.kw_at(2000.0), Some(-3.6));
    // past the newest reading, which may still be arriving, until it's a gap old
    assert_eq!(meter.kw_at(3400.0), Some(-3.6));
    assert_eq!(meter.kw_at(3600.0), None);
    assert_eq!(meter.kw_at(-100.0), None);
}

#[test]
fn a_few_missed_readings_are_bridged() {
    let mut meter = EnergyMeter::default();
    metered(&mut meter, 0, 1000, AMPS);
    metered(&mut meter, 1400, 2000, AMPS);

    assert_wh(meter.energy_wh(0.0, 2000.0), 2.0);
}

#[test]
fn energy_is_unknown_outside_the_readings() {
    let mut meter = EnergyMeter::default();
    assert_eq!(meter.energy_wh(0.0, 1000.0), None);

    metered(&mut meter, 1000, 2000, AMPS);

    assert_eq!(meter.energy_wh(900.0, 2000.0), None);
    assert_eq!(meter.energy_wh(1000.0, 2100.0), None);
}

#[test]
fn current_without_a_recent_voltage_is_not_counted() {
    let mut meter = EnergyMeter::default();
    meter.push_current(0.0, AMPS);
    meter.push_voltage(100.0, VOLTS);
    for time_ms in (100..=2000).step_by(100) {
        meter.push_current(f64::from(time_ms), AMPS);
    }

    assert_eq!(meter.energy_wh(0.0, 600.0), None);
    assert_wh(meter.energy_wh(100.0, 600.0), 0.5);
    // the voltage is too old to count from here on
    assert_eq!(meter.energy_wh(100.0, 700.0), None);
}

#[test]
fn a_reading_that_is_not_a_number_or_is_out_of_order_is_dropped() {
    let mut meter = EnergyMeter::default();
    metered(&mut meter, 0, 1000, AMPS);
    meter.push_current(1050.0, f64::NAN);
    meter.push_voltage(1050.0, f64::INFINITY);
    meter.push_current(500.0, 1000.0);
    metered(&mut meter, 1100, 2000, AMPS);

    assert_wh(meter.energy_wh(0.0, 2000.0), 2.0);
}

#[test]
fn readings_stamped_far_ahead_dont_stop_the_metering_after_them() {
    let mut meter = EnergyMeter::default();
    metered(&mut meter, 0, 1000, AMPS);
    metered(&mut meter, 3_600_000, 3_600_100, AMPS);
    metered(&mut meter, 1100, 2000, AMPS);

    assert_wh(meter.energy_wh(0.0, 2000.0), 2.0);
    assert_eq!(meter.kw_at(1500.0), Some(3.6));
    // a fix a moment newer than the newest reading before the ones stamped ahead
    assert_wh(meter.energy_so_far_wh(0.0, 2050.0), 2.0);
    assert_eq!(meter.energy_so_far_wh(0.0, 2600.0), None);
}
