use scylla_server::{ClientData, DataValue, services::data_service};

#[test]
fn test_downsampling_sampling_rate_calculation() {
    // Test core sampling rate calculation logic
    assert_eq!(
        data_service::calculate_auto_sampling_rate(5000),
        1,
        "Small dataset should not be downsampled"
    );
    assert_eq!(
        data_service::calculate_auto_sampling_rate(10000),
        1,
        "At threshold should not be downsampled"
    );
    assert_eq!(
        data_service::calculate_auto_sampling_rate(15000),
        3,
        "15k points should have rate 3"
    );
    assert_eq!(
        data_service::calculate_auto_sampling_rate(50000),
        10,
        "50k points should have rate 10"
    );
}

#[test]
fn a_datapoint_reaches_the_client_as_a_one_value_array() {
    let datapoint = |value| ClientData {
        run_id: 1,
        name: "DTI/RPM/ERPM".to_owned(),
        unit: "rpm".to_owned(),
        value,
        timestamp: chrono::DateTime::from_timestamp_millis(1_000).unwrap(),
    };
    let json = |value| serde_json::to_value(datapoint(value)).unwrap();

    // ints stay exact JSON integers, past where an f32 rounds
    assert_eq!(
        json(DataValue::Int(16_777_217))["values"],
        serde_json::json!([16_777_217])
    );
    assert_eq!(
        json(DataValue::Float(1.5))["values"],
        serde_json::json!([1.5])
    );
    assert_eq!(json(DataValue::Int(3))["runId"], serde_json::json!(1));
}
