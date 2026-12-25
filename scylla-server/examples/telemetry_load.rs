use std::{path::PathBuf, time::Duration};

use clap::Parser;
use protobuf::Message;
use scylla_server::proto::serverdata::ServerData;

const TICK: Duration = Duration::from_millis(10);

/// Publishes made-up datapoints at a steady rate, for `bench/metadata.mts live` to count in the car database
#[derive(Parser, Debug)]
struct Args {
    /// Zenoh conf file
    #[arg(long)]
    zenoh_conf: PathBuf,

    /// The topic they are all published on
    #[arg(long)]
    topic: String,

    /// Datapoints a second, a multiple of 100
    #[arg(long, default_value = "10000")]
    rate: u64,

    #[arg(long, default_value = "20")]
    seconds: u64,
}

#[tokio::main]
async fn main() {
    let args = Args::parse();
    let session =
        zenoh::open(zenoh::Config::from_file(&args.zenoh_conf).expect("Could not read Zenoh conf"))
            .await
            .expect("Could not open Zenoh session");
    // the session takes a moment to learn that scylla subscribes
    tokio::time::sleep(Duration::from_secs(1)).await;

    let start_us = chrono::Utc::now().timestamp_micros().cast_unsigned();
    let mut ticker = tokio::time::interval(TICK);
    let count = args.rate * args.seconds;
    let per_tick = args.rate * TICK.as_millis() as u64 / 1000;
    for n in 0..count {
        if n % per_tick == 0 {
            ticker.tick().await;
        }
        let datapoint = ServerData {
            unit: "count".to_owned(),
            values: vec![n as f32],
            time_us: start_us + n,
            ..ServerData::default()
        };
        let payload = datapoint
            .write_to_bytes()
            .expect("ServerData always encodes");
        session
            .put(&args.topic, payload)
            .await
            .expect("Could not publish");
    }
    session.close().await.expect("Could not close the session");
    println!("{count}");
}
