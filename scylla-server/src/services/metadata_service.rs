use crate::{
    Database,
    argos_schema::{metadata, metadata_kind},
    models::{MetadataBucket, MetadataKindSummary, MetadataRecord},
};
use chrono::{DateTime, Utc};
use diesel::{
    prelude::*,
    sql_types::{Array, BigInt, Integer, Jsonb, Text, Timestamptz},
};
use diesel_async::{AsyncConnection, RunQueryDsl, SimpleAsyncConnection};

/// Which of a kind's records to read
#[derive(Debug, Default)]
pub struct RecordFilter {
    pub from: Option<DateTime<Utc>>,
    /// Records at this time are left out, so spans can sit end to end
    pub to: Option<DateTime<Utc>>,
    pub source: Option<String>,
    /// JSON each record's data must contain
    pub contains: Option<serde_json::Value>,
    /// The time and source of the last record already read
    pub before: Option<(DateTime<Utc>, String)>,
}

/// Lists the kinds by name, with each one's size on disk and roughly how many records it holds, from Postgres's own
/// statistics since counting them reads them all
/// * `db` - The database connection to use
///   returns: A result containing the kinds or the `QueryError` propogated by the db
pub async fn list_kinds(
    db: &mut Database<'_>,
) -> Result<Vec<MetadataKindSummary>, diesel::result::Error> {
    diesel::sql_query(
        r#"SELECT k."name",
            GREATEST(c.reltuples::bigint, pg_stat_get_live_tuples(c.oid), 0) AS "approxRecords",
            pg_total_relation_size(c.oid) AS "bytes",
            (SELECT min("time") FROM "metadata" WHERE "kindId" = k."id") AS "oldest",
            (SELECT max("time") FROM "metadata" WHERE "kindId" = k."id") AS "newest"
        FROM "metadata_kind" k
        JOIN pg_class c ON c.oid = to_regclass('metadata_' || k."id")
        ORDER BY k."name""#,
    )
    .load(db)
    .await
}

/// Gets a kind's id
/// * `db` - The database connection to use
/// * `name` - The name of the kind
///   returns: A result containing the id (or None if there is no such kind) or the `QueryError` propogated by the db
pub async fn find_kind(
    db: &mut Database<'_>,
    name: &str,
) -> Result<Option<i32>, diesel::result::Error> {
    metadata_kind::table
        .filter(metadata_kind::name.eq(name))
        .select(metadata_kind::id)
        .first(db)
        .await
        .optional()
}

/// Adds a kind and its partition, or does nothing if it is already there
/// * `db` - The database connection to use
/// * `name` - The name of the kind
///   returns: A result containing whether the kind is new or the `QueryError` propogated by the db
pub async fn add_kind(db: &mut Database<'_>, name: &str) -> Result<bool, diesel::result::Error> {
    db.transaction(async |db| {
        let added: Option<i32> = diesel::insert_into(metadata_kind::table)
            .values(metadata_kind::name.eq(name))
            .on_conflict_do_nothing()
            .returning(metadata_kind::id)
            .get_result(db)
            .await
            .optional()?;
        let Some(id) = added else {
            return Ok(false);
        };
        // attached rather than created as a partition, which would wait for, and hold up, every other kind's queries
        db.batch_execute(&format!(
            r#"CREATE TABLE "metadata_{id}" (LIKE "metadata" INCLUDING ALL);
            ALTER TABLE "metadata" ATTACH PARTITION "metadata_{id}" FOR VALUES IN ({id});"#
        ))
        .await?;
        Ok(true)
    })
    .await
}

/// Deletes a kind and all of its records, giving their disk back at once
/// * `db` - The database connection to use
/// * `name` - The name of the kind
///   returns: A result containing whether there was such a kind or the `QueryError` propogated by the db
pub async fn delete_kind(db: &mut Database<'_>, name: &str) -> Result<bool, diesel::result::Error> {
    db.transaction(async |db| {
        let deleted: Option<i32> =
            diesel::delete(metadata_kind::table.filter(metadata_kind::name.eq(name)))
                .returning(metadata_kind::id)
                .get_result(db)
                .await
                .optional()?;
        let Some(id) = deleted else {
            return Ok(false);
        };
        // this waits for every kind's running queries and holds up new ones meanwhile, so it gives up soon
        db.batch_execute(&format!(
            r#"SET LOCAL lock_timeout = '2s'; DROP TABLE "metadata_{id}";"#
        ))
        .await?;
        Ok(true)
    })
    .await
}

