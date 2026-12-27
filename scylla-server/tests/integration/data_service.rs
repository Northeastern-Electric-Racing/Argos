use crate::test_utils::cleanup_and_prepare;
use diesel_async::RunQueryDsl;
use scylla_server::{
    ClientData, DataValue,
    error::ScyllaError,
    models::{Data, DataInsert},
    services::{data_service, data_type_service, run_service},
    transformers::data_transformer::{DownsamplingInfo, PublicData},
};

const TEST_KEYWORD: &str = "test";

#[tokio::test]
async fn test_data_service() -> Result<(), ScyllaError> {
    let (pool, _) = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();

    run_service::create_run_with_id(
        &mut db,
        chrono::DateTime::from_timestamp_millis(0).unwrap(),
        0,
    )
    .await?;
    // node_service::upsert_node(&db, TEST_KEYWORD.to_owned()).await?;
    data_type_service::upsert_data_type(&mut db, TEST_KEYWORD.to_owned(), "joe_mama".to_owned())
        .await?;
    data_service::get_data_by_run_id(&mut db, &TEST_KEYWORD.to_owned(), 0).await?;

    Ok(())
}

#[tokio::test]
async fn test_data_add() -> Result<(), diesel::result::Error> {
    let (pool, _) = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();

    // node_service::upsert_node(&db, TEST_KEYWORD.to_owned()).await?;
    data_type_service::upsert_data_type(&mut db, TEST_KEYWORD.to_owned(), "joe mama".to_owned())
        .await?;
    let run_data = run_service::create_run(
        &mut db,
        chrono::DateTime::from_timestamp_millis(999).unwrap(),
    )
    .await?;

    let data: Data = data_service::add_data(
        &mut db,
        ClientData {
            value: DataValue::Float(0f32),
            unit: "A".to_owned(),
            run_id: run_data.runId,
            name: TEST_KEYWORD.to_owned(),
            timestamp: chrono::DateTime::from_timestamp_micros(1000).unwrap(),
        },
    )
    .await?;

    assert_eq!(
        PublicData::from(data),
        PublicData {
            time_ms: 1,
            values: vec![DataValue::Float(0f32)],
            downsampling_info: DownsamplingInfo::default(),
        }
    );

    Ok(())
}

#[tokio::test]
async fn test_data_fetch_empty() -> Result<(), ScyllaError> {
    let (pool, _) = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();

    // should be empty, nothing was added to run
    let data = data_service::get_data_by_run_id(&mut db, &TEST_KEYWORD.to_owned(), 0).await?;

    assert!(data.is_empty());

    Ok(())
}

#[tokio::test]
async fn test_data_no_prereqs() -> Result<(), diesel::result::Error> {
    let (pool, _) = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();

    // should err out as data type name doesnt exist yet
    data_service::add_data(
        &mut db,
        ClientData {
            value: DataValue::Float(0f32),
            unit: "A".to_owned(),
            run_id: 0,
            name: TEST_KEYWORD.to_owned(),
            timestamp: chrono::DateTime::from_timestamp_millis(1000).unwrap(),
        },
    )
    .await
    .expect_err("Should have errored, datatype doesnt exist!");

    // now add the node, datatype, and run
    // node_service::upsert_node(&db, TEST_KEYWORD.to_owned()).await?;
    data_type_service::upsert_data_type(&mut db, TEST_KEYWORD.to_owned(), "ur mom".to_owned())
        .await?;
    run_service::create_run_with_id(
        &mut db,
        chrono::DateTime::from_timestamp_millis(1000).unwrap(),
        0,
    )
    .await?;

    // now shouldnt fail as it and node does exist
    data_service::add_data(
        &mut db,
        ClientData {
            value: DataValue::Float(0f32),
            unit: "A".to_owned(),
            run_id: 0,
            name: TEST_KEYWORD.to_owned(),
            timestamp: chrono::DateTime::from_timestamp_millis(1000).unwrap(),
        },
    )
    .await?;

    Ok(())
}

