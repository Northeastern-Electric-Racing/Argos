use crate::test_utils::cleanup_and_prepare;
use axum::{
    Extension, Json,
    body::to_bytes,
    extract::{Path, State},
    response::{IntoResponse, Response},
};
use axum_extra::extract::Query;
use chrono::{DateTime, TimeDelta, Utc};
use scylla_server::{
    ArgosPoolHandle, ClientData,
    controllers::saved_graph_controller::{self, SaveRecordedPayload, ViewQuery},
    error::ScyllaError,
    saved_points::{Points, unpack},
    services::{data_service, data_type_service, run_service, saved_graph_service},
    transformers::saved_graph_transformer::{
        PublicSavedGraph, SavedGraphFile, SavedGraphFileGraph, SavedGraphFileSeries,
    },
};

const START_MS: f64 = 1_766_000_000_000.0;
/// Several blocks' worth
const COUNT: usize = 10_000;

type Line = Vec<(f64, f64)>;

/// A 100 Hz line whose times aren't whole milliseconds and whose values use every bit of an f64
fn awkward_line() -> Line {
    (0..COUNT)
        .map(|i| {
            let i = i as f64;
            (
                START_MS + i * 10.0 + (i % 7.0) / 7.0,
                (i / 50.0).sin() * 1e3,
            )
        })
        .collect()
}

fn file(name: &str, series: Vec<(&str, Vec<Line>)>) -> SavedGraphFile {
    SavedGraphFile {
        name: name.to_owned(),
        graph: SavedGraphFileGraph {
            version: 1,
            source: "Run #3".to_owned(),
            series: series
                .into_iter()
                .map(|(topic, lines)| SavedGraphFileSeries {
                    topic: topic.to_owned(),
                    unit: "V".to_owned(),
                    lines,
                })
                .collect(),
        },
    }
}

async fn import(argos_pool: &ArgosPoolHandle, file: SavedGraphFile) -> PublicSavedGraph {
    saved_graph_controller::import_saved_graph(Extension(argos_pool.clone()), Ok(Json(file)))
        .await
        .unwrap()
        .0
}

async fn body_of(response: Response) -> Vec<u8> {
    to_bytes(response.into_body(), usize::MAX)
        .await
        .unwrap()
        .to_vec()
}

/// Asks for a view and unpacks it: each line's saved count and points to draw
async fn view(
    argos_pool: &ArgosPoolHandle,
    columns: u32,
    window: Vec<String>,
) -> Vec<(usize, Points)> {
    let response = saved_graph_controller::view_saved_lines(
        Extension(argos_pool.clone()),
        Query(ViewQuery { columns, window }),
    )
    .await
    .unwrap()
    .into_response();
    let body = body_of(response).await;
    let mut rest = body.as_slice();
    let mut lines = Vec::new();
    while let Some((saved, after)) = rest.split_first_chunk::<4>() {
        let (length, after) = after.split_first_chunk::<4>().unwrap();
        let (packed, after) = after.split_at(u32::from_le_bytes(*length) as usize);
        let mut points = Points::default();
        unpack(packed, &mut points).unwrap();
        lines.push((u32::from_le_bytes(*saved) as usize, points));
        rest = after;
    }
    lines
}

fn pairs(points: &Points) -> Vec<(u64, u64)> {
    points
        .times
        .iter()
        .zip(&points.values)
        .map(|(t, v)| (t.to_bits(), v.to_bits()))
        .collect()
}

fn bits(line: &[(f64, f64)]) -> Vec<(u64, u64)> {
    line.iter()
        .map(|(t, v)| (t.to_bits(), v.to_bits()))
        .collect()
}

#[tokio::test]
async fn test_list_is_newest_first_with_each_lines_span_and_count() -> Result<(), ScyllaError> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let cells = vec![vec![(1.0, 3.6), (2.0, 3.7)], vec![], vec![(1.5, 3.8)]];
    let older = import(&argos_pool, file("Before", vec![("Cells", cells)])).await;
    let newer = import(
        &argos_pool,
        file("After", vec![("Speed", vec![awkward_line()])]),
    )
    .await;

    let listed = saved_graph_controller::list_saved_graphs(Extension(argos_pool)).await?;

    assert_eq!(listed.0, [newer, older]);
    let lines: Vec<_> = listed[1]
        .lines
        .iter()
        .map(|l| (l.value_index, l.point_count, l.start_ms, l.end_ms))
        .collect();
    assert_eq!(lines, [(0, 2, 1.0, 2.0), (2, 1, 1.5, 1.5)]);
    assert_eq!(listed[0].lines[0].point_count, 10_000);
    Ok(())
}

