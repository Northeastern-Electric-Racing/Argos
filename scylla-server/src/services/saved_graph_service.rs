use crate::{
    Database,
    argos_schema::saved_graph::dsl::{graph, id, name, saved_graph, savedAt},
    models::SavedGraph,
};
use diesel::prelude::*;
use diesel_async::RunQueryDsl;

/// Gets every saved graph's id, name and save time, newest first, without the graphs themselves
/// * `db` - The database connection to use
///   returns: A result containing the summaries or the `QueryError` propogated by the db
pub async fn list_saved_graphs(
    db: &mut Database<'_>,
) -> Result<Vec<(i32, String, chrono::DateTime<chrono::Utc>)>, diesel::result::Error> {
    saved_graph
        .select((id, name, savedAt))
        .order((savedAt.desc(), id.desc()))
        .get_results(db)
        .await
}

/// Gets one saved graph, graph included
/// * `db` - The database connection to use
/// * `graph_id` - The id of the saved graph
///   returns: A result containing the saved graph (or None if no saved graph has that id) or the `QueryError` propogated by the db
pub async fn get_saved_graph(
    db: &mut Database<'_>,
    graph_id: i32,
) -> Result<Option<SavedGraph>, diesel::result::Error> {
    saved_graph.find(graph_id).first(db).await.optional()
}

/// Saves a graph under a new id
/// * `db` - The database connection to use
/// * `graph_name` - The name to list it under
/// * `saved` - The graph, in the client's saved-graph format
///   returns: A result containing the saved graph's id, name and save time or the `QueryError` propogated by the db
pub async fn add_saved_graph(
    db: &mut Database<'_>,
    graph_name: String,
    saved: serde_json::Value,
) -> Result<(i32, String, chrono::DateTime<chrono::Utc>), diesel::result::Error> {
    // get_results, not get_result: Postgres sends a row too big for its send buffer (a big graph) before it commits,
    // and get_result answers on that row, so a list right after over another connection could miss it; get_results
    // waits for the end of the reply, after the commit
    diesel::insert_into(saved_graph)
        .values((name.eq(graph_name), graph.eq(saved)))
        .returning((id, name, savedAt))
        .get_results(db)
        .await?
        .pop()
        .ok_or(diesel::result::Error::NotFound)
}

/// Deletes a saved graph
/// * `db` - The database connection to use
/// * `graph_id` - The id of the saved graph to delete
///   returns: A result containing whether a saved graph was deleted or the `QueryError` propogated by the db
pub async fn delete_saved_graph(
    db: &mut Database<'_>,
    graph_id: i32,
) -> Result<bool, diesel::result::Error> {
    diesel::delete(saved_graph.find(graph_id))
        .execute(db)
        .await
        .map(|deleted| deleted > 0)
}
