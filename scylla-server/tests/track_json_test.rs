use std::{collections::BTreeMap, time::Instant};

use chrono::DateTime;
use scylla_server::{
    lap_profile::LapProfile,
    lap_timing::{GeoPoint, GpsFix, Lap, LineKind, TimingLine},
    metadata_structs::{FaultData, Node, PlacedFault},
    track_handler::{LapDetail, LapRanges, LiveLap, MeteredLap, Place, RunLaps},
    transformers::track_transformer::PublicTrack,
};
use serde_json::json;

fn start_line() -> TimingLine {
    TimingLine {
        a: GeoPoint {
            lat: 42.1,
            lon: -84.2,
        },
        b: GeoPoint {
            lat: 42.3,
            lon: -84.4,
        },
    }
}

#[test]
fn the_tracks_and_laps_messages_are_camel_case() {
    let track = PublicTrack {
        id: 1,
        name: "Michigan – Endurance".to_owned(),
        start_line: Some(start_line()),
        finish_line: None,
    };
    let lap = Lap {
        start_ms: 1_712_345_678_901.25,
        end_ms: 1_712_345_751_005.5,
        duration_ms: 72_104.25,
        untimed: false,
    };
    let run_laps = RunLaps {
        run_id: 3,
        laps: BTreeMap::from([(
            7,
            vec![
                MeteredLap {
                    lap,
                    energy_wh: Some(14.5),
                    distance_m: 12.5,
                    max_pack_temp_c: Some(35.5),
                    profile: LapProfile {
                        step_m: 10.0,
                        elapsed_ms: vec![0, 900],
                        energy_wh: vec![Some(0.0), None],
                        pack_temp_c: vec![Some(35.5), None],
                        speed_kmh: vec![Some(58), None],
                        hv_power_kw: vec![Some(-12), None],
                    },
                    braking_points: Vec::new(),
                    soc_end_pct: Some(59.5),
                },
                MeteredLap {
                    lap,
                    energy_wh: None,
                    distance_m: 0.0,
                    max_pack_temp_c: None,
                    profile: LapProfile {
                        step_m: 10.0,
                        elapsed_ms: vec![0],
                        energy_wh: vec![None],
                        pack_temp_c: vec![None],
                        speed_kmh: vec![None],
                        hv_power_kw: vec![None],
                    },
                    braking_points: Vec::new(),
                    soc_end_pct: None,
                },
            ],
        )]),
        ranges: BTreeMap::from([(
            7,
            LapRanges {
                speed_kmh: Some((0, 58)),
                hv_power_kw: None,
            },
        )]),
        live: BTreeMap::from([(
            7,
            LiveLap {
                start_ms: 1_712_345_751_005.5,
                last_fix_ms: 1_712_345_760_000.0,
                energy_wh: Some(-2.5),
                distance_m: 120.25,
                delta_best_ms: Some(-180.5),
                max_pack_temp_c: Some(35.5),
                untimed: false,
                braking_points: Vec::new(),
                profile: LapProfile {
                    step_m: 10.0,
                    elapsed_ms: vec![0],
                    energy_wh: vec![Some(0.0)],
                    pack_temp_c: vec![Some(35.5)],
                    speed_kmh: vec![Some(42)],
                    hv_power_kw: vec![Some(20)],
                },
            },
        )]),
    };

    assert_eq!(
        serde_json::to_value(&track).unwrap(),
        json!({
            "id": 1,
            "name": "Michigan – Endurance",
            "startLine": { "a": { "lat": 42.1, "lon": -84.2 }, "b": { "lat": 42.3, "lon": -84.4 } },
            "finishLine": null
        })
    );
    assert_eq!(
        serde_json::to_value(&run_laps).unwrap(),
        json!({
            "runId": 3,
            "laps": { "7": [
                {
                    "startMs": 1_712_345_678_901.25, "endMs": 1_712_345_751_005.5, "durationMs": 72_104.25, "untimed": false,
                    "energyWh": 14.5, "distanceM": 12.5, "maxPackTempC": 35.5, "socEndPct": 59.5
                },
                {
                    "startMs": 1_712_345_678_901.25, "endMs": 1_712_345_751_005.5, "durationMs": 72_104.25, "untimed": false,
                    "energyWh": null, "distanceM": 0.0, "maxPackTempC": null, "socEndPct": null
                }
            ] },
            "ranges": { "7": { "speedKmh": [0, 58], "hvPowerKw": null } },
            "live": { "7": {
                "startMs": 1_712_345_751_005.5, "lastFixMs": 1_712_345_760_000.0, "energyWh": -2.5,
                "distanceM": 120.25, "deltaBestMs": -180.5, "maxPackTempC": 35.5, "untimed": false, "brakingPoints": [],
                "profile": {
                    "stepM": 10.0, "elapsedMs": [0], "energyWh": [0.0], "packTempC": [35.5], "speedKmh": [42],
                    "hvPowerKw": [20]
                }
            } }
        })
    );
}

