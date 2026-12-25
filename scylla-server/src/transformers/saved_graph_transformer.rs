use serde::{Deserialize, Serialize};

use crate::{
    models::{SavedGraph, SavedLine},
    saved_points::Points,
    services::saved_graph_service::LineToSave,
};

/// A saved graph as listed: what it holds, but none of its points
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PublicSavedGraph {
    pub id: i32,
    pub name: String,
    pub source: String,
    #[serde(rename = "savedAt")]
    pub saved_at_ms: i64,
    pub lines: Vec<PublicSavedLine>,
}

/// One value of one topic in a saved graph
#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PublicSavedLine {
    pub id: i32,
    pub topic: String,
    pub unit: String,
    pub value_index: i32,
    pub point_count: i32,
    pub start_ms: f64,
    pub end_ms: f64,
}

impl From<(SavedGraph, Vec<SavedLine>)> for PublicSavedGraph {
    fn from((graph, lines): (SavedGraph, Vec<SavedLine>)) -> Self {
        PublicSavedGraph {
            id: graph.id,
            name: graph.name,
            source: graph.source,
            saved_at_ms: graph.savedAt.timestamp_millis(),
            lines: lines
                .into_iter()
                .map(|line| PublicSavedLine {
                    id: line.id,
                    topic: line.topic,
                    unit: line.unit,
                    value_index: line.valueIndex,
                    point_count: line.pointCount,
                    start_ms: line.startMs,
                    end_ms: line.endMs,
                })
                .collect(),
        }
    }
}

/// A whole saved graph as a file (#861's format), which any scylla saves again
#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct SavedGraphFile {
    pub name: String,
    pub graph: SavedGraphFileGraph,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct SavedGraphFileGraph {
    pub version: u32,
    pub source: String,
    pub series: Vec<SavedGraphFileSeries>,
}

#[derive(Serialize, Deserialize, Debug, PartialEq)]
pub struct SavedGraphFileSeries {
    pub topic: String,
    pub unit: String,
    /// `[time ms, value]` pairs, one line per value of the topic
    pub lines: Vec<Vec<(f64, f64)>>,
}

pub const SAVED_GRAPH_FILE_VERSION: u32 = 1;

impl SavedGraphFile {
    #[must_use]
    pub fn new(name: String, source: String, lines: Vec<LineToSave>) -> Self {
        let mut series: Vec<SavedGraphFileSeries> = Vec::new();
        for LineToSave {
            topic,
            unit,
            value_index,
            points,
        } in lines
        {
            if series.last().is_none_or(|last| last.topic != topic) {
                series.push(SavedGraphFileSeries {
                    topic,
                    unit,
                    lines: Vec::new(),
                });
            }
            if let Some(of_topic) = series.last_mut() {
                // a value with no points still holds its place, so the others keep their index
                let before = usize::try_from(value_index).unwrap_or_default();
                of_topic
                    .lines
                    .resize_with(before.max(of_topic.lines.len()), Vec::new);
                of_topic
                    .lines
                    .push(points.times.into_iter().zip(points.values).collect());
            }
        }
        SavedGraphFile {
            name,
            graph: SavedGraphFileGraph {
                version: SAVED_GRAPH_FILE_VERSION,
                source,
                series,
            },
        }
    }
}

impl From<SavedGraphFileGraph> for Vec<LineToSave> {
    fn from(graph: SavedGraphFileGraph) -> Self {
        graph
            .series
            .into_iter()
            .flat_map(|SavedGraphFileSeries { topic, unit, lines }| {
                lines
                    .into_iter()
                    .zip(0..)
                    .filter(|(points, _)| !points.is_empty())
                    .map(move |(points, value_index)| {
                        let (times, values) = points.into_iter().unzip();
                        LineToSave {
                            topic: topic.clone(),
                            unit: unit.clone(),
                            value_index,
                            points: Points { times, values },
                        }
                    })
            })
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn line(topic: &str, value_index: i32, times: &[f64]) -> LineToSave {
        LineToSave {
            topic: topic.to_owned(),
            unit: "V".to_owned(),
            value_index,
            points: Points {
                times: times.to_vec(),
                values: times.iter().map(|t| t / 7.0).collect(),
            },
        }
    }

    #[test]
    fn a_file_reads_back_as_the_lines_it_was_made_from() {
        let lines = vec![
            line("BMS/Cells", 0, &[1.0, 2.5]),
            line("BMS/Cells", 1, &[1.0]),
            // value 0 had no points
            line("Gappy", 1, &[3.0]),
        ];

        let file = SavedGraphFile::new("Accel".to_owned(), "Run #3".to_owned(), lines.clone());
        let json = serde_json::to_string(&file).unwrap();
        let read: SavedGraphFile = serde_json::from_str(&json).unwrap();

        assert_eq!(read, file);
        assert_eq!(Vec::<LineToSave>::from(read.graph), lines);
    }

    #[test]
    fn a_files_numbers_are_read_exactly() {
        // without serde_json's float_roundtrip, a few in a thousand of these come back one bit off
        for i in 1..20_000 {
            let value = f64::from(i) / 7_919.0 * 1e3;
            let json = format!(
                r#"{{"topic":"T","unit":"","lines":[[[{},{value}]]]}}"#,
                1_766_000_000_000_i64 + i64::from(i)
            );
            let series: SavedGraphFileSeries = serde_json::from_str(&json).unwrap();
            assert_eq!(
                series.lines[0],
                [(1_766_000_000_000.0 + f64::from(i), value)]
            );
        }
    }

    #[test]
    fn a_file_861_exported_reads_as_it_did_there() {
        let exported = r#"{"id":4,"name":"Accel","savedAt":1712345678901,"graph":{"version":1,"source":"Run #3",
            "series":[{"topic":"VCU/CarState/speed","unit":"m/s","lines":[[[1712345678901,12.5]]]}]}}"#;

        let file: SavedGraphFile = serde_json::from_str(exported).unwrap();

        assert_eq!(file.name, "Accel");
        assert_eq!(
            Vec::<LineToSave>::from(file.graph)[0].points,
            Points {
                times: vec![1_712_345_678_901.0],
                values: vec![12.5]
            }
        );
    }
}
