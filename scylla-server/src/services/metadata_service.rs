use chrono::{DateTime, Utc};
use diesel::prelude::*;
use diesel_async::RunQueryDsl;

use crate::{
    Database,
    argos_schema::metadata::dsl::{id, kind, metadata, time},
    metadata_kinds::Kind,
    models::{Metadata, NewMetadata},
};

/// Which rows of a kind to get
pub struct MetadataFilter {
    pub from: Option<DateTime<Utc>>,
    pub to: Option<DateTime<Utc>>,
    /// Only rows older than this one, given its time and id
    pub before: Option<(DateTime<Utc>, i64)>,
    pub limit: u32,
}

/// Saves rows, all or none, whatever their kinds
/// * `db` - The database connection to use
/// * `rows` - The rows to save, made by their kinds
///   returns: A result containing the rows' ids in the order given or the `QueryError` propogated by the db
pub async fn add_metadata(
    db: &mut Database<'_>,
    rows: &[NewMetadata],
) -> Result<Vec<i64>, diesel::result::Error> {
    diesel::insert_into(metadata)
        .values(rows)
        .returning(id)
        .get_results(db)
        .await
}

/// Gets the newest rows of one kind
/// * `db` - The database connection to use
/// * `of_kind` - The kind to get
/// * `filter` - Which of its rows to get
///   returns: A result containing the rows, newest first, or the `QueryError` propogated by the db
pub async fn list_metadata(
    db: &mut Database<'_>,
    of_kind: &Kind,
    filter: MetadataFilter,
) -> Result<Vec<Metadata>, diesel::result::Error> {
    let mut query = metadata
        .filter(kind.eq(of_kind.name))
        .select(Metadata::as_select())
        .order((time.desc(), id.desc()))
        .limit(filter.limit.into())
        .into_boxed();
    if let Some(from) = filter.from {
        query = query.filter(time.ge(from));
    }
    if let Some(to) = filter.to {
        query = query.filter(time.le(to));
    }
    if let Some((before_time, before_id)) = filter.before {
        query = query
            .filter(time.le(before_time))
            .filter(time.lt(before_time).or(id.lt(before_id)));
    }
    query.load(db).await
}

/// Gets one row of one kind
/// * `db` - The database connection to use
/// * `of_kind` - The kind the row must be
/// * `row_id` - The id of the row
///   returns: A result containing the row (or None if this kind has no row with that id) or the `QueryError` propogated by the db
pub async fn get_metadata(
    db: &mut Database<'_>,
    of_kind: &Kind,
    row_id: i64,
) -> Result<Option<Metadata>, diesel::result::Error> {
    metadata
        .find(row_id)
        .filter(kind.eq(of_kind.name))
        .select(Metadata::as_select())
        .first(db)
        .await
        .optional()
}

/// Deletes one row of one kind
/// * `db` - The database connection to use
/// * `of_kind` - The kind the row must be
/// * `row_id` - The id of the row to delete
///   returns: A result containing whether a row was deleted or the `QueryError` propogated by the db
pub async fn delete_metadata(
    db: &mut Database<'_>,
    of_kind: &Kind,
    row_id: i64,
) -> Result<bool, diesel::result::Error> {
    diesel::delete(metadata.find(row_id).filter(kind.eq(of_kind.name)))
        .execute(db)
        .await
        .map(|deleted| deleted > 0)
}
