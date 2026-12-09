use diesel::prelude::*;
use diesel_async::RunQueryDsl;

use crate::{
    Database,
    models::Data,
    schema::data::dsl::{data, dataTypeName, time},
};

/// Key expression prefix for firmware git info, laid out as `<prefix><board>/<field>`
pub const FIRMWARE_GIT_INFO_PREFIX: &str = "NER/LiteralData/GitInfo/";

/// Get the newest datapoint of every firmware git info topic
/// * `db` - The database connection to use
///   returns: A result containing one row per git info topic or the error propogated by the db
pub async fn get_latest_git_info(
    db: &mut Database<'_>,
) -> Result<Vec<Data>, diesel::result::Error> {
    data.filter(dataTypeName.like(format!("{FIRMWARE_GIT_INFO_PREFIX}%")))
        .order((dataTypeName, time.desc()))
        .distinct_on(dataTypeName)
        .load(db)
        .await
}
