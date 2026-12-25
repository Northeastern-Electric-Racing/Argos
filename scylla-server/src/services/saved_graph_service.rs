use std::collections::HashMap;

use crate::{
    Database,
    argos_schema::{saved_block, saved_graph, saved_line},
    models::{Data, NewSavedLine, SavedBlock, SavedGraph, SavedLine},
    saved_points::{Points, pack},
    schema::data,
    transformers::data_transformer::PublicData,
};
use diesel::prelude::*;
use diesel_async::{AsyncConnection, RunQueryDsl};

/// How many points a block holds: small enough that a zoomed-in view reads little it doesn't need, large enough that a
/// whole Run is a few hundred rows
const BLOCK_POINTS: usize = 4096;

/// One line of a graph to save: one value of one topic
#[derive(Debug, Clone, PartialEq)]
pub struct LineToSave {
    pub topic: String,
    pub unit: String,
    pub value_index: i32,
    /// In time order; a line with none isn't saved
    pub points: Points,
}

/// Which of the car database's data to save
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Recorded {
    Run(i32),
    /// From one millisecond to another, both included
    Range {
        from_ms: i64,
        to_ms: i64,
    },
}

/// Gets every saved graph with its lines, newest first, without their points
/// * `db` - The argos database connection to use
///   returns: A result containing the graphs and lines or the `QueryError` propogated by the db
pub async fn list_saved_graphs(
    db: &mut Database<'_>,
) -> Result<Vec<(SavedGraph, Vec<SavedLine>)>, diesel::result::Error> {
    let graphs: Vec<SavedGraph> = saved_graph::table
        .order((saved_graph::savedAt.desc(), saved_graph::id.desc()))
        .load(db)
        .await?;
    let lines: Vec<SavedLine> = saved_line::table
        .order(saved_line::id.asc())
        .load(db)
        .await?;
    let lines = lines.grouped_by(&graphs);
    Ok(graphs.into_iter().zip(lines).collect())
}

/// Gets one saved graph with its lines, without their points
/// * `db` - The argos database connection to use
/// * `graph_id` - The id of the saved graph
///   returns: A result containing the graph and lines (or None if no saved graph has that id) or the `QueryError` propogated by the db
pub async fn get_saved_graph(
    db: &mut Database<'_>,
    graph_id: i32,
) -> Result<Option<(SavedGraph, Vec<SavedLine>)>, diesel::result::Error> {
    let Some(graph) = saved_graph::table
        .find(graph_id)
        .first::<SavedGraph>(db)
        .await
        .optional()?
    else {
        return Ok(None);
    };
    let lines = SavedLine::belonging_to(&graph)
        .order(saved_line::id.asc())
        .load(db)
        .await?;
    Ok(Some((graph, lines)))
}

/// Saves a graph under a new id
/// * `db` - The argos database connection to use
/// * `name` - The name to list it under
/// * `source` - What was graphed, such as "Run #3"
/// * `lines` - Its lines
///   returns: A result containing the saved graph and lines or the `QueryError` propogated by the db, with nothing saved
pub async fn add_saved_graph(
    db: &mut Database<'_>,
    name: &str,
    source: &str,
    lines: &[LineToSave],
) -> Result<(SavedGraph, Vec<SavedLine>), diesel::result::Error> {
    db.transaction(async |db| {
        let graph: SavedGraph = diesel::insert_into(saved_graph::table)
            .values((saved_graph::name.eq(name), saved_graph::source.eq(source)))
            .get_result(db)
            .await?;
        let mut saved = Vec::with_capacity(lines.len());
        for line in lines {
            let times = line.points.times.as_slice();
            let (Some(&start_ms), Some(&end_ms)) = (times.first(), times.last()) else {
                continue;
            };
            let saved_line: SavedLine = diesel::insert_into(saved_line::table)
                .values(NewSavedLine {
                    graphId: graph.id,
                    topic: &line.topic,
                    unit: &line.unit,
                    valueIndex: line.value_index,
                    pointCount: i32::try_from(times.len()).unwrap_or(i32::MAX),
                    startMs: start_ms,
                    endMs: end_ms,
                })
                .get_result(db)
                .await?;
            diesel::insert_into(saved_block::table)
                .values(blocks_of(saved_line.id, &line.points))
                .execute(db)
                .await?;
            saved.push(saved_line);
        }
        Ok((graph, saved))
    })
    .await
}

fn blocks_of(line_id: i32, points: &Points) -> Vec<SavedBlock> {
    let Points { times, values } = points;
    (0..times.len())
        .step_by(BLOCK_POINTS)
        .zip(0..)
        .map(|(start, seq)| {
            let end = (start + BLOCK_POINTS).min(times.len());
            SavedBlock {
                lineId: line_id,
                seq,
                fromMs: start.checked_sub(1).map_or(f64::NEG_INFINITY, |i| times[i]),
                toMs: times.get(end).copied().unwrap_or(f64::INFINITY),
                points: pack(&times[start..end], &values[start..end]),
            }
        })
        .collect()
}

/// Gets the blocks holding some lines' points in a time window, and the point either side of it
/// * `db` - The argos database connection to use
/// * `line_ids` - The lines to read
/// * `from_ms`, `to_ms` - The window; infinite for whole lines
///   returns: A result containing the packed blocks, by line and then in time order, or the `QueryError` propogated by the db
pub async fn get_blocks(
    db: &mut Database<'_>,
    line_ids: &[i32],
    from_ms: f64,
    to_ms: f64,
) -> Result<Vec<(i32, Vec<u8>)>, diesel::result::Error> {
    saved_block::table
        .filter(saved_block::lineId.eq_any(line_ids))
        .filter(saved_block::fromMs.le(to_ms))
        .filter(saved_block::toMs.ge(from_ms))
        .order((saved_block::lineId, saved_block::seq))
        .select((saved_block::lineId, saved_block::points))
        .load(db)
        .await
}