/// A datapoint of `name` at `time_us`, on run 0
fn datapoint(name: &str, time_us: i64, value: DataValue) -> ClientData {
    ClientData {
        run_id: 0,
        name: name.to_owned(),
        unit: String::new(),
        value,
        timestamp: chrono::DateTime::from_timestamp_micros(time_us).unwrap(),
    }
}

#[tokio::test]
async fn ints_and_floats_are_stored_in_their_own_columns() -> Result<(), ScyllaError> {
    let (pool, _) = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();
    run_service::create_run_with_id(
        &mut db,
        chrono::DateTime::from_timestamp_millis(0).unwrap(),
        0,
    )
    .await?;
    for name in ["DTI/RPM/ERPM", "BMS/Pack/Voltage"] {
        data_type_service::upsert_data_type(&mut db, name.to_owned(), String::new()).await?;
    }

    data_service::add_many(
        &mut db,
        vec![
            // past f32's exact integers (2^24), so a float round trip would change it
            datapoint("DTI/RPM/ERPM", 1_000, DataValue::Int(16_777_217)),
            datapoint("DTI/RPM/ERPM", 2_000, DataValue::Int(0)),
            datapoint("BMS/Pack/Voltage", 1_000, DataValue::Float(401.5)),
        ],
    )
    .await?;

    let mut erpm = data_service::get_data_by_run_id(&mut db, "DTI/RPM/ERPM", 0).await?;
    erpm.sort_by_key(|d| d.time);
    assert_eq!(
        erpm.iter()
            .map(|d| (d.float_value, d.int_value))
            .collect::<Vec<_>>(),
        [(None, Some(16_777_217)), (None, Some(0))]
    );
    let voltage = data_service::get_data_by_run_id(&mut db, "BMS/Pack/Voltage", 0).await?;
    assert_eq!(
        voltage.iter().map(Data::value).collect::<Vec<_>>(),
        [Some(DataValue::Float(401.5))]
    );

    Ok(())
}

#[tokio::test]
async fn a_row_must_have_exactly_one_value() -> Result<(), ScyllaError> {
    let (pool, _) = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();
    run_service::create_run_with_id(
        &mut db,
        chrono::DateTime::from_timestamp_millis(0).unwrap(),
        0,
    )
    .await?;
    data_type_service::upsert_data_type(&mut db, TEST_KEYWORD.to_owned(), String::new()).await?;

    for (time, float_value, int_value) in [(1, None, None), (2, Some(1.0), Some(1))] {
        diesel::insert_into(scylla_server::schema::data::table)
            .values(DataInsert {
                dataTypeName: TEST_KEYWORD.to_owned(),
                time,
                runId: 0,
                float_value,
                int_value,
            })
            .execute(&mut db)
            .await
            .expect_err("the data_one_value check should reject it");
    }

    Ok(())
}

#[tokio::test]
async fn downsampling_keeps_an_int_data_type_an_int() -> Result<(), ScyllaError> {
    let (pool, _) = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();
    run_service::create_run_with_id(
        &mut db,
        chrono::DateTime::from_timestamp_millis(0).unwrap(),
        0,
    )
    .await?;
    data_type_service::upsert_data_type(&mut db, TEST_KEYWORD.to_owned(), String::new()).await?;
    data_service::add_many(
        &mut db,
        [1, 2, 4, 8]
            .into_iter()
            .zip((0..).step_by(1_000))
            .map(|(value, time_us)| datapoint(TEST_KEYWORD, time_us, DataValue::Int(value)))
            .collect(),
    )
    .await?;

    let downsampled =
        data_service::get_mean_downsampled_data_by_run_id(&mut db, TEST_KEYWORD, 0, 2).await?;

    assert_eq!(
        downsampled.iter().map(Data::value).collect::<Vec<_>>(),
        // the means 1.5 and 6.0, rounded
        [Some(DataValue::Int(2)), Some(DataValue::Int(6))]
    );

    Ok(())
}
