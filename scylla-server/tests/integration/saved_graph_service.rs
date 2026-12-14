use crate::test_utils::cleanup_and_prepare;
use axum::{Extension, Json, extract::Path};
use scylla_server::{
    controllers::saved_graph_controller::{self, SaveGraphPayload},
    error::ScyllaError,
    services::saved_graph_service,
};
use serde_json::{Value, json};

fn speed_graph() -> Value {
    json!({
        "version": 1,
        "source": "Run #3",
        "series": [{ "topic": "VCU/CarState/speed", "unit": "m/s", "points": [[1_712_345_678_901_i64, 12.5]] }]
    })
}

async fn save(argos_pool: &scylla_server::ArgosPoolHandle, name: &str, graph: Value) -> i32 {
    saved_graph_controller::save_graph(
        Extension(argos_pool.clone()),
        Json(SaveGraphPayload {
            name: name.to_owned(),
            graph,
        }),
    )
    .await
    .unwrap()
    .id
}

#[tokio::test]
async fn test_list_is_newest_first_without_graphs() -> Result<(), ScyllaError> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();

    let older = save(&argos_pool, "Accel before", speed_graph()).await;
    let newer = save(&argos_pool, "Accel after", speed_graph()).await;

    let listed = saved_graph_controller::list_saved_graphs(Extension(argos_pool)).await?;
    let names: Vec<(i32, &str)> = listed.iter().map(|g| (g.id, g.name.as_str())).collect();
    assert_eq!(names, [(newer, "Accel after"), (older, "Accel before")]);
    assert!(
        serde_json::to_value(&listed.0[0])
            .unwrap()
            .get("graph")
            .is_none()
    );
    Ok(())
}

#[tokio::test]
async fn test_a_saved_graph_loads_as_it_was_saved() -> Result<(), ScyllaError> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let id = save(&argos_pool, "Accel", speed_graph()).await;

    let loaded = saved_graph_controller::get_saved_graph(Extension(argos_pool), Path(id)).await?;

    assert_eq!(loaded.summary.name, "Accel");
    assert_eq!(loaded.graph, speed_graph());
    Ok(())
}

#[tokio::test]
async fn test_an_exported_graph_imports_as_a_new_saved_graph() -> Result<(), ScyllaError> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let id = save(&argos_pool, "Accel", speed_graph()).await;
    let exported = serde_json::to_string(
        &saved_graph_controller::get_saved_graph(Extension(argos_pool.clone()), Path(id))
            .await?
            .0,
    )
    .unwrap();

    // the exported file is what the save route takes; its id and savedAt are ignored
    let imported: SaveGraphPayload = serde_json::from_str(&exported).unwrap();
    let imported_id =
        saved_graph_controller::save_graph(Extension(argos_pool.clone()), Json(imported))
            .await?
            .id;

    assert_ne!(imported_id, id);
    let loaded =
        saved_graph_controller::get_saved_graph(Extension(argos_pool), Path(imported_id)).await?;
    assert_eq!(loaded.graph, speed_graph());
    Ok(())
}

#[tokio::test]
async fn test_unknown_saved_graph_is_empty_result() {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();

    let loaded =
        saved_graph_controller::get_saved_graph(Extension(argos_pool.clone()), Path(1)).await;
    let deleted = saved_graph_controller::delete_saved_graph(Extension(argos_pool), Path(1)).await;

    assert!(matches!(loaded, Err(ScyllaError::EmptyResult)));
    assert!(matches!(deleted, Err(ScyllaError::EmptyResult)));
}

#[tokio::test]
async fn test_delete_saved_graph() -> Result<(), diesel::result::Error> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let kept = save(&argos_pool, "Kept", speed_graph()).await;
    let deleted = save(&argos_pool, "Deleted", speed_graph()).await;
    let mut db = argos_pool.get().await.unwrap();

    assert!(saved_graph_service::delete_saved_graph(&mut db, deleted).await?);

    let remaining: Vec<i32> = saved_graph_service::list_saved_graphs(&mut db)
        .await?
        .into_iter()
        .map(|(id, _, _)| id)
        .collect();
    assert_eq!(remaining, [kept]);
    Ok(())
}

/// A whole Run's graph, over 1 MB as JSON
fn big_graph() -> Value {
    let points: Vec<Value> = (0..60_000_i64)
        .map(|i| {
            json!([
                1_712_345_678_901_i64 + i * 10,
                (i as f64 / 50.0).sin() * 100.0
            ])
        })
        .collect();
    json!({
        "version": 1,
        "source": "Run #3",
        "series": [{ "topic": "BMS/Pack/Voltage", "unit": "V", "lines": [points] }]
    })
}

#[tokio::test]
async fn test_a_big_graph_is_listed_as_soon_as_it_is_saved() -> Result<(), ScyllaError> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let big = big_graph();
    assert!(big.to_string().len() > 1_000_000);

    for _ in 0..20 {
        // hold the saving connection, so the list goes over another, as a request right after the save can
        let mut saving = argos_pool.get().await?;
        let (saved, _, _) =
            saved_graph_service::add_saved_graph(&mut saving, "Big".to_owned(), big.clone())
                .await?;

        let listed =
            saved_graph_controller::list_saved_graphs(Extension(argos_pool.clone())).await?;
        assert!(listed.iter().any(|g| g.id == saved));
    }
    Ok(())
}
