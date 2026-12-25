use std::str::FromStr;

use axum::{
    Extension, Json,
    extract::{Path, State, rejection::JsonRejection},
    http::{StatusCode, header},
    response::IntoResponse,
};
use axum_extra::extract::Query;
use serde::Deserialize;

use crate::{
    ArgosPoolHandle, PoolHandle,
    error::ScyllaError,
    saved_points::{Points, View, pack, see, unpack},
    services::saved_graph_service::{self, LineToSave, Recorded},
    transformers::saved_graph_transformer::{
        PublicSavedGraph, SAVED_GRAPH_FILE_VERSION, SavedGraphFile,
    },
};

/// Far more columns than any screen has, so a bad request can't ask for the whole graph's points
const MAX_COLUMNS: u32 = 16_384;

/// Recorded data to save as a graph
#[derive(Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SaveRecordedPayload {
    pub name: String,
    pub source: String,
    pub topics: Vec<String>,
    /// Which Run, or else which times (epoch ms, both included)
    pub run_id: Option<i32>,
    pub from_ms: Option<i64>,
    pub to_ms: Option<i64>,
}

/// What a plot is about to show of some saved lines
#[derive(Deserialize, Debug)]
pub struct ViewQuery {
    /// How many pixel columns the plot has
    pub columns: u32,
    /// Each `<from ms>:<to ms>:<line id>,<line id>...`, as graphs compared side by side were saved at different times
    #[serde(default)]
    pub window: Vec<String>,
}

/// Some lines over one time window
#[derive(Debug, PartialEq)]
struct Window {
    from_ms: f64,
    to_ms: f64,
    line_ids: Vec<i32>,
}

impl FromStr for Window {
    type Err = String;

    fn from_str(text: &str) -> Result<Self, String> {
        let malformed = || format!("Not a <from ms>:<to ms>:<line ids> window: {text}");
        let mut parts = text.splitn(3, ':');
        let mut next = || parts.next().ok_or_else(malformed);
        let from_ms: f64 = next()?.parse().map_err(|_| malformed())?;
        let to_ms: f64 = next()?.parse().map_err(|_| malformed())?;
        let line_ids = next()?
            .split(',')
            .map(str::parse)
            .collect::<Result<_, _>>()
            .map_err(|_| malformed())?;
        // to - from is also infinite or NaN when either is
        if !(to_ms > from_ms && (to_ms - from_ms).is_finite()) {
            return Err(format!("A window must end after it starts: {text}"));
        }
        Ok(Window {
            from_ms,
            to_ms,
            line_ids,
        })
    }
}

fn bad_request(reason: impl Into<String>) -> ScyllaError {
    ScyllaError::HttpError(StatusCode::BAD_REQUEST, reason.into())
}

fn damaged(line_id: i32) -> ScyllaError {
    ScyllaError::HttpError(
        StatusCode::INTERNAL_SERVER_ERROR,
        format!("Saved line {line_id}'s points are damaged"),
    )
}

/// list the saved graphs, newest first, with what each holds but none of its points
pub async fn list_saved_graphs(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
) -> Result<Json<Vec<PublicSavedGraph>>, ScyllaError> {
    let mut db = argos_pool.get().await?;
    let listed = saved_graph_service::list_saved_graphs(&mut db).await?;

    Ok(Json::from(
        listed
            .into_iter()
            .map(PublicSavedGraph::from)
            .collect::<Vec<_>>(),
    ))
}

/// get the points to draw for a view of saved lines, thinned here to the plot's width, so a browser only ever holds
/// what is on screen. The body has an answer per line asked for, in that order: how many points are saved in the window
/// (u32, little endian), how many bytes follow (u32), then the points to draw (`saved_points::pack`). They are every
/// saved point when the counts match, and none when the line is gone
pub async fn view_saved_lines(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Query(ViewQuery { columns, window }): Query<ViewQuery>,
) -> Result<impl IntoResponse, ScyllaError> {
    if !(1..=MAX_COLUMNS).contains(&columns) {
        return Err(bad_request(format!(
            "columns must be from 1 to {MAX_COLUMNS}"
        )));
    }
    let windows: Vec<Window> = window
        .iter()
        .map(|window| window.parse())
        .collect::<Result<_, _>>()
        .map_err(bad_request)?;

    // side by side, as ten graphs one after another would take ten times as long
    let views: Vec<_> = windows
        .into_iter()
        .map(|window| tokio::spawn(view_window(argos_pool.clone(), window, columns)))
        .collect();
    let mut body = Vec::new();
    for view in views {
        body.extend(view.await.map_err(|e| join_error(&e))??);
    }

    Ok(([(header::CONTENT_TYPE, "application/octet-stream")], body))
}

