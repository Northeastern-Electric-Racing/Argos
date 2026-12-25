//! Every kind of experimental metadata: Argos-only data that isn't car telemetry. They share the argos database's one
//! `metadata` table and its routes, each row tagged with its kind and holding its data as JSON. To add a kind, write
//! its type in a file here and list it in [`KINDS`]; nothing else changes.

mod pit_note;
mod setup_change;
mod vibration_capture;
mod weather;

use chrono::{DateTime, Utc};
use serde::{Serialize, de::DeserializeOwned};
use serde_json::value::{RawValue, to_raw_value};

use crate::models::{Metadata, NewMetadata, Payload};

pub static KINDS: &[Kind] = &[
    Kind::of::<pit_note::PitNote>(),
    Kind::of::<weather::Weather>(),
    Kind::of::<vibration_capture::VibrationCapture>(),
    Kind::of::<setup_change::SetupChange>(),
];

/// The most JSON one request adds or one page returns, since scylla shares its memory with telemetry
pub const MAX_REQUEST_BYTES: usize = 32 * 1024 * 1024;

pub const MAX_PAGE_ROWS: u32 = 1000;

/// The type of a kind's payload. Give it `deny_unknown_fields`, so a misspelled optional field is refused, not lost.
pub trait MetadataKind: Serialize + DeserializeOwned {
    /// What its rows and routes are found by, so it can't change once rows are saved
    const NAME: &'static str;

    /// Raise it when saved payloads would no longer parse, or would now mean something else (a new unit), and convert
    /// them in `parse`. A new field with a serde default doesn't need it.
    const VERSION: i16 = 1;

    /// The most JSON a payload can be; pages hold fewer rows of a bigger kind
    const MAX_BYTES: usize = 16 * 1024;

    /// A payload to show whoever sends this kind, which the tests save and read back
    fn example() -> Self;

    /// Reads a payload saved as `version`
    fn parse(_version: i16, payload: &str) -> serde_json::Result<Self> {
        serde_json::from_str(payload)
    }

    /// Any rule its type can't express
    fn check(&self) -> Result<(), String> {
        Ok(())
    }
}

/// A [`MetadataKind`] as the storage code sees it, which only handles its JSON
pub struct Kind {
    pub name: &'static str,
    pub version: i16,
    pub max_bytes: usize,
    example: fn() -> serde_json::Result<Box<RawValue>>,
    /// checks a payload saved as the version given, and writes it in the current shape
    rewrite: fn(i16, &str) -> Result<Box<RawValue>, String>,
}

impl Kind {
    const fn of<K: MetadataKind>() -> Self {
        Kind {
            name: K::NAME,
            version: K::VERSION,
            max_bytes: K::MAX_BYTES,
            example: || to_raw_value(&K::example()),
            rewrite: |version, payload| {
                let payload = K::parse(version, payload).map_err(|e| e.to_string())?;
                payload.check()?;
                to_raw_value(&payload).map_err(|e| e.to_string())
            },
        }
    }

