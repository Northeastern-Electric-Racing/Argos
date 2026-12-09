#[path = "test_utils.rs"]
mod test_utils;

use scylla_server::{
    ClientData,
    services::{data_service, data_type_service, git_info_service, run_service},
};
use test_utils::cleanup_and_prepare;

const BMS_HASH: &str = "NER/LiteralData/GitInfo/bms/GIT_HASH";
const BMS_DIRTY: &str = "NER/LiteralData/GitInfo/bms/GIT_DIRTY";
const OTHER: &str = "BMS/Pack/Voltage";

fn literal(run_id: i32, name: &str, time_us: i64, value: &str) -> ClientData {
    ClientData {
        run_id,
        name: name.to_owned(),
        unit: String::new(),
        values: Vec::new(),
        value_string: Some(value.to_owned()),
        value_bytes: None,
        timestamp: chrono::DateTime::from_timestamp_micros(time_us).unwrap(),
    }
}

#[tokio::test]
async fn test_latest_git_info_newest_per_topic_only() -> Result<(), diesel::result::Error> {
    let pool = cleanup_and_prepare().await.unwrap();
    let mut db = pool.get().await.unwrap();

    for name in [BMS_HASH, BMS_DIRTY, OTHER] {
        data_type_service::upsert_data_type(&mut db, name.to_owned(), String::new()).await?;
    }
    let run = run_service::create_run(
        &mut db,
        chrono::DateTime::from_timestamp_millis(999).unwrap(),
    )
    .await?;

    data_service::add_many(
        &mut db,
        vec![
            literal(run.runId, BMS_HASH, 1_000, "old"),
            literal(run.runId, BMS_HASH, 2_000, "new"),
            literal(run.runId, BMS_DIRTY, 1_500, "false"),
            literal(run.runId, OTHER, 3_000, "ignored"),
        ],
    )
    .await?;

    let mut rows = git_info_service::get_latest_git_info(&mut db).await?;
    rows.sort_by(|a, b| a.dataTypeName.cmp(&b.dataTypeName));

    let got: Vec<(&str, Option<&str>)> = rows
        .iter()
        .map(|d| (d.dataTypeName.as_str(), d.value_string.as_deref()))
        .collect();
    assert_eq!(
        got,
        vec![(BMS_DIRTY, Some("false")), (BMS_HASH, Some("new"))]
    );

    Ok(())
}