async fn view_window(
    argos_pool: ArgosPoolHandle,
    Window {
        from_ms,
        to_ms,
        line_ids,
    }: Window,
    columns: u32,
) -> Result<Vec<u8>, ScyllaError> {
    let blocks = {
        let mut db = argos_pool.get().await?;
        saved_graph_service::get_blocks(&mut db, &line_ids, from_ms, to_ms).await?
    };
    let view = View {
        from_ms,
        to_ms,
        columns,
    };
    // thinning a whole graph takes tens of milliseconds of CPU, which must not hold up live telemetry
    tokio::task::spawn_blocking(move || {
        let mut body = Vec::new();
        for line_id in line_ids {
            let seen = see(&points_of(line_id, &blocks)?, view);
            let packed = pack(&seen.points.times, &seen.points.values);
            body.extend((seen.saved as u32).to_le_bytes());
            body.extend((packed.len() as u32).to_le_bytes());
            body.extend(packed);
        }
        Ok(body)
    })
    .await
    .map_err(|e| join_error(&e))?
}

fn join_error(error: &tokio::task::JoinError) -> ScyllaError {
    ScyllaError::HttpError(
        StatusCode::INTERNAL_SERVER_ERROR,
        format!("Could not read the saved points: {error}"),
    )
}

/// One line's points out of blocks sorted by line and then time
fn points_of(line_id: i32, blocks: &[(i32, Vec<u8>)]) -> Result<Points, ScyllaError> {
    let start = blocks.partition_point(|(id, _)| *id < line_id);
    let mut points = Points::default();
    for (_, packed) in blocks[start..].iter().take_while(|(id, _)| *id == line_id) {
        unpack(packed, &mut points).ok_or_else(|| damaged(line_id))?;
    }
    Ok(points)
}

/// download a whole saved graph as a file, every point as it was saved, given its id
pub async fn export_saved_graph(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path(graph_id): Path<i32>,
) -> Result<impl IntoResponse, ScyllaError> {
    let (graph, lines, blocks) = {
        let mut db = argos_pool.get().await?;
        let (graph, lines) = saved_graph_service::get_saved_graph(&mut db, graph_id)
            .await?
            .ok_or(ScyllaError::EmptyResult)?;
        let line_ids: Vec<i32> = lines.iter().map(|line| line.id).collect();
        let blocks =
            saved_graph_service::get_blocks(&mut db, &line_ids, f64::NEG_INFINITY, f64::INFINITY)
                .await?;
        (graph, lines, blocks)
    };
    let lines = lines
        .into_iter()
        .map(|line| {
            Ok(LineToSave {
                points: points_of(line.id, &blocks)?,
                topic: line.topic,
                unit: line.unit,
                value_index: line.valueIndex,
            })
        })
        .collect::<Result<Vec<_>, ScyllaError>>()?;

    let file_name: String = graph
        .name
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || " .-_()".contains(c) {
                c
            } else {
                '_'
            }
        })
        .collect();
    Ok((
        [(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{file_name}.json\""),
        )],
        Json(SavedGraphFile::new(graph.name, graph.source, lines)),
    ))
}

/// save an exported graph's file under a new id
pub async fn import_saved_graph(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    file: Result<Json<SavedGraphFile>, JsonRejection>,
) -> Result<Json<PublicSavedGraph>, ScyllaError> {
    let Json(SavedGraphFile { name, graph }) = file.map_err(|rejection| match rejection {
        // the file is the user's pick, so say what is wrong with it rather than with the request
        JsonRejection::JsonDataError(_) | JsonRejection::JsonSyntaxError(_) => {
            bad_request("That file is not an exported saved graph")
        }
        other => ScyllaError::HttpError(other.status(), other.body_text()),
    })?;
    if graph.version != SAVED_GRAPH_FILE_VERSION {
        return Err(bad_request(format!(
            "Can't read version {} of the saved graph format",
            graph.version
        )));
    }
    let source = graph.source.clone();
    save(&argos_pool, &name, &source, &Vec::from(graph)).await
}

/// save recorded data of some topics as a graph, straight from the car database at full rate
pub async fn save_recorded(
    State(pool): State<PoolHandle>,
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Json(payload): Json<SaveRecordedPayload>,
) -> Result<Json<PublicSavedGraph>, ScyllaError> {
    let recorded = match payload {
        SaveRecordedPayload {
            run_id: Some(run_id),
            ..
        } => Recorded::Run(run_id),
        SaveRecordedPayload {
            from_ms: Some(from_ms),
            to_ms: Some(to_ms),
            ..
        } => Recorded::Range { from_ms, to_ms },
        _ => return Err(bad_request("Say which Run or which times to save")),
    };
    check_name(&payload.name)?;
    let lines = {
        let mut db = pool.get().await?;
        saved_graph_service::get_recorded_lines(&mut db, &payload.topics, recorded).await?
    };
    save(&argos_pool, &payload.name, &payload.source, &lines).await
}

fn check_name(name: &str) -> Result<&str, ScyllaError> {
    let name = name.trim();
    if name.is_empty() {
        return Err(bad_request("A saved graph needs a name"));
    }
    Ok(name)
}