#[tokio::test]
async fn test_a_close_view_has_every_point_bit_for_bit_wherever_it_is() {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let line = awkward_line();
    let saved = import(
        &argos_pool,
        file("Accel", vec![("Speed", vec![line.clone()])]),
    )
    .await;
    let id = saved.lines[0].id;

    // one second at a time, across every block's edges
    let mut seen = Vec::new();
    for second in 0..COUNT / 100 {
        let from = START_MS + second as f64 * 1_000.0;
        let window = format!("{from}:{}:{id}", from + 1_000.0);
        let (count, points) = view(&argos_pool, 1_000, vec![window]).await.remove(0);
        assert_eq!(count, points.len(), "second {second} left points out");
        let first = line.iter().position(|(t, _)| *t >= from).unwrap();
        let last = line
            .iter()
            .rposition(|(t, _)| *t <= from + 1_000.0)
            .unwrap();
        // the points either side come along, wherever the block they are in
        let expected = &line[first.saturating_sub(1)..(last + 2).min(COUNT)];
        assert_eq!(pairs(&points), bits(expected), "second {second}");
        seen.extend(pairs(&points));
    }
    seen.sort_unstable();
    seen.dedup();
    assert_eq!(seen.len(), COUNT);
}

#[tokio::test]
async fn test_a_wide_view_is_thinned_and_answers_in_the_order_asked() {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let line = awkward_line();
    let short = vec![(START_MS, 1.0), (START_MS + 5.0, 2.0)];
    let first = import(&argos_pool, file("A", vec![("Speed", vec![line.clone()])])).await;
    let second = import(
        &argos_pool,
        file(
            "B",
            vec![("Slow", vec![short.clone()]), ("Speed", vec![line.clone()])],
        ),
    )
    .await;
    let (a, slow, b) = (first.lines[0].id, second.lines[0].id, second.lines[1].id);
    let end = START_MS + COUNT as f64 * 10.0;

    let views = view(
        &argos_pool,
        100,
        vec![
            format!("{START_MS}:{end}:{b},{slow}"),
            format!("{START_MS}:{}:{a}", START_MS + 50.0),
        ],
    )
    .await;

    let counts: Vec<_> = views
        .iter()
        .map(|(saved, points)| (*saved, points.len()))
        .collect();
    assert_eq!(counts[0].0, COUNT);
    assert!((200..=404).contains(&counts[0].1), "{} points", counts[0].1);
    assert_eq!(counts[1], (2, 2));
    assert_eq!(pairs(&views[1].1), bits(&short));
    assert_eq!(pairs(&views[2].1), bits(&line[..6]));
    let all: std::collections::HashSet<_> = bits(&line).into_iter().collect();
    assert!(pairs(&views[0].1).iter().all(|point| all.contains(point)));
}

#[tokio::test]
async fn test_a_line_that_is_gone_answers_with_no_points() {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let kept = import(
        &argos_pool,
        file("Kept", vec![("Speed", vec![awkward_line()])]),
    )
    .await;
    let gone = import(
        &argos_pool,
        file("Gone", vec![("Speed", vec![awkward_line()])]),
    )
    .await;
    let _ =
        saved_graph_controller::delete_saved_graph(Extension(argos_pool.clone()), Path(gone.id))
            .await
            .unwrap();

    let window = format!("0:10:{},{}", gone.lines[0].id, kept.lines[0].id);
    let views = view(&argos_pool, 100, vec![window]).await;

    assert_eq!(views[0], (0, Points::default()));
    // a line that is there always answers with a point, even for a window it has none in
    assert_eq!(views[1].1.len(), 1);
}

#[tokio::test]
async fn test_an_exported_graph_imports_as_the_same_graph() -> Result<(), ScyllaError> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let original = || {
        let gappy = vec![vec![], vec![(1.0, -0.5)]];
        file(
            "Accel \"1\"",
            vec![("Speed", vec![awkward_line()]), ("Gappy", gappy)],
        )
    };
    let saved = import(&argos_pool, original()).await;

    let export = || async {
        let id = saved.id;
        saved_graph_controller::export_saved_graph(Extension(argos_pool.clone()), Path(id))
            .await
            .unwrap()
            .into_response()
    };
    let response = export().await;
    assert_eq!(
        response.headers()["content-disposition"],
        "attachment; filename=\"Accel _1_.json\""
    );
    let exported: SavedGraphFile = serde_json::from_slice(&body_of(response).await).unwrap();
    assert_eq!(exported, original());

    let again = import(&argos_pool, exported).await;
    assert_ne!(again.id, saved.id);
    assert_eq!(again.lines[0].point_count, 10_000);
    Ok(())
}

#[tokio::test]
async fn test_deleting_a_graph_deletes_its_points_and_no_others() -> Result<(), ScyllaError> {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();
    let kept = import(
        &argos_pool,
        file("Kept", vec![("Speed", vec![awkward_line()])]),
    )
    .await;
    let gone = import(
        &argos_pool,
        file("Gone", vec![("Speed", vec![awkward_line()])]),
    )
    .await;
    let mut db = argos_pool.get().await?;

    assert!(saved_graph_service::delete_saved_graph(&mut db, gone.id).await?);
    assert!(!saved_graph_service::delete_saved_graph(&mut db, gone.id).await?);

    let left = saved_graph_service::get_blocks(
        &mut db,
        &[kept.lines[0].id, gone.lines[0].id],
        f64::NEG_INFINITY,
        f64::INFINITY,
    )
    .await?;
    assert_eq!(left.len(), COUNT.div_ceil(4096));
    assert!(left.iter().all(|(line, _)| *line == kept.lines[0].id));
    Ok(())
}

