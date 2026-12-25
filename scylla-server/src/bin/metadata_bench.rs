//! Measures one kind of metadata (100 thousand weather readings) in the shared table as the other kinds around it
//! grow, against a dedicated table holding the same readings. Both go from JSON to Postgres and back to JSON through
//! the same pool and Diesel, taking turns, so they meet the same machine load.
//!
//! It empties the `metadata` table, so it only runs on a database whose name ends in `bench`:
//! `cargo run --release --bin metadata_bench -- --database-url postgresql://postgres@127.0.0.1:<port>/bench`

use std::time::{Duration, Instant};

use chrono::{DateTime, TimeDelta, Utc};
use clap::Parser;
use diesel::{prelude::*, sql_query, sql_types::BigInt};
use diesel_async::RunQueryDsl;
use scylla_server::{
    Database, PoolHandle, argos_database,
    metadata_kinds::Kind,
    models::Metadata,
    services::metadata_service::{self, MetadataFilter},
    transformers::metadata_transformer::PublicMetadataPage,
};
use serde::{Deserialize, Serialize};
use serde_json::value::RawValue;
use tokio_util::sync::CancellationToken;

const READINGS: i64 = 100_000;
const PAGE_ROWS: i64 = 100;
const BATCH_ROWS: usize = 1000;
const FILL_CHUNKS: i64 = 100;
const START: DateTime<Utc> = DateTime::from_timestamp(1_760_000_000, 0).unwrap();

#[derive(Parser, Debug)]
struct Args {
    #[arg(long)]
    database_url: String,

    /// How many rows of other kinds to measure among
    #[arg(
        long,
        value_delimiter = ',',
        default_value = "10000,100000,1000000,10000000"
    )]
    others: Vec<i64>,

    /// Timed reads of each sort, in each table
    #[arg(long, default_value = "2000")]
    reads: usize,

    /// Also time reads with nothing cached. Runs `dd` where Postgres runs, as its superuser, to drop these two tables
    /// from its caches.
    #[arg(long)]
    cold: bool,
}

diesel::table! {
    bench_weather (id) {
        id -> Int8,
        time -> Timestamptz,
        air_c -> Float8,
        track_c -> Float8,
        humidity_pct -> Float8,
        wind_mps -> Float8,
        wind_deg -> Float8,
    }
}

const CREATE_DEDICATED: &str = r#"CREATE TABLE "bench_weather" (
    "id" BIGSERIAL PRIMARY KEY,
    "time" TIMESTAMPTZ NOT NULL,
    "air_c" DOUBLE PRECISION NOT NULL,
    "track_c" DOUBLE PRECISION NOT NULL,
    "humidity_pct" DOUBLE PRECISION NOT NULL,
    "wind_mps" DOUBLE PRECISION NOT NULL,
    "wind_deg" DOUBLE PRECISION NOT NULL
)"#;

/// The columns a dedicated table would have, which is also its payload
#[derive(Serialize, Deserialize, Insertable, Queryable, Selectable)]
#[diesel(table_name = bench_weather)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Reading {
    air_c: f64,
    track_c: f64,
    humidity_pct: f64,
    wind_mps: f64,
    wind_deg: f64,
}

#[derive(Queryable, Selectable)]
#[diesel(table_name = bench_weather)]
struct DedicatedRow {
    id: i64,
    time: DateTime<Utc>,
    #[diesel(embed)]
    reading: Reading,
}