/// Stores records of one kind, all or none of them, leaving any already stored with the same time and source as it is
/// * `db` - The database connection to use
/// * `kind_id` - The id of the kind
/// * `records` - The records to store
///   returns: A result containing how many were new or the `QueryError` propogated by the db
pub async fn add_records(
    db: &mut Database<'_>,
    kind_id: i32,
    records: &[MetadataRecord],
) -> Result<usize, diesel::result::Error> {
    // a parameter per column, not per value, so a batch of any size is one statement
    diesel::sql_query(
        r#"INSERT INTO "metadata" ("time", "kindId", "source", "data")
        SELECT r."time", $1, r."source", r."data"
        FROM unnest($2, $3, $4) AS r("time", "source", "data")
        ON CONFLICT DO NOTHING"#,
    )
    .bind::<Integer, _>(kind_id)
    .bind::<Array<Timestamptz>, _>(records.iter().map(|r| r.time).collect::<Vec<_>>())
    .bind::<Array<Text>, _>(records.iter().map(|r| &*r.source).collect::<Vec<_>>())
    .bind::<Array<Jsonb>, _>(records.iter().map(|r| &r.data).collect::<Vec<_>>())
    .execute(db)
    .await
}

/// Gets a kind's records that match `filter`, newest first
/// * `db` - The database connection to use
/// * `kind_id` - The id of the kind
/// * `filter` - Which records to read
/// * `limit` - The most records to read
///   returns: A result containing the records or the `QueryError` propogated by the db
pub async fn get_records(
    db: &mut Database<'_>,
    kind_id: i32,
    filter: RecordFilter,
    limit: usize,
) -> Result<Vec<MetadataRecord>, diesel::result::Error> {
    let mut query = metadata::table
        .filter(metadata::kindId.eq(kind_id))
        .select(MetadataRecord::as_select())
        .order((metadata::time.desc(), metadata::source.desc()))
        .limit(i64::try_from(limit).unwrap_or(i64::MAX))
        .into_boxed();
    if let Some(from) = filter.from {
        query = query.filter(metadata::time.ge(from));
    }
    if let Some(to) = filter.to {
        query = query.filter(metadata::time.lt(to));
    }
    if let Some(source) = filter.source {
        query = query.filter(metadata::source.eq(source));
    }
    if let Some(contains) = filter.contains {
        query = query.filter(metadata::data.contains(contains));
    }
    if let Some((time, source)) = filter.before {
        // the first condition is implied by the second, but only it can bound the index scan
        query = query
            .filter(metadata::time.le(time))
            .filter(metadata::time.lt(time).or(metadata::source.lt(source)));
    }
    query.load(db).await
}

/// Summarizes a numeric field of a kind's records over equal spans of time, skipping spans without any
/// * `db` - The database connection to use
/// * `kind_id` - The id of the kind
/// * `field` - The field of the records' data
/// * `from` - Where the first span starts
/// * `to` - Records from this time on are left out
/// * `width_us` - How long each span is, in microseconds
///   returns: A result containing the spans in order or the `QueryError` propogated by the db
pub async fn get_buckets(
    db: &mut Database<'_>,
    kind_id: i32,
    field: &str,
    from: DateTime<Utc>,
    to: DateTime<Utc>,
    width_us: i64,
) -> Result<Vec<MetadataBucket>, diesel::result::Error> {
    // ordered here, since asking Postgres to is a reason for it to sort every record rather than the buckets
    let mut buckets: Vec<MetadataBucket> = diesel::sql_query(
        r#"SELECT date_bin($5 * interval '1 microsecond', "time", $3) AS "start", count(*) AS "count",
            min("value") AS "min", avg("value") AS "mean", max("value") AS "max"
        FROM (
            SELECT "time", ("data" -> $2)::float8 AS "value" FROM "metadata"
            WHERE "kindId" = $1 AND "time" >= $3 AND "time" < $4 AND jsonb_typeof("data" -> $2) = 'number'
        ) AS numeric_values
        GROUP BY 1"#,
    )
    .bind::<Integer, _>(kind_id)
    .bind::<Text, _>(field)
    .bind::<Timestamptz, _>(from)
    .bind::<Timestamptz, _>(to)
    .bind::<BigInt, _>(width_us)
    .load(db)
    .await?;
    buckets.sort_unstable_by_key(|bucket| bucket.start);
    Ok(buckets)
}
