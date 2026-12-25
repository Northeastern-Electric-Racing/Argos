use serde::Serialize;
use serde_json::value::RawValue;

use crate::{metadata_kinds::Kind, models::Metadata};

/// A kind of metadata as listed to the client
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PublicMetadataKind {
    pub name: &'static str,
    pub version: i16,
    pub max_bytes: usize,
    pub example: Box<RawValue>,
}

impl TryFrom<&Kind> for PublicMetadataKind {
    type Error = serde_json::Error;

    fn try_from(kind: &Kind) -> Result<Self, Self::Error> {
        Ok(PublicMetadataKind {
            name: kind.name,
            version: kind.version,
            max_bytes: kind.max_bytes,
            example: kind.example()?,
        })
    }
}

/// A saved record, its data in its kind's current shape
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct PublicMetadata {
    pub id: i64,
    pub time_ms: i64,
    pub data: Box<RawValue>,
}

/// A saved row whose payload no longer fits its kind
#[derive(Serialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct UnreadableMetadata {
    pub id: i64,
    pub time_ms: i64,
    pub version: i16,
    pub reason: String,
}

/// One page of a kind's records, newest first
#[derive(Serialize, Debug, Default)]
#[serde(rename_all = "camelCase")]
pub struct PublicMetadataPage {
    pub records: Vec<PublicMetadata>,
    /// apart from the records, so one bad row neither hides them nor passes for one
    pub unreadable: Vec<UnreadableMetadata>,
    /// the `page` to ask for next, or None at the end
    pub next_page: Option<String>,
}

impl PublicMetadataPage {
    #[must_use]
    pub fn new(kind: &Kind, rows: &[Metadata], next_page: Option<String>) -> Self {
        let mut page = PublicMetadataPage {
            next_page,
            ..PublicMetadataPage::default()
        };
        for row in rows {
            match read_metadata(kind, row) {
                Ok(record) => page.records.push(record),
                Err(unreadable) => page.unreadable.push(unreadable),
            }
        }
        page
    }
}

pub fn read_metadata(kind: &Kind, row: &Metadata) -> Result<PublicMetadata, UnreadableMetadata> {
    let time_ms = row.time.timestamp_millis();
    match kind.read(row) {
        Ok(data) => Ok(PublicMetadata {
            id: row.id,
            time_ms,
            data,
        }),
        Err(reason) => Err(UnreadableMetadata {
            id: row.id,
            time_ms,
            version: row.version,
            reason,
        }),
    }
}
