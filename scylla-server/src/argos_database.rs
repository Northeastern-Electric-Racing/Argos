use std::time::Duration;

use diesel_async::{
    AsyncConnection, AsyncPgConnection, SimpleAsyncConnection,
    async_connection_wrapper::AsyncConnectionWrapper,
    pooled_connection::{AsyncDieselConnectionManager, ManagerConfig},
};
use diesel_migrations::{EmbeddedMigrations, MigrationHarness, embed_migrations};
use tracing::warn;

use crate::{
    ArgosPoolHandle, MetadataPoolHandle, PoolHandle, build_pool, track_handler::TracksChanged,
};

const ARGOS_MIGRATIONS: EmbeddedMigrations = embed_migrations!("argos_migrations");

const RETRY_AFTER: Duration = Duration::from_secs(5);

/// The most metadata requests at the database at once; the rest wait up to [`METADATA_WAIT`] for a turn
const METADATA_CONNECTIONS: u32 = 4;
const METADATA_WAIT: Duration = Duration::from_secs(2);
/// Postgres stops a metadata query after 10 seconds, so one over too many records can't hold a connection for long.
/// None needs a big sort, but Postgres can't tell how few buckets a graph has, and would sort a kind's every record on
/// disk to fill them. Compiling a query (JIT) takes longer than it saves on the short ones
const METADATA_SESSION: &str =
    "SET statement_timeout = '10s'; SET enable_sort = off; SET jit = off";

/// A pool for the argos database at `database_url`, which holds Argos-only data such as tracks, migrated first
pub async fn connect(
    database_url: &str,
) -> Result<PoolHandle, Box<dyn std::error::Error + Send + Sync>> {
    let mut async_wrapper: AsyncConnectionWrapper<AsyncPgConnection> =
        AsyncConnectionWrapper::from(AsyncPgConnection::establish(database_url).await?);
    tokio::task::spawn_blocking(move || {
        async_wrapper
            .run_pending_migrations(ARGOS_MIGRATIONS)
            .map(|_| ())
    })
    .await??;

    Ok(build_pool(database_url).await?)
}

/// A pool for metadata in the argos database at `database_url`, which connects in the background
#[must_use]
pub fn build_metadata_pool(database_url: &str) -> PoolHandle {
    let mut config = ManagerConfig::default();
    config.custom_setup = Box::new(|url| {
        let url = url.to_owned();
        Box::pin(async move {
            let mut connection = AsyncPgConnection::establish(&url).await?;
            connection
                .batch_execute(METADATA_SESSION)
                .await
                .map_err(diesel::ConnectionError::CouldntSetupConfiguration)?;
            Ok(connection)
        })
    });
    PoolHandle::builder()
        .max_size(METADATA_CONNECTIONS)
        .connection_timeout(METADATA_WAIT)
        .build_unchecked(AsyncDieselConnectionManager::new_with_config(
            database_url,
            config,
        ))
}

/// Connects to the argos database, retrying until it answers since it may start after scylla, then wakes the track
/// handler to load the tracks
pub async fn keep_connecting(
    database_url: String,
    ArgosPoolHandle(pool): ArgosPoolHandle,
    MetadataPoolHandle(metadata_pool): MetadataPoolHandle,
    TracksChanged(tracks_changed): TracksChanged,
) {
    loop {
        match connect(&database_url).await {
            Ok(connected) => {
                let _ = pool.set(connected);
                let _ = metadata_pool.set(build_metadata_pool(&database_url));
                tracks_changed.notify_one();
                return;
            }
            Err(e) => {
                warn!("Argos database unavailable, retrying in {RETRY_AFTER:?}: {e}");
                tokio::time::sleep(RETRY_AFTER).await;
            }
        }
    }
}