/// Deletes a saved graph and its points
/// * `db` - The argos database connection to use
/// * `graph_id` - The id of the saved graph to delete
///   returns: A result containing whether a saved graph was deleted or the `QueryError` propogated by the db
pub async fn delete_saved_graph(
    db: &mut Database<'_>,
    graph_id: i32,
) -> Result<bool, diesel::result::Error> {
    diesel::delete(saved_graph::table.find(graph_id))
        .execute(db)
        .await
        .map(|deleted| deleted > 0)
}

/// Gets every recorded point of some topics to save, at full rate (the graph page itself shows a long Run averaged
/// down), each as the client would read it
/// * `db` - The car database connection to use
/// * `topics` - The topics to save, in the order to list them; one with no data there is left out
/// * `recorded` - Which of their data
///   returns: A result containing a line per value or the `QueryError` propogated by the db
pub async fn get_recorded_lines(
    db: &mut Database<'_>,
    topics: &[String],
    recorded: Recorded,
) -> Result<Vec<LineToSave>, diesel::result::Error> {
    let units: HashMap<String, String> = super::data_type_service::get_all_data_types(db)
        .await?
        .into_iter()
        .map(|data_type| (data_type.name, data_type.unit))
        .collect();
    let mut lines = Vec::new();
    for topic in topics {
        let of_topic = data::table
            .filter(data::dataTypeName.eq(topic))
            .order(data::time.asc())
            .into_boxed();
        let rows: Vec<Data> = match recorded {
            Recorded::Run(run_id) => of_topic.filter(data::runId.eq(run_id)),
            // the database keeps microseconds, which the client reads as the millisecond they are in
            Recorded::Range { from_ms, to_ms } => of_topic
                .filter(data::time.ge(from_ms.saturating_mul(1_000)))
                .filter(data::time.lt(to_ms.saturating_add(1).saturating_mul(1_000))),
        }
        .load(db)
        .await?;

        let mut by_value: Vec<Points> = Vec::new();
        for row in rows {
            let PublicData {
                time_ms, values, ..
            } = row.into();
            if by_value.len() < values.len() {
                by_value.resize_with(values.len(), Points::default);
            }
            for (points, value) in by_value.iter_mut().zip(values) {
                // JSON has no NaN or infinity, so the client never sees one
                if value.is_finite() {
                    points.push(time_ms as f64, as_client_reads(value));
                }
            }
        }
        let unit = units.get(topic).cloned().unwrap_or_default();
        lines.extend(
            by_value
                .into_iter()
                .zip(0..)
                .filter(|(points, _)| !points.is_empty())
                .map(|(points, value_index)| LineToSave {
                    topic: topic.clone(),
                    unit: unit.clone(),
                    value_index,
                    points,
                }),
        );
    }
    Ok(lines)
}

/// A telemetry value as the client has it: an f32 goes out as its shortest decimal, which JavaScript reads as an f64.
/// 12.3 is 12.3 there, where widening the f32 would make it 12.300000190734863. Written by `serde_json`, as the graph
/// page's data is, since Rust's own formatting rounds some ties the other way
fn as_client_reads(value: f32) -> f64 {
    serde_json::to_string(&value)
        .ok()
        .and_then(|json| serde_json::from_str(&json).ok())
        .unwrap_or_else(|| f64::from(value))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::saved_points::unpack;

    fn ramp(count: usize) -> Points {
        let mut points = Points::default();
        for i in 0..count {
            points.push(1_000.0 + 10.0 * i as f64, i as f64);
        }
        points
    }

    #[test]
    fn blocks_hold_every_point_once_in_order() {
        let points = ramp(BLOCK_POINTS * 2 + 5);

        let blocks = blocks_of(7, &points);

        assert_eq!(blocks.len(), 3);
        let mut unpacked = Points::default();
        for block in &blocks {
            unpack(&block.points, &mut unpacked).unwrap();
        }
        assert_eq!(unpacked, points);
        assert_eq!(blocks.iter().map(|b| b.seq).collect::<Vec<_>>(), [0, 1, 2]);
    }

    #[test]
    fn a_block_is_needed_from_the_point_before_it_to_the_point_after_it() {
        let points = ramp(BLOCK_POINTS + 1);

        let blocks = blocks_of(7, &points);

        let times = &points.times;
        assert_eq!(
            blocks
                .iter()
                .map(|b| (b.fromMs, b.toMs))
                .collect::<Vec<_>>(),
            [
                (f64::NEG_INFINITY, times[BLOCK_POINTS]),
                (times[BLOCK_POINTS - 1], f64::INFINITY)
            ]
        );
    }

    #[test]
    fn a_value_is_saved_as_the_client_reads_it() {
        for (sent, read) in [
            (12.3_f32, 12.3_f64),
            (0.1, 0.1),
            (-9.806_65, -9.806_65),
            // halfway between two shortest decimals
            (-715.25 / 32.0, -22.351_562),
        ] {
            assert_eq!(as_client_reads(sent).to_bits(), read.to_bits());
        }
    }
}
