use axum::{Extension, Json, extract::Path, http::StatusCode};
use serde::Deserialize;

use crate::{
    ArgosPoolHandle,
    error::ScyllaError,
    services::saved_graph_service,
    transformers::saved_graph_transformer::{PublicSavedGraph, PublicSavedGraphSummary},
};

/// A graph to save: from the graph page, or an exported file uploaded back, whose other fields are ignored
#[derive(Deserialize, Debug)]
pub struct SaveGraphPayload {
    pub name: String,
    pub graph: serde_json::Value,
}

/// list the saved graphs, newest first
pub async fn list_saved_graphs(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
) -> Result<Json<Vec<PublicSavedGraphSummary>>, ScyllaError> {
    let mut db = argos_pool.get().await?;
    let listed = saved_graph_service::list_saved_graphs(&mut db).await?;

    Ok(Json::from(
        listed
            .into_iter()
            .map(PublicSavedGraphSummary::from)
            .collect::<Vec<_>>(),
    ))
}

/// get a saved graph given its id
pub async fn get_saved_graph(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path(graph_id): Path<i32>,
) -> Result<Json<PublicSavedGraph>, ScyllaError> {
    let mut db = argos_pool.get().await?;
    let saved = saved_graph_service::get_saved_graph(&mut db, graph_id)
        .await?
        .ok_or(ScyllaError::EmptyResult)?;

    Ok(Json::from(PublicSavedGraph::from(saved)))
}

/// save a graph, or import an exported one, under a new id
pub async fn save_graph(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Json(SaveGraphPayload { name, graph }): Json<SaveGraphPayload>,
) -> Result<Json<PublicSavedGraphSummary>, ScyllaError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(ScyllaError::HttpError(
            StatusCode::BAD_REQUEST,
            "A saved graph needs a name".to_owned(),
        ));
    }
    if !graph.is_object() {
        return Err(ScyllaError::HttpError(
            StatusCode::BAD_REQUEST,
            "A saved graph's graph must be a JSON object".to_owned(),
        ));
    }

    let mut db = argos_pool.get().await?;
    let saved = saved_graph_service::add_saved_graph(&mut db, name.to_owned(), graph).await?;

    Ok(Json::from(PublicSavedGraphSummary {
        id: saved.id,
        name: saved.name,
        saved_at_ms: saved.savedAt.timestamp_millis(),
    }))
}

/// delete a saved graph given its id
pub async fn delete_saved_graph(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path(graph_id): Path<i32>,
) -> Result<Json<String>, ScyllaError> {
    let mut db = argos_pool.get().await?;
    if !saved_graph_service::delete_saved_graph(&mut db, graph_id).await? {
        return Err(ScyllaError::EmptyResult);
    }

    Ok(Json::from("Saved graph deleted!".to_owned()))
}