#[test]
fn a_laps_detail_is_camel_case() {
    let detail = LapDetail {
        path: vec![GpsFix {
            point: GeoPoint {
                lat: 42.1,
                lon: -84.2,
            },
            time_ms: 1_712_345_678_901.25,
        }],
        profile: LapProfile {
            step_m: 10.0,
            elapsed_ms: vec![0, 900],
            energy_wh: vec![Some(0.0), None],
            pack_temp_c: vec![Some(35.5), None],
            speed_kmh: vec![Some(58), None],
            hv_power_kw: vec![Some(-12), None],
        },
        braking_points: vec![GpsFix {
            point: GeoPoint {
                lat: 42.2,
                lon: -84.3,
            },
            time_ms: 1_712_345_700_000.5,
        }],
    };

    assert_eq!(
        serde_json::to_value(&detail).unwrap(),
        json!({
            "path": [{ "lat": 42.1, "lon": -84.2, "timeMs": 1_712_345_678_901.25 }],
            "profile": {
                "stepM": 10.0, "elapsedMs": [0, 900], "energyWh": [0.0, null], "packTempC": [35.5, null],
                "speedKmh": [58, null], "hvPowerKw": [-12, null]
            },
            "brakingPoints": [{ "lat": 42.2, "lon": -84.3, "timeMs": 1_712_345_700_000.5 }]
        })
    );
}

#[test]
fn a_fault_is_sent_with_its_place() {
    let fault = FaultData {
        node: Node::Bms,
        name: "Critical/Cell_open_wire".to_owned(),
        occured_at: DateTime::from_timestamp_millis(1_712_345_678_901).unwrap(),
        last_seen: DateTime::from_timestamp_millis(1_712_345_679_901).unwrap(),
        expired: false,
        last_received: Instant::now(),
    };
    let place = Some(Place {
        point: GeoPoint {
            lat: 42.1,
            lon: -84.2,
        },
        gps: true,
    });

    assert_eq!(
        serde_json::to_value(PlacedFault {
            fault: &fault,
            place
        })
        .unwrap(),
        json!({
            "node": "Bms", "name": "Critical/Cell_open_wire", "occured_at": 1_712_345_678_901_i64,
            "last_seen": 1_712_345_679_901_i64, "expired": false, "place": { "lat": 42.1, "lon": -84.2, "gps": true }
        })
    );
}

#[test]
fn line_kind_deserializes_from_the_route() {
    assert_eq!(
        serde_json::from_value::<LineKind>(json!("start")).unwrap(),
        LineKind::Start
    );
    assert_eq!(
        serde_json::from_value::<LineKind>(json!("finish")).unwrap(),
        LineKind::Finish
    );
    assert!(serde_json::from_value::<LineKind>(json!("middle")).is_err());
}
