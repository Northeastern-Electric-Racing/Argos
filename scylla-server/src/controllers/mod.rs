pub mod car_command_controller;
pub mod rule_controller;
pub mod scylla_config_controller;

pub mod data_controller;
pub mod data_type_controller;
pub mod run_controller;
pub mod saved_graph_controller;
pub mod trace_controller;
pub mod track_controller;

pub mod file_insertion_controller;
pub mod video_streamer_controller;

#[derive(Clone)]
pub struct VideoSuffix(pub String);

#[derive(Clone)]
pub struct OutputDirectory(pub String);