#[derive(Insertable)]
#[diesel(table_name = bench_weather)]
struct NewDedicatedRow {
    time: DateTime<Utc>,
    #[diesel(embed)]
    reading: Reading,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct PublicReading {
    id: i64,
    time_ms: i64,
    data: Reading,
}

#[derive(QueryableByName)]
struct Count {
    #[diesel(sql_type = BigInt)]
    count: i64,
}

type BenchResult<T = ()> = Result<T, Box<dyn std::error::Error + Send + Sync>>;

async fn run(db: &mut Database<'_>, sql: &str) -> QueryResult<usize> {
    sql_query(sql).execute(db).await
}

/// The one number a query gives, which it must name `count`
async fn number(db: &mut Database<'_>, sql: &str) -> QueryResult<i64> {
    Ok(sql_query(sql).get_result::<Count>(db).await?.count)
}

/// A spread of `0..n` that is the same every run, so both tables get the same reads
#[allow(clippy::cast_possible_wrap)]
fn scatter(i: usize, n: i64) -> i64 {
    (i as i64 * 2_654_435_761) % n
}

fn time_of(reading: i64) -> DateTime<Utc> {
    START + TimeDelta::seconds(reading)
}

fn weather() -> &'static Kind {
    Kind::find("weather").expect("weather is a kind")
}

/// How long each run took, sorted
struct Timings(Vec<Duration>);

impl Timings {
    fn new(mut timings: Vec<Duration>) -> Self {
        timings.sort_unstable();
        Timings(timings)
    }

    fn percentile_ms(&self, percent: usize) -> f64 {
        let at = (self.0.len() * percent).div_ceil(100).saturating_sub(1);
        self.0[at].as_secs_f64() * 1000.0
    }

    fn row(&self) -> String {
        format!(
            "median {:>8.2}  p95 {:>8.2}  p99 {:>8.2} ms",
            self.percentile_ms(50),
            self.percentile_ms(95),
            self.percentile_ms(99)
        )
    }

    fn rows_per_second(&self, rows_each: usize) -> f64 {
        let total: Duration = self.0.iter().sum();
        (self.0.len() * rows_each) as f64 / total.as_secs_f64()
    }
}

async fn timed<T>(work: impl Future<Output = BenchResult<T>>) -> BenchResult<Duration> {
    let start = Instant::now();
    work.await?;
    Ok(start.elapsed())
}

/// Times both in turn, swapping which goes first, after a few untimed runs of each
async fn in_turn(
    runs: usize,
    mut shared: impl AsyncFnMut(usize) -> BenchResult,
    mut dedicated: impl AsyncFnMut(usize) -> BenchResult,
) -> BenchResult<(Timings, Timings)> {
    for i in 0..(runs / 10).min(100) {
        shared(i).await?;
        dedicated(i).await?;
    }
    let (mut shared_took, mut dedicated_took) = (vec![], vec![]);
    for i in 0..runs {
        if i % 2 == 0 {
            shared_took.push(timed(shared(i)).await?);
            dedicated_took.push(timed(dedicated(i)).await?);
        } else {
            dedicated_took.push(timed(dedicated(i)).await?);
            shared_took.push(timed(shared(i)).await?);
        }
    }
    Ok((Timings::new(shared_took), Timings::new(dedicated_took)))
}

fn report(what: &str, (shared, dedicated): &(Timings, Timings)) {
    println!("  {what:<34} shared     {}", shared.row());
    println!("  {:<34} dedicated  {}", "", dedicated.row());
}

