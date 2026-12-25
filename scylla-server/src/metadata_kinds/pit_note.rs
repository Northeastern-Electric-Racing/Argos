use serde::{Deserialize, Serialize};

use super::MetadataKind;

/// Something the crew saw or did, typed by hand
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PitNote {
    pub text: String,
    pub author: Option<String>,
    #[serde(default)]
    pub tags: Vec<String>,
}

impl MetadataKind for PitNote {
    const NAME: &'static str = "pit-note";

    fn example() -> Self {
        PitNote {
            text: "Rear left damper is weeping oil".to_owned(),
            author: Some("Pit crew".to_owned()),
            tags: vec!["damper".to_owned(), "rear-left".to_owned()],
        }
    }

    fn check(&self) -> Result<(), String> {
        if self.text.trim().is_empty() {
            return Err("text must not be blank".to_owned());
        }
        Ok(())
    }
}