    #[must_use]
    pub fn find(name: &str) -> Option<&'static Kind> {
        KINDS.iter().find(|kind| kind.name == name)
    }

    pub fn example(&self) -> serde_json::Result<Box<RawValue>> {
        (self.example)()
    }

    /// The most rows of this kind that keep a page under [`MAX_REQUEST_BYTES`]
    #[must_use]
    pub fn page_rows(&self) -> u32 {
        ((MAX_REQUEST_BYTES / self.max_bytes) as u32).clamp(1, MAX_PAGE_ROWS)
    }

    /// A row to save, only if its payload can be read back; the only way to make one. The payload is kept as sent.
    pub fn new_row(
        &self,
        time: DateTime<Utc>,
        payload: Box<RawValue>,
    ) -> Result<NewMetadata, String> {
        let json = payload.get();
        if json.len() > self.max_bytes {
            return Err(format!(
                "a {} can be at most {} bytes, not {}",
                self.name,
                self.max_bytes,
                json.len()
            ));
        }
        // serde would take an array as the fields in order
        if !json.starts_with('{') {
            return Err(format!("a {} must be a JSON object", self.name));
        }
        (self.rewrite)(self.version, json)?;

        Ok(NewMetadata {
            time,
            version: self.version,
            kind: self.name,
            payload: Payload(payload),
        })
    }

    /// A saved row's payload in the current shape, whichever version it was saved as, or why it can't be read
    pub fn read(&self, row: &Metadata) -> Result<Box<RawValue>, String> {
        if row.version > self.version {
            return Err(format!(
                "saved as version {} by a newer scylla; this one reads up to version {}",
                row.version, self.version
            ));
        }
        (self.rewrite)(row.version, row.payload.0.get())
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashSet;

    use serde::Deserialize;
    use serde_json::{Value, json};

    use super::*;

    fn raw(value: &Value) -> Box<RawValue> {
        to_raw_value(value).unwrap()
    }

    fn saved(version: i16, payload: &Value) -> Metadata {
        Metadata {
            id: 1,
            time: DateTime::UNIX_EPOCH,
            version,
            payload: Payload(raw(payload)),
        }
    }

    fn refusal(kind: &Kind, payload: &Value) -> String {
        kind.new_row(DateTime::UNIX_EPOCH, raw(payload))
            .expect_err("the payload should be refused")
    }

    #[test]
    fn names_are_unique_and_fit_in_a_route() {
        let names: HashSet<_> = KINDS.iter().map(|kind| kind.name).collect();

        assert_eq!(names.len(), KINDS.len());
        for name in names {
            assert!(
                name.chars().all(|c| c.is_ascii_lowercase() || c == '-'),
                "{name}"
            );
        }
    }

    #[test]
    fn every_kind_takes_its_example_and_reads_it_back() {
        for kind in KINDS {
            let example = kind.example().unwrap();
            let row = kind.new_row(DateTime::UNIX_EPOCH, example.clone());
            assert!(row.is_ok(), "{}", kind.name);

            let read = kind
                .read(&saved(
                    kind.version,
                    &serde_json::from_str(example.get()).unwrap(),
                ))
                .unwrap();
            assert_eq!(read.get(), example.get(), "{}", kind.name);
        }
    }

    #[test]
    fn every_kind_refuses_a_field_it_does_not_have() {
        for kind in KINDS {
            let mut payload: Value = serde_json::from_str(kind.example().unwrap().get()).unwrap();
            payload["mispelled"] = json!(1);

            assert!(
                refusal(kind, &payload).contains("mispelled"),
                "{} should have deny_unknown_fields",
                kind.name
            );
        }
    }

    #[derive(Serialize, Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Pressure {
        kpa: f64,
        #[serde(default)]
        hot: bool,
    }

    #[derive(Deserialize)]
    struct PressureV1 {
        psi: f64,
    }

    impl MetadataKind for Pressure {
        const NAME: &'static str = "pressure";
        const VERSION: i16 = 2;
        const MAX_BYTES: usize = 64;

        fn example() -> Self {
            Pressure {
                kpa: 83.0,
                hot: false,
            }
        }

        fn parse(version: i16, payload: &str) -> serde_json::Result<Self> {
            match version {
                1 => serde_json::from_str(payload).map(|PressureV1 { psi }| Pressure {
                    kpa: psi * 7.0,
                    hot: false,
                }),
                _ => serde_json::from_str(payload),
            }
        }

        fn check(&self) -> Result<(), String> {
            if self.kpa < 0.0 {
                return Err("kpa must not be negative".to_owned());
            }
            Ok(())
        }
    }

    const PRESSURE: Kind = Kind::of::<Pressure>();

    #[test]
    fn a_badly_shaped_payload_is_refused_with_the_reason() {
        for (payload, reason) in [
            (json!({}), "missing field `kpa`"),
            (json!({ "kpa": "83" }), "invalid type: string"),
            // serde would take an array as the fields in order
            (json!([83.0, true]), "must be a JSON object"),
            (json!(null), "must be a JSON object"),
            (json!({ "kpa": -1 }), "kpa must not be negative"),
            (json!({ "kpa": 1, "pad": "x".repeat(64) }), "at most 64"),
        ] {
            let refused = refusal(&PRESSURE, &payload);
            assert!(refused.contains(reason), "{payload}: {refused}");
        }
    }

    #[test]
    fn an_older_row_reads_in_the_current_shape() {
        let read = PRESSURE.read(&saved(1, &json!({ "psi": 10.0 }))).unwrap();

        assert_eq!(read.get(), r#"{"kpa":70.0,"hot":false}"#);
    }

    #[test]
    fn a_field_added_with_a_default_needs_no_new_version() {
        let read = PRESSURE.read(&saved(2, &json!({ "kpa": 83.0 }))).unwrap();

        assert_eq!(read.get(), r#"{"kpa":83.0,"hot":false}"#);
    }

    #[test]
    fn a_row_that_no_longer_fits_its_kind_says_why() {
        let changed_without_a_new_version = PRESSURE
            .read(&saved(2, &json!({ "psi": 10.0 })))
            .unwrap_err();
        let from_a_newer_scylla = PRESSURE
            .read(&saved(3, &json!({ "kpa": 83.0 })))
            .unwrap_err();

        assert!(changed_without_a_new_version.contains("psi"));
        assert!(from_a_newer_scylla.contains("version 3"));
    }

    #[test]
    fn a_page_holds_fewer_rows_of_a_kind_with_big_payloads() {
        let rows = |name| Kind::find(name).unwrap().page_rows();

        assert_eq!(rows("pit-note"), MAX_PAGE_ROWS);
        assert_eq!(rows("vibration-capture"), 8);
    }
}