/// Fills both tables afresh, the other kinds' rows arriving between the readings as they would on a test day
async fn fill(db: &mut Database<'_>, others: i64) -> BenchResult {
    run(db, r#"TRUNCATE "metadata" RESTART IDENTITY"#).await?;
    run(db, r#"DROP TABLE IF EXISTS "bench_weather""#).await?;
    run(db, CREATE_DEDICATED).await?;
    run(
        db,
        r#"CREATE INDEX "bench_weather_time_id_idx" ON "bench_weather" ("time", "id")"#,
    )
    .await?;
    run(
        db,
        r#"CREATE TEMP TABLE IF NOT EXISTS "capture" AS SELECT jsonb_build_object('mountedOn', 'Rear left upright',
            'sampleRateHz', 10000, 'samples', jsonb_agg(jsonb_build_array(round((sin(i / 50.0) + random())::numeric, 3),
            round((cos(i / 70.0) + random())::numeric, 3), round((9.8 + random())::numeric, 3)))) AS "payload"
            FROM generate_series(1, 50000) i"#,
    )
    .await?;

    let version = weather().version;
    for chunk in 0..FILL_CHUNKS {
        let reading = |c: i64| c * READINGS / FILL_CHUNKS;
        let other = |c: i64| c * others / FILL_CHUNKS;
        let (first, last) = (reading(chunk), reading(chunk + 1) - 1);
        let (other_first, other_last) = (other(chunk), other(chunk + 1) - 1);
        run(
            db,
            &format!(
                r#"INSERT INTO "bench_weather" ("time", "air_c", "track_c", "humidity_pct", "wind_mps", "wind_deg")
                SELECT to_timestamp({start} + i), round((random() * 30)::numeric, 1), round((random() * 50)::numeric, 1),
                    round((random() * 100)::numeric, 1), round((random() * 10)::numeric, 1), i % 360
                FROM generate_series({first}, {last}) i ORDER BY i"#,
                start = START.timestamp(),
            ),
        )
        .await?;
        run(
            db,
            &format!(
                r#"INSERT INTO "metadata" ("time", "version", "kind", "payload")
                SELECT * FROM (
                    SELECT "time", {version}, 'weather', jsonb_build_object('airC', "air_c", 'trackC', "track_c",
                        'humidityPct', "humidity_pct", 'windMps', "wind_mps", 'windDeg', "wind_deg")
                    FROM "bench_weather" WHERE "time" >= to_timestamp({start} + {first})
                    UNION ALL
                    SELECT to_timestamp({start} + i * {READINGS}::float8 / {others}), 1,
                        CASE WHEN i % 50000 = 7 THEN 'vibration-capture' WHEN i % 2 = 0 THEN 'setup-change' ELSE 'pit-note' END,
                        CASE WHEN i % 50000 = 7 THEN (SELECT "payload" FROM "capture")
                            WHEN i % 2 = 0 THEN jsonb_build_object('part', 'damper', 'corner', 'rearLeft',
                                'reboundClicks', i % 20, 'compressionClicks', i % 15)
                            ELSE jsonb_build_object('text', repeat(md5(i::text), CASE WHEN i % 10 = 1 THEN 40 ELSE 3 END),
                                'author', 'Pit crew', 'tags', jsonb_build_array('bench')) END
                    FROM generate_series({other_first}, {other_last}) i
                ) rows ORDER BY 1"#,
                start = START.timestamp(),
            ),
        )
        .await?;
    }
    run(db, r#"VACUUM ANALYZE "metadata""#).await?;
    run(db, r#"VACUUM ANALYZE "bench_weather""#).await?;
    run(db, "CHECKPOINT").await?;
    Ok(())
}

async fn read_shared(db: &mut Database<'_>, filter: MetadataFilter) -> BenchResult<usize> {
    let rows = metadata_service::list_metadata(db, weather(), filter).await?;
    let page = PublicMetadataPage::new(weather(), &rows, None);
    assert!(page.unreadable.is_empty());
    std::hint::black_box(serde_json::to_vec(&page)?);
    Ok(page.records.len())
}

async fn read_dedicated(db: &mut Database<'_>, filter: MetadataFilter) -> BenchResult<usize> {
    let mut query = bench_weather::table
        .select(DedicatedRow::as_select())
        .order((bench_weather::time.desc(), bench_weather::id.desc()))
        .limit(filter.limit.into())
        .into_boxed();
    if let Some(from) = filter.from {
        query = query.filter(bench_weather::time.ge(from));
    }
    if let Some(to) = filter.to {
        query = query.filter(bench_weather::time.le(to));
    }
    let rows: Vec<DedicatedRow> = query.load(db).await?;
    let page: Vec<PublicReading> = rows.into_iter().map(public_reading).collect();
    std::hint::black_box(serde_json::to_vec(&page)?);
    Ok(page.len())
}

fn public_reading(row: DedicatedRow) -> PublicReading {
    PublicReading {
        id: row.id,
        time_ms: row.time.timestamp_millis(),
        data: row.reading,
    }
}

fn newest() -> MetadataFilter {
    MetadataFilter {
        from: None,
        to: None,
        before: None,
        limit: PAGE_ROWS as u32,
    }
}

/// The 100 readings of a stretch of time somewhere in the first 100 thousand
fn stretch(i: usize) -> MetadataFilter {
    let first = scatter(i, READINGS - PAGE_ROWS);
    MetadataFilter {
        from: Some(time_of(first)),
        to: Some(time_of(first + PAGE_ROWS - 1)),
        ..newest()
    }
}

async fn time_stretches(pool: &PoolHandle, runs: usize) -> BenchResult<(Timings, Timings)> {
    let (mut shared, mut dedicated) = (pool.get().await?, pool.get().await?);
    in_turn(
        runs,
        async |i| {
            assert_eq!(
                read_shared(&mut shared, stretch(i)).await?,
                PAGE_ROWS as usize
            );
            Ok(())
        },
        async |i| {
            assert_eq!(
                read_dedicated(&mut dedicated, stretch(i)).await?,
                PAGE_ROWS as usize
            );
            Ok(())
        },
    )
    .await
}

async fn time_reads(pool: &PoolHandle, runs: usize) -> BenchResult {
    let (mut shared, mut dedicated) = (pool.get().await?, pool.get().await?);
    let took = in_turn(
        runs,
        async |_| read_shared(&mut shared, newest()).await.map(|_| ()),
        async |_| read_dedicated(&mut dedicated, newest()).await.map(|_| ()),
    )
    .await?;
    report("read the newest 100", &took);

    report("read 100 from anywhere", &time_stretches(pool, runs).await?);

    let ids: Vec<i64> = {
        use scylla_server::argos_schema::metadata::dsl::{id, kind, metadata, time};
        metadata
            .filter(kind.eq(weather().name))
            .order(time.asc())
            .select(id)
            .load(&mut shared)
            .await?
    };
    let took = in_turn(
        runs,
        async |i| {
            let id = ids[scatter(i, READINGS) as usize];
            let row = metadata_service::get_metadata(&mut shared, weather(), id)
                .await?
                .ok_or("no such row")?;
            std::hint::black_box(serde_json::to_vec(&weather().read(&row)?)?);
            Ok(())
        },
        async |i| {
            let row: DedicatedRow = bench_weather::table
                .find(scatter(i, READINGS) + 1)
                .select(DedicatedRow::as_select())
                .first(&mut dedicated)
                .await?;
            std::hint::black_box(serde_json::to_vec(&public_reading(row))?);
            Ok(())
        },
    )
    .await?;
    report("read one by id", &took);
    Ok(())
}

/// Reads again while another connection saves other kinds as fast as it can
async fn time_reads_while_others_are_saved(pool: &PoolHandle, runs: usize) -> BenchResult {
    let stop = CancellationToken::new();
    let writer = tokio::spawn({
        let (pool, stop) = (pool.clone(), stop.clone());
        async move {
            let mut db = pool.get().await?;
            let kind = Kind::find("pit-note").ok_or("pit-note is a kind")?;
            let mut saved = 0;
            while !stop.is_cancelled() {
                let rows = (0..BATCH_ROWS)
                    .map(|_| Ok(kind.new_row(Utc::now(), kind.example()?)?))
                    .collect::<BenchResult<Vec<_>>>()?;
                saved += metadata_service::add_metadata(&mut db, &rows).await?.len();
            }
            BenchResult::Ok(saved)
        }
    });
    let start = Instant::now();
    let took = time_stretches(pool, runs).await?;
    stop.cancel();
    let per_second = writer.await?? as f64 / start.elapsed().as_secs_f64();
    report("same, others saving", &took);
    println!("  {:<34} {per_second:.0} other rows/s meanwhile", "");
    Ok(())
}

fn reading_json(i: usize) -> BenchResult<Box<RawValue>> {
    Ok(serde_json::value::to_raw_value(&Reading {
        air_c: 18.5,
        track_c: 27.1,
        humidity_pct: 61.0,
        wind_mps: 3.5,
        wind_deg: (i % 360) as f64,
    })?)
}

/// Saves readings dated after the measured ones, so the reads after it are unchanged
async fn time_writes(pool: &PoolHandle, runs: usize, rows_each: usize) -> BenchResult {
    let (mut shared, mut dedicated) = (pool.get().await?, pool.get().await?);
    let after = time_of(READINGS * 2);
    let took = in_turn(
        runs,
        async |_| {
            let rows = (0..rows_each)
                .map(|i| Ok(weather().new_row(after, reading_json(i)?)?))
                .collect::<BenchResult<Vec<_>>>()?;
            metadata_service::add_metadata(&mut shared, &rows).await?;
            Ok(())
        },
        async |_| {
            let rows = (0..rows_each)
                .map(|i| {
                    Ok(NewDedicatedRow {
                        time: after,
                        reading: serde_json::from_str(reading_json(i)?.get())?,
                    })
                })
                .collect::<BenchResult<Vec<_>>>()?;
            diesel::insert_into(bench_weather::table)
                .values(rows)
                .returning(bench_weather::id)
                .get_results::<i64>(&mut dedicated)
                .await?;
            Ok(())
        },
    )
    .await?;
    report(&format!("save {rows_each} at a time"), &took);
    println!(
        "  {:<34} shared {:.0} rows/s, dedicated {:.0} rows/s",
        "",
        took.0.rows_per_second(rows_each),
        took.1.rows_per_second(rows_each)
    );
    Ok(())
}

/// Drops both tables from Postgres's cache and the cache of the system it runs on
async fn forget(db: &mut Database<'_>) -> BenchResult {
    run(
        db,
        "SELECT count(pg_buffercache_evict(bufferid)) FROM pg_buffercache",
    )
    .await?;
    run(
        db,
        r"DO $$ DECLARE files TEXT; BEGIN
            SELECT string_agg(pg_relation_filepath(oid) || '*', ' ') INTO files FROM pg_class
                WHERE relname LIKE 'metadata%' OR relname LIKE 'bench_weather%';
            EXECUTE format('COPY (SELECT 1) TO PROGRAM %L',
                'cat > /dev/null; for f in ' || files || '; do dd if=$f iflag=nocache count=0 status=none; done');
        END $$",
    )
    .await?;
    Ok(())
}

async fn time_cold_reads(pool: &PoolHandle) -> BenchResult {
    let (mut shared, mut dedicated) = (pool.get().await?, pool.get().await?);
    run(&mut shared, "CREATE EXTENSION IF NOT EXISTS pg_buffercache").await?;
    run(&mut shared, "CHECKPOINT").await?;
    let (mut shared_took, mut dedicated_took) = (vec![], vec![]);
    for i in 0..40 {
        forget(&mut shared).await?;
        shared_took.push(timed(read_shared(&mut shared, stretch(i))).await?);
        dedicated_took.push(timed(read_dedicated(&mut dedicated, stretch(i))).await?);
    }
    report(
        "read 100 from anywhere, uncached",
        &(Timings::new(shared_took), Timings::new(dedicated_took)),
    );
    Ok(())
}

/// Finds the readings with one wind direction, which nothing but the kind's own rows narrows down
async fn time_finding_by_field(pool: &PoolHandle, runs: usize) -> BenchResult {
    let (mut shared, mut dedicated) = (pool.get().await?, pool.get().await?);
    let shared_sql = |i: usize| {
        format!(
            r#"SELECT count(*) FROM "metadata" WHERE "kind" = 'weather' AND ("payload"->>'windDeg')::float8 = {}"#,
            i % 360
        )
    };
    let dedicated_sql = |i: usize| {
        format!(
            r#"SELECT count(*) FROM "bench_weather" WHERE "wind_deg" = {}"#,
            i % 360
        )
    };
    for indexed in [false, true] {
        if indexed {
            run(
                &mut shared,
                r#"CREATE INDEX "metadata_bench_field_idx" ON "metadata" ((("payload"->>'windDeg')::float8)) WHERE "kind" = 'weather'"#,
            )
            .await?;
            run(
                &mut shared,
                r#"CREATE INDEX "bench_weather_field_idx" ON "bench_weather" ("wind_deg")"#,
            )
            .await?;
            run(&mut shared, r#"VACUUM ANALYZE "metadata""#).await?;
            run(&mut shared, r#"VACUUM ANALYZE "bench_weather""#).await?;
        }
        let took = in_turn(
            runs,
            async |i| {
                number(&mut shared, &shared_sql(i)).await?;
                Ok(())
            },
            async |i| {
                number(&mut dedicated, &dedicated_sql(i)).await?;
                Ok(())
            },
        )
        .await?;
        let what = if indexed {
            "find by a field, with an index"
        } else {
            "find by a field"
        };
        report(what, &took);
    }
    run(&mut shared, r#"DROP INDEX "metadata_bench_field_idx""#).await?;
    Ok(())
}

/// How many 8 KB blocks a read of 100 rows touches, which the machine's load can't change
async fn report_blocks(db: &mut Database<'_>) -> BenchResult {
    run(
        db,
        r"CREATE FUNCTION pg_temp.blocks(query TEXT) RETURNS BIGINT LANGUAGE plpgsql AS $$
            DECLARE plan JSON;
            BEGIN
                EXECUTE 'EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) ' || query INTO plan;
                RETURN (plan->0->'Plan'->>'Shared Hit Blocks')::bigint + (plan->0->'Plan'->>'Shared Read Blocks')::bigint;
            END $$",
    )
    .await?;
    let middle = time_of(READINGS / 2).to_rfc3339();
    let blocks_of = |table: &str, only: &str| {
        format!(
            r#"SELECT pg_temp.blocks($$SELECT * FROM "{table}" WHERE {only} "time" <= '{middle}'
                ORDER BY "time" DESC, "id" DESC LIMIT {PAGE_ROWS}$$) AS count"#
        )
    };
    let shared = number(db, &blocks_of("metadata", r#""kind" = 'weather' AND"#)).await?;
    let dedicated = number(db, &blocks_of("bench_weather", "")).await?;
    run(db, "DROP FUNCTION pg_temp.blocks").await?;
    println!("  8 KB blocks touched to read 100: shared {shared}, dedicated {dedicated}");
    Ok(())
}

async fn report_sizes(db: &mut Database<'_>) -> BenchResult {
    let mb = |bytes: i64| bytes as f64 / 1_000_000.0;
    for table in ["metadata", "bench_weather"] {
        let rows = number(db, &format!(r#"SELECT count(*) FROM "{table}""#)).await?;
        let data = number(
            db,
            &format!("SELECT pg_table_size('{table}'::regclass) AS count"),
        )
        .await?;
        let indexes = number(
            db,
            &format!("SELECT pg_indexes_size('{table}'::regclass) AS count"),
        )
        .await?;
        println!(
            "  {table:<14} {rows:>9} rows  table {:>8.1} MB  indexes {:>7.1} MB",
            mb(data),
            mb(indexes)
        );
    }
    let shared_row = number(
        db,
        r#"SELECT avg(pg_column_size(m.*))::bigint AS count FROM "metadata" m WHERE "kind" = 'weather'"#,
    )
    .await?;
    let dedicated_row = number(
        db,
        r#"SELECT avg(pg_column_size(w.*))::bigint AS count FROM "bench_weather" w"#,
    )
    .await?;
    println!("  one weather row: shared {shared_row} bytes, dedicated {dedicated_row} bytes");
    Ok(())
}

/// A capture of about 1 MB, which only the shared table has: a dedicated one would hold the same JSON
async fn time_big_payloads(db: &mut Database<'_>) -> BenchResult {
    let kind = Kind::find("vibration-capture").ok_or("vibration-capture is a kind")?;
    let rounded = |value: f64| (value * 1000.0).round() / 1000.0;
    let samples: Vec<[f64; 3]> = (0..50_000_u32)
        .map(f64::from)
        .map(|i| [rounded((i / 50.0).sin()), rounded((i / 70.0).cos()), 9.81])
        .collect();
    let json = serde_json::value::to_raw_value(&serde_json::json!({
        "mountedOn": "Rear left upright", "sampleRateHz": 10_000, "samples": samples
    }))?;
    let (mut saves, mut reads) = (vec![], vec![]);
    for _ in 0..30 {
        let start = Instant::now();
        let row = kind.new_row(time_of(READINGS * 2), json.clone())?;
        let id = metadata_service::add_metadata(db, &[row]).await?[0];
        saves.push(start.elapsed());

        let start = Instant::now();
        let row: Metadata = metadata_service::get_metadata(db, kind, id)
            .await?
            .ok_or("no such row")?;
        std::hint::black_box(kind.read(&row)?);
        reads.push(start.elapsed());
    }
    let mb = json.get().len() as f64 / 1_000_000.0;
    println!(
        "  save one {mb:.1} MB capture            shared     {}",
        Timings::new(saves).row()
    );
    println!(
        "  read one {mb:.1} MB capture            shared     {}",
        Timings::new(reads).row()
    );
    Ok(())
}

/// What giving up on a kind costs
async fn time_dropping_kinds(pool: &PoolHandle) -> BenchResult {
    let mut db = pool.get().await?;
    for kind in ["weather", "pit-note"] {
        let start = Instant::now();
        let rows = run(
            &mut db,
            &format!(r#"DELETE FROM "metadata" WHERE "kind" = '{kind}'"#),
        )
        .await?;
        println!(
            "  delete every {kind:<10} from shared: {rows} rows in {:.1} s",
            start.elapsed().as_secs_f64()
        );
    }
    let start = Instant::now();
    run(&mut db, r#"DROP TABLE "bench_weather""#).await?;
    println!(
        "  drop the dedicated weather table: {:.3} s",
        start.elapsed().as_secs_f64()
    );
    let size = "SELECT pg_total_relation_size('metadata') AS count";
    let before = number(&mut db, size).await?;
    let start = Instant::now();
    run(&mut db, r#"VACUUM "metadata""#).await?;
    println!(
        "  shared table and indexes: {:.0} MB after the deletes, {:.0} MB after a {:.1} s vacuum",
        before as f64 / 1_000_000.0,
        number(&mut db, size).await? as f64 / 1_000_000.0,
        start.elapsed().as_secs_f64()
    );
    Ok(())
}

#[tokio::main]
async fn main() -> BenchResult {
    let args = Args::parse();
    let database = args.database_url.rsplit('/').next().unwrap_or_default();
    if !database.ends_with("bench") {
        return Err(
            "This empties the metadata table: use a database whose name ends in bench".into(),
        );
    }
    let pool = argos_database::connect(&args.database_url).await?;

    for (stage, &others) in args.others.iter().enumerate() {
        println!("\n{READINGS} weather readings among {others} rows of other kinds");
        let start = Instant::now();
        fill(&mut pool.get().await?, others).await?;
        println!("  (filled in {:.0} s)", start.elapsed().as_secs_f64());
        report_sizes(&mut pool.get().await?).await?;
        report_blocks(&mut pool.get().await?).await?;
        time_reads(&pool, args.reads).await?;
        if args.cold {
            time_cold_reads(&pool).await?;
        }
        time_finding_by_field(&pool, 40).await?;
        time_writes(&pool, args.reads / 2, 1).await?;
        time_writes(&pool, 50, BATCH_ROWS).await?;
        time_reads_while_others_are_saved(&pool, args.reads / 2).await?;
        if stage == args.others.len() - 1 {
            time_big_payloads(&mut pool.get().await?).await?;
            time_dropping_kinds(&pool).await?;
        }
    }
    Ok(())
}
