use axum::{Extension, Json, extract::Path};

use crate::track_handler::{LapDetail, LiveRunHandle};

/// get the path and profile of the live run's lap from `start_ms` to `end_ms`, or null if the run with the given id isn't
/// live
pub async fn get_lap(
    Extension(LiveRunHandle(live_run)): Extension<LiveRunHandle>,
    Path((run_id, start_ms, end_ms)): Path<(i32, f64, f64)>,
) -> Json<Option<LapDetail>> {
    Json::from(live_run.lock().await.lap_detail(run_id, start_ms, end_ms))
}