async fn save(
    argos_pool: &ArgosPoolHandle,
    name: &str,
    source: &str,
    lines: &[LineToSave],
) -> Result<Json<PublicSavedGraph>, ScyllaError> {
    let name = check_name(name)?;
    if lines.is_empty() {
        return Err(bad_request("There are no points to save"));
    }
    // sorting them here would save something other than what was sent
    if let Some(line) = lines.iter().find(|line| !line.points.is_in_time_order()) {
        return Err(bad_request(format!(
            "{}'s points are not in time order",
            line.topic
        )));
    }
    let mut db = argos_pool.get().await?;
    let saved = saved_graph_service::add_saved_graph(&mut db, name, source, lines).await?;

    Ok(Json::from(PublicSavedGraph::from(saved)))
}

/// delete a saved graph given its id
pub async fn delete_saved_graph(
    Extension(argos_pool): Extension<ArgosPoolHandle>,
    Path(graph_id): Path<i32>,
) -> Result<Json<String>, ScyllaError> {
    let mut db = argos_pool.get().await?;
    if !saved_graph_service::delete_saved_graph(&mut db, graph_id).await? {
        return Err(ScyllaError::EmptyResult);
    }

    Ok(Json::from("Saved graph deleted!".to_owned()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::transformers::saved_graph_transformer::{SavedGraphFileGraph, SavedGraphFileSeries};

    #[test]
    fn a_window_reads_its_times_and_lines() {
        assert_eq!(
            "1766000000000.25:1766000060000:3,14".parse(),
            Ok(Window {
                from_ms: 1_766_000_000_000.25,
                to_ms: 1_766_000_060_000.0,
                line_ids: vec![3, 14]
            })
        );
    }

    #[test]
    fn a_window_that_is_malformed_backwards_or_endless_is_refused() {
        for text in [
            "", "1:2", "1:2:", "1:2:x", "a:2:3", "2:2:3", "3:2:3", "1:inf:3", "NaN:2:3",
        ] {
            assert!(text.parse::<Window>().is_err(), "{text} was accepted");
        }
    }

    /// Answers with no argos database, so only the checks made before it can
    async fn status<T>(answer: impl Future<Output = Result<T, ScyllaError>>) -> StatusCode {
        match answer.await {
            Err(ScyllaError::HttpError(status, _)) => status,
            Err(_) => StatusCode::INTERNAL_SERVER_ERROR,
            Ok(_) => StatusCode::OK,
        }
    }

    async fn import(name: &str, version: u32, points: Vec<(f64, f64)>) -> StatusCode {
        status(import_saved_graph(
            Extension(ArgosPoolHandle::default()),
            Ok(Json(SavedGraphFile {
                name: name.to_owned(),
                graph: SavedGraphFileGraph {
                    version,
                    source: "Run #3".to_owned(),
                    series: vec![SavedGraphFileSeries {
                        topic: "Speed".to_owned(),
                        unit: "m/s".to_owned(),
                        lines: vec![points],
                    }],
                },
            })),
        ))
        .await
    }

    #[tokio::test]
    async fn a_file_that_cannot_be_kept_as_sent_is_refused_before_the_database() {
        let points = vec![(1.0, 2.0), (1.0, 3.0), (4.0, 1.0)];
        assert_eq!(
            import("Accel", 1, points.clone()).await,
            StatusCode::SERVICE_UNAVAILABLE
        );

        assert_eq!(
            import(" ", 1, points.clone()).await,
            StatusCode::BAD_REQUEST
        );
        assert_eq!(import("Accel", 2, points).await, StatusCode::BAD_REQUEST);
        assert_eq!(import("Accel", 1, vec![]).await, StatusCode::BAD_REQUEST);
        assert_eq!(
            import("Accel", 1, vec![(2.0, 1.0), (1.0, 1.0)]).await,
            StatusCode::BAD_REQUEST
        );
    }

    #[tokio::test]
    async fn a_file_of_something_else_is_refused_by_name() {
        for body in [r#"{"name":"Pack","topicNames":["a"]}"#, "not json"] {
            let request = axum::http::Request::put("/")
                .header(header::CONTENT_TYPE, "application/json")
                .body(axum::body::Body::from(body))
                .unwrap();
            let file = <Json<SavedGraphFile> as axum::extract::FromRequest<()>>::from_request(
                request,
                &(),
            )
            .await;

            let refused = import_saved_graph(Extension(ArgosPoolHandle::default()), file).await;

            assert!(
                matches!(refused, Err(ScyllaError::HttpError(StatusCode::BAD_REQUEST, reason))
                    if reason == "That file is not an exported saved graph")
            );
        }
    }

    #[tokio::test]
    async fn a_view_needs_a_sensible_width() {
        for (columns, expected) in [
            (0, StatusCode::BAD_REQUEST),
            (MAX_COLUMNS + 1, StatusCode::BAD_REQUEST),
            (1_000, StatusCode::SERVICE_UNAVAILABLE),
        ] {
            let query = ViewQuery {
                columns,
                window: vec!["1:2:3".to_owned()],
            };
            assert_eq!(
                status(view_saved_lines(
                    Extension(ArgosPoolHandle::default()),
                    Query(query)
                ))
                .await,
                expected
            );
        }
    }
}