#[tokio::test]
async fn test_an_unknown_graph_is_empty_result() {
    let (_, argos_pool) = cleanup_and_prepare().await.unwrap();

    let exported =
        saved_graph_controller::export_saved_graph(Extension(argos_pool.clone()), Path(1)).await;
    let deleted = saved_graph_controller::delete_saved_graph(Extension(argos_pool), Path(1)).await;

    assert!(matches!(exported.err(), Some(ScyllaError::EmptyResult)));
    assert!(matches!(deleted, Err(ScyllaError::EmptyResult)));
}

/// Records 12,000 datapoints of one Run, over the 10,000 past which the graph page is sent an average, plus one of
/// another Run; returns the Run
async fn record(pool: &scylla_server::PoolHandle, start: DateTime<Utc>) -> i32 {
    let mut db = pool.get().await.unwrap();
    data_type_service::upsert_data_type(&mut db, "Speed".to_owned(), "m/s".to_owned())
        .await
        .unwrap();
    let run = run_service::create_run(&mut db, start).await.unwrap().runId;
    let other = run_service::create_run(&mut db, start).await.unwrap().runId;
    let datapoint = |run_id, i: i64| ClientData {
        run_id,
        name: "Speed".to_owned(),
        unit: "m/s".to_owned(),
        values: vec![recorded_value(i), -1.5],
        timestamp: start + TimeDelta::microseconds(i * 10_000 + 250),
    };
    for block in (0..12_000).collect::<Vec<i64>>().chunks(6_000) {
        let datapoints = block.iter().map(|&i| datapoint(run, i)).collect();
        data_service::add_many(&mut db, datapoints).await.unwrap();
    }
    data_service::add_many(&mut db, vec![datapoint(other, 12_000)])
        .await
        .unwrap();
    run
}

fn recorded_value(i: i64) -> f32 {
    (i as f32 / 100.0).sin() * 40.0
}

/// A recorded value as the client reads it from scylla's JSON
fn read_by_client(value: f32) -> f64 {
    serde_json::from_str(&serde_json::to_string(&value).unwrap()).unwrap()
}

#[tokio::test]
async fn test_a_run_is_saved_at_full_rate_without_going_through_the_browser()
-> Result<(), ScyllaError> {
    let (pool, argos_pool) = cleanup_and_prepare().await.unwrap();
    let start = DateTime::from_timestamp_millis(START_MS as i64).unwrap();
    let run = record(&pool, start).await;

    let saved = saved_graph_controller::save_recorded(
        State(pool),
        Extension(argos_pool.clone()),
        Json(SaveRecordedPayload {
            name: "Accel".to_owned(),
            source: format!("Run #{run}"),
            topics: vec!["Speed".to_owned(), "Never/Sent".to_owned()],
            run_id: Some(run),
            from_ms: None,
            to_ms: None,
        }),
    )
    .await?;

    let lines: Vec<_> = saved
        .lines
        .iter()
        .map(|l| {
            (
                l.topic.as_str(),
                l.unit.as_str(),
                l.value_index,
                l.point_count,
            )
        })
        .collect();
    assert_eq!(
        lines,
        [("Speed", "m/s", 0, 12_000), ("Speed", "m/s", 1, 12_000)]
    );
    let window = format!("{START_MS}:{}:{}", START_MS + 130_000.0, saved.lines[0].id);
    let views = view(&argos_pool, 4_000, vec![window]).await;
    let expected: Line = (0..12_000)
        .map(|i| {
            (
                START_MS + i as f64 * 10.0,
                read_by_client(recorded_value(i)),
            )
        })
        .collect();
    assert_eq!(views[0].0, expected.len());
    for (got, expected) in pairs(&views[0].1).into_iter().zip(bits(&expected)) {
        assert_eq!(got, expected);
    }
    Ok(())
}

#[tokio::test]
async fn test_a_time_range_is_saved_from_its_first_to_its_last_millisecond()
-> Result<(), ScyllaError> {
    let (pool, argos_pool) = cleanup_and_prepare().await.unwrap();
    let start = DateTime::from_timestamp_millis(START_MS as i64).unwrap();
    record(&pool, start).await;
    let from_ms = START_MS as i64 + 1_000;

    let saved = saved_graph_controller::save_recorded(
        State(pool),
        Extension(argos_pool),
        Json(SaveRecordedPayload {
            name: "Accel".to_owned(),
            source: "Historical".to_owned(),
            topics: vec!["Speed".to_owned()],
            run_id: None,
            from_ms: Some(from_ms),
            to_ms: Some(from_ms + 50),
        }),
    )
    .await?;

    assert_eq!(saved.lines[0].point_count, 6);
    let span = (saved.lines[0].start_ms, saved.lines[0].end_ms);
    assert_eq!(span, (from_ms as f64, (from_ms + 50) as f64));
    Ok(())
}
