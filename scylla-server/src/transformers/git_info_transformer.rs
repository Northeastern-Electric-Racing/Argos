use std::{collections::BTreeMap, fmt::Write};

use serde::Serialize;
use tracing::trace;

use crate::{models::Data, services::git_info_service::FIRMWARE_GIT_INFO_PREFIX};

/// Topic field carrying the firmware commit hash
pub const GIT_HASH_FIELD: &str = "GIT_HASH";
/// Topic field carrying whether the firmware was built from a dirty tree, as "true" or "false"
pub const GIT_DIRTY_FIELD: &str = "GIT_DIRTY";

/// The firmware git info of one board, as sent to the client
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct PublicGitInfo {
    pub board: String,
    #[serde(rename = "gitHash")]
    pub git_hash: Option<String>,
    #[serde(rename = "gitDirty")]
    pub git_dirty: Option<String>,
    /// newest time across the board's fields, in milliseconds
    pub time: i64,
}

/// Split `<prefix><board>/<field>` into `(board, field)`, or `None` if the topic is not git info
#[must_use]
pub fn parse_git_info_topic(topic: &str) -> Option<(&str, &str)> {
    let (board, field) = topic
        .strip_prefix(FIRMWARE_GIT_INFO_PREFIX)?
        .split_once('/')?;
    (!board.is_empty() && !field.is_empty() && !field.contains('/')).then_some((board, field))
}

/// Group the newest row of each git info topic into one entry per board, sorted by board.
/// Rows with a malformed topic, an unknown field or no literal value are skipped.
/// A bytes value is rendered as lowercase hex.
#[must_use]
pub fn group_git_info(rows: Vec<Data>) -> Vec<PublicGitInfo> {
    let mut boards: BTreeMap<String, PublicGitInfo> = BTreeMap::new();

    for row in rows {
        let Some((board, field)) = parse_git_info_topic(&row.dataTypeName) else {
            trace!("Skipping non git info topic: {}", row.dataTypeName);
            continue;
        };
        let is_hash = match field {
            GIT_HASH_FIELD => true,
            GIT_DIRTY_FIELD => false,
            _ => {
                trace!("Skipping unknown git info field: {}", row.dataTypeName);
                continue;
            }
        };
        let Some(value) = row
            .value_string
            .or_else(|| row.value_bytes.as_deref().map(to_hex))
        else {
            trace!(
                "Skipping git info row without a value: {}",
                row.dataTypeName
            );
            continue;
        };

        let entry = boards
            .entry(board.to_string())
            .or_insert_with(|| PublicGitInfo {
                board: board.to_string(),
                git_hash: None,
                git_dirty: None,
                time: i64::MIN,
            });
        if is_hash {
            entry.git_hash = Some(value);
        } else {
            entry.git_dirty = Some(value);
        }
        // db time is microseconds, the client expects milliseconds
        entry.time = entry.time.max(row.time / 1000);
    }

    boards.into_values().collect()
}

fn to_hex(bytes: &[u8]) -> String {
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        let _ = write!(out, "{b:02x}");
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn row(topic: &str, time_us: i64, s: Option<&str>, b: Option<Vec<u8>>) -> Data {
        Data {
            values: Vec::new(),
            time: time_us,
            dataTypeName: topic.to_string(),
            runId: 0,
            value_string: s.map(str::to_string),
            value_bytes: b,
        }
    }

    #[test]
    fn parses_board_and_field() {
        assert_eq!(
            parse_git_info_topic("NER/LiteralData/GitInfo/bms/GIT_HASH"),
            Some(("bms", "GIT_HASH"))
        );
    }

    #[test]
    fn rejects_malformed_topics() {
        assert_eq!(parse_git_info_topic("NER/LiteralData/GitInfo/bms"), None);
        assert_eq!(
            parse_git_info_topic("NER/LiteralData/GitInfo//GIT_HASH"),
            None
        );
        assert_eq!(parse_git_info_topic("NER/LiteralData/GitInfo/bms/"), None);
        assert_eq!(
            parse_git_info_topic("NER/LiteralData/GitInfo/bms/x/GIT_HASH"),
            None
        );
        assert_eq!(parse_git_info_topic("BMS/Pack/Voltage"), None);
    }

    #[test]
    fn groups_hash_and_dirty_per_board() {
        let out = group_git_info(vec![
            row(
                "NER/LiteralData/GitInfo/bms/GIT_HASH",
                2_000_000,
                Some("abc123"),
                None,
            ),
            row(
                "NER/LiteralData/GitInfo/bms/GIT_DIRTY",
                3_000_000,
                Some("false"),
                None,
            ),
            row(
                "NER/LiteralData/GitInfo/mpu/GIT_HASH",
                1_000_000,
                Some("def456"),
                None,
            ),
        ]);

        assert_eq!(
            out,
            vec![
                PublicGitInfo {
                    board: "bms".to_string(),
                    git_hash: Some("abc123".to_string()),
                    git_dirty: Some("false".to_string()),
                    time: 3_000,
                },
                PublicGitInfo {
                    board: "mpu".to_string(),
                    git_hash: Some("def456".to_string()),
                    git_dirty: None,
                    time: 1_000,
                },
            ]
        );
    }

    #[test]
    fn bytes_value_becomes_lowercase_hex() {
        let out = group_git_info(vec![row(
            "NER/LiteralData/GitInfo/bms/GIT_HASH",
            0,
            None,
            Some(vec![0xde, 0xad, 0x0b]),
        )]);

        assert_eq!(out[0].git_hash.as_deref(), Some("dead0b"));
    }

    #[test]
    fn skips_unknown_fields_and_empty_values() {
        let out = group_git_info(vec![
            row(
                "NER/LiteralData/GitInfo/bms/GIT_BRANCH",
                0,
                Some("main"),
                None,
            ),
            row("NER/LiteralData/GitInfo/mpu/GIT_HASH", 0, None, None),
        ]);

        assert!(out.is_empty());
    }

    #[test]
    fn serializes_camel_case() {
        let json = serde_json::to_value(PublicGitInfo {
            board: "bms".to_string(),
            git_hash: Some("abc".to_string()),
            git_dirty: Some("true".to_string()),
            time: 5,
        })
        .unwrap();

        assert_eq!(
            json,
            serde_json::json!({"board": "bms", "gitHash": "abc", "gitDirty": "true", "time": 5})
        );
    }
}
