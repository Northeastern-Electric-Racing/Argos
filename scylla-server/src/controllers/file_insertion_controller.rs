use axum::{
    Extension,
    extract::{Multipart, State},
    http::StatusCode,
};
use axum_macros::debug_handler;
use chrono::DateTime;
use protobuf::CodedInputStream;
use rangemap::RangeInclusiveMap;
use tokio::{fs, sync::mpsc};
use tracing::{debug, info, trace, warn};

use crate::{
    ClientData, DataValue, PoolHandle, error::ScyllaError, proto::playback_data,
    services::run_service,
};

use super::OutputDirectory;

/// Inserts a logger file using http multipart
/// This file is parsed and clientdata values are extracted, the run ID of each variable is inferred, and then data is batch uploaded
/// # Panics
/// Panics if time is corrupted
// super cool: adding this tag tells you what variable is misbehaving in cases of axum Send+Sync Handler fails
#[debug_handler]
pub async fn insert_logger_file(
    State(pool): State<PoolHandle>,
    Extension(batcher): Extension<mpsc::Sender<Vec<ClientData>>>,
    mut multipart: Multipart,
) -> Result<String, ScyllaError> {
    // create a run ID cache
    let mut db = pool.get().await?;
    debug!("Warming up run ID map!");
    let mut run_iter = run_service::get_all_runs(&mut db)
        .await?
        .into_iter()
        .map(|f| (f.runId, f.time.timestamp_micros() as u64))
        .peekable();
    let mut run_rng: RangeInclusiveMap<u64, i32> = RangeInclusiveMap::new();
    // this actual formulates the list, where keys are ranges of times (us) and the values are the run IDs
    while let Some(it) = run_iter.next() {
        if let Some(next) = run_iter.peek() {
            run_rng.insert(it.1..=next.1, it.0);
        } else {
            // if this is the last item in the list
            run_rng.insert(it.1..=u64::MAX, it.0);
        }
    }

    // iterate through all files
    debug!("Converting file data to insertable data!");
    while let Ok(Some(field)) = multipart.next_field().await {
        // round up all of the protobuf segments as a giant list
        let Ok(data) = field.bytes().await else {
            warn!("Could not decode logger file insert, perhaps it was interrupted!");
            continue;
        };
        let mut count_bad_run = 0usize;
        let mut insertable_data: Vec<ClientData> = Vec::new();
        {
            // this cannot be used across an await, hence scoped
            let mut stream = CodedInputStream::from_tokio_bytes(&data);
            loop {
                match stream.read_message::<playback_data::PlaybackData>() {
                    Ok(f) => {
                        trace!("Decoded file msg: {}", f);
                        // every logger file is in the typed format, so a message without a value is a bad file
                        let Some(value) = f.data.map(DataValue::from) else {
                            return Err(ScyllaError::HttpError(
                                StatusCode::UNPROCESSABLE_ENTITY,
                                format!(
                                    "Logger file message on {} at {}us has no value, so the file is not in the typed format",
                                    f.topic, f.time_us
                                ),
                            ));
                        };
                        let f = if let Some(a) = run_rng.get(&f.time_us) {
                            ClientData {
                                run_id: *a,
                                name: f.topic,
                                unit: f.unit,
                                value,
                                timestamp: DateTime::from_timestamp_micros(f.time_us.cast_signed())
                                    .unwrap(),
                            }
                        } else {
                            count_bad_run += 1;
                            continue;
                        };
                        insertable_data.push(f);
                    }
                    Err(e) => {
                        info!("Exiting from read loop {}", e);
                        break;
                    }
                }
            }
        }
        info!(
            "Inserting {} points. {} points could not be assigned IDs.",
            insertable_data.len(),
            count_bad_run
        );
        if let Err(err) = batcher.send(insertable_data).await {
            warn!("Error sending logger file insert data to batcher! {}", err);
        }
    }
    info!("Finished logger file insert request!");
    Ok("Successfully sent all to batcher!".to_string())
}

/// Writes the files in the multipart to a file on the server named with the multipart file name
pub async fn insert_file(
    Extension(output_directory): Extension<OutputDirectory>,
    mut multipart: Multipart,
) -> Result<String, ScyllaError> {
    while let Ok(Some(field)) = multipart.next_field().await {
        let name = field.name().map(std::string::ToString::to_string);

        let Ok(data) = field.bytes().await else {
            warn!("Could not decode file insert");
            continue;
        };

        let Some(name) = name else {
            warn!("Could not get name");
            continue;
        };

        info!("Inserting file: {}", name);

        fs::write(format!("{}/{}", output_directory.0, name), data)
            .await
            .map_err(|e| ScyllaError::FileError(format!("Failed to write file {e}")))?;
    }

    info!("Finished file insert request!");
    Ok("Successfully wrote data to files".to_string())
}
