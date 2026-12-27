use std::{sync::atomic::Ordering, time::Duration};

use diesel_async::pooled_connection::AsyncDieselConnectionManager;
use protobuf::Message;
use scylla_server::{
    ClientData, DataValue, PoolHandle, RUN_ID,
    proto::serverdata::{ServerData, server_data::Data},
    zenoh_processor::{ZenohProcessor, run_zenoh_task},
};
use tokio::sync::{broadcast, mpsc};
use tokio_util::sync::CancellationToken;
use zenoh::Wait;

/// A free local port, which nothing listens on until a test opens a router on it
fn free_port() -> u16 {
    std::net::TcpListener::bind("127.0.0.1:0")
        .unwrap()
        .local_addr()
        .unwrap()
        .port()
}

/// Scylla's conf, as in siren-base/zenoh-scylla.json5: a client retrying its router at `port` forever
fn scylla_conf(port: u16) -> zenoh::Config {
    client_conf(port, -1, false)
}

/// A client of the router at `port`, which tries it for `timeout_ms` (-1 for forever), then gives up if
/// `exit_on_failure`
fn client_conf(port: u16, timeout_ms: i64, exit_on_failure: bool) -> zenoh::Config {
    zenoh::Config::from_json5(&format!(
        r#"{{
            mode: "client",
            connect: {{
                timeout_ms: {{ router: {timeout_ms}, peer: {timeout_ms}, client: {timeout_ms} }},
                endpoints: ["tcp/127.0.0.1:{port}"],
                exit_on_failure: {{ router: {exit_on_failure}, peer: {exit_on_failure}, client: {exit_on_failure} }},
            }},
            scouting: {{ multicast: {{ enabled: false }} }},
        }}"#
    ))
    .unwrap()
}

/// A pool that never connects; these tests don't create runs
fn unused_pool() -> PoolHandle {
    PoolHandle::builder().build_unchecked(AsyncDieselConnectionManager::new("postgres://unused"))
}

// zenoh needs a multi-thread runtime. One worker wouldn't show an open on the processor's own task, as zenoh's
// blocking open uses block_in_place, which hands the worker on; the cancel timeout below is what catches that
#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_zenoh_processor_stops_when_cancelled_while_waiting_for_a_router() {
    let (db_send, _) = broadcast::channel(1);
    let (socket_send, _) = broadcast::channel(1);
    let (_out_send, out_recv) = mpsc::channel(1);
    let token = CancellationToken::new();

    let processor = ZenohProcessor::new(
        db_send,
        socket_send,
        out_recv,
        token.clone(),
        scylla_conf(free_port()),
    );
    let session_open = processor.session_open();
    let task = tokio::spawn(processor.process_zenoh(unused_pool()));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!task.is_finished(), "gave up waiting for a router");
    assert!(!session_open.is_open(), "opened a session without a router");

    token.cancel();
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("did not stop when cancelled")
        .unwrap()
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_zenoh_processor_forwards_data_once_its_router_comes_up() {
    // the router can only come up after the processor starts if its port is picked first, so something else could
    // take the port meanwhile; unlikely, but a failure to open the router below is that
    let port = free_port();
    let (db_send, _db_recv) = broadcast::channel(16);
    let (socket_send, mut socket_recv) = broadcast::channel::<ClientData>(16);
    let (_out_send, out_recv) = mpsc::channel(1);
    let token = CancellationToken::new();
    // a run exists, so the processor doesn't create one
    RUN_ID.store(7, Ordering::Relaxed);

    let processor = ZenohProcessor::new(
        db_send,
        socket_send,
        out_recv,
        token.clone(),
        scylla_conf(port),
    );
    let session_open = processor.session_open();
    let task = tokio::spawn(processor.process_zenoh(unused_pool()));
    tokio::time::sleep(Duration::from_millis(500)).await;

    let router = zenoh::open(
        zenoh::Config::from_json5(&format!(
            r#"{{
                mode: "router",
                listen: {{ endpoints: ["tcp/127.0.0.1:{port}"] }},
                scouting: {{ multicast: {{ enabled: false }} }},
            }}"#
        ))
        .unwrap(),
    )
    .wait()
    .expect("could not open the router, maybe its port was taken");
    let payload = ServerData {
        unit: "V".to_owned(),
        data: Some(Data::ValF(12.5)),
        ..Default::default()
    }
    .write_to_bytes()
    .unwrap();

    // the processor subscribes some time after the router comes up, so publish until it hears
    let received = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            router
                .put("NER_DATA/BMS/Pack/Voltage", payload.clone())
                .wait()
                .unwrap();
            if let Ok(Ok(data)) =
                tokio::time::timeout(Duration::from_millis(200), socket_recv.recv()).await
            {
                return data;
            }
        }
    })
    .await
    .expect("never forwarded the router's data");
    assert_eq!(received.name, "BMS/Pack/Voltage");
    assert_eq!(received.run_id, 7);
    assert_eq!(received.value, DataValue::Float(12.5));
    assert!(session_open.is_open(), "session not marked open");

    token.cancel();
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("did not stop when cancelled")
        .unwrap()
        .unwrap();
    router.close().wait().unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_zenoh_processor_fails_when_it_gives_up_on_its_router() {
    let (db_send, _) = broadcast::channel(1);
    let (socket_send, _) = broadcast::channel(1);
    let (_out_send, out_recv) = mpsc::channel(1);

    let processor = ZenohProcessor::new(
        db_send,
        socket_send,
        out_recv,
        CancellationToken::new(),
        client_conf(free_port(), 200, true),
    );
    let res = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::spawn(processor.process_zenoh(unused_pool())),
    )
    .await
    .expect("never gave up on its router")
    .unwrap();
    assert!(res.is_err(), "opened a session without a router");
}

#[tokio::test]
async fn scylla_keeps_running_when_the_zenoh_task_ends_cleanly() {
    let token = CancellationToken::new();
    run_zenoh_task(async { Ok(()) }, token.clone()).await;
    assert!(!token.is_cancelled(), "shut down after a clean stop");
}

#[tokio::test]
async fn scylla_shuts_down_when_the_zenoh_task_fails() {
    let token = CancellationToken::new();
    run_zenoh_task(async { Err("no router".into()) }, token.clone()).await;
    assert!(token.is_cancelled(), "kept serving without Zenoh");
}

#[tokio::test]
async fn scylla_shuts_down_when_the_zenoh_task_panics() {
    let token = CancellationToken::new();
    run_zenoh_task(
        async { panic!("Could not subscribe to Zenoh") },
        token.clone(),
    )
    .await;
    assert!(token.is_cancelled(), "kept serving without Zenoh");
}
