use chrono::{DateTime, Utc};
use serde::Serialize;

use crate::models::SavedGraph;

/// A saved graph as listed, without its graph
#[derive(Serialize, Debug, PartialEq)]
pub struct PublicSavedGraphSummary {
    pub id: i32,
    pub name: String,
    #[serde(rename = "savedAt")]
    pub saved_at_ms: i64,
}

impl From<(i32, String, DateTime<Utc>)> for PublicSavedGraphSummary {
    fn from((id, name, saved_at): (i32, String, DateTime<Utc>)) -> Self {
        PublicSavedGraphSummary {
            id,
            name,
            saved_at_ms: saved_at.timestamp_millis(),
        }
    }
}

/// A saved graph as loaded; it is also the export file, which the save route takes back as an import
#[derive(Serialize, Debug, PartialEq)]
pub struct PublicSavedGraph {
    pub id: i32,
    pub name: String,
    #[serde(rename = "savedAt")]
    pub saved_at_ms: i64,
    pub graph: serde_json::Value,
}

impl From<SavedGraph> for PublicSavedGraph {
    fn from(value: SavedGraph) -> Self {
        PublicSavedGraph {
            id: value.id,
            name: value.name,
            saved_at_ms: value.savedAt.timestamp_millis(),
            graph: value.graph,
        }
    }
}
