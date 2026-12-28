use axum::{
    Json,
    extract::{Path, Query, State},
};
use serde::Deserialize;

use crate::{
    PoolHandle,
    error::ScyllaError,
    services::data_service,
    transformers::data_transformer::{DownsamplingInfo, PublicData, PublicRunData},
};

#[derive(Deserialize)]
pub struct Timing {
    pub time: i64,
    pub after: i64,
    pub before: i64,
}

/// Get all of the data points of a certain data type name and run ID,
/// automatically downsampled for large datasets
pub async fn get_data_by_run_id(
    State(pool): State<PoolHandle>,
    Path((data_type_name, run_id)): Path<(String, i32)>,
) -> Result<Json<PublicRunData>, ScyllaError> {
    let mut db = pool.get().await?;

    let (total_count, data_by_time) =
        data_service::get_data_by_run_id_with_auto_downsampling(&mut db, data_type_name, run_id)
            .await?;

    let mut points: Vec<PublicData> = data_by_time.into_iter().map(PublicData::from).collect();
    points.sort();

    let original_count = u32::try_from(total_count).unwrap_or(u32::MAX);
    let returned_count = u32::try_from(points.len()).unwrap_or(u32::MAX);
    let is_downsampled = returned_count < original_count;
    let downsampling = DownsamplingInfo {
        is_downsampled,
        sampling_rate: if is_downsampled {
            data_service::calculate_auto_sampling_rate(total_count)
        } else {
            1
        },
        original_count,
        returned_count,
    };

    Ok(Json(PublicRunData {
        downsampling,
        points,
    }))
}

pub async fn get_data_by_timing(
    State(pool): State<PoolHandle>,
    Path(data_type_name): Path<String>,
    Query(timing): Query<Timing>,
) -> Result<Json<Vec<PublicData>>, ScyllaError> {
    let mut db = pool.get().await?;
    let data_by_time = data_service::get_data_by_timing(&mut db, data_type_name, timing).await?;

    // map data to frontend data types according to the From func of the client struct
    let mut transformed_data: Vec<PublicData> =
        data_by_time.into_iter().map(PublicData::from).collect();
    transformed_data.sort();

    Ok(Json::from(transformed_data))
}
