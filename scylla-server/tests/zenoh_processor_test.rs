use std::{sync::atomic::Ordering, time::Duration};

use diesel_async::pooled_connection::AsyncDieselConnectionManager;
use protobuf::Message;
use scylla_server::{
    ClientData, PoolHandle, RUN_ID, SirenSendable,
    proto::{command_data::CommandData, serverdata::ServerData},
    zenoh_processor::ZenohProcessor,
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
    zenoh::Config::from_json5(&format!(
        r#"{{
            mode: "client",
            connect: {{
                timeout_ms: {{ router: -1, peer: -1, client: -1 }},
                endpoints: ["tcp/127.0.0.1:{port}"],
                exit_on_failure: {{ router: false, peer: false, client: false }},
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

// zenoh needs a multi-thread runtime; one worker shows the processor never blocks it while connecting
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
    let task = tokio::spawn(processor.process_zenoh(unused_pool()));
    tokio::time::sleep(Duration::from_millis(500)).await;
    assert!(!task.is_finished(), "gave up waiting for a router");

    token.cancel();
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("did not stop when cancelled")
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 1)]
async fn the_zenoh_processor_drops_commands_while_waiting_for_a_router() {
    let (db_send, _) = broadcast::channel(1);
    let (socket_send, _) = broadcast::channel(1);
    let (out_send, out_recv) = mpsc::channel(1);
    let token = CancellationToken::new();

    let processor = ZenohProcessor::new(
        db_send,
        socket_send,
        out_recv,
        token.clone(),
        scylla_conf(free_port()),
    );
    let task = tokio::spawn(processor.process_zenoh(unused_pool()));

    // more commands than the queue holds, so sending them only finishes if they are dropped
    tokio::time::timeout(Duration::from_secs(5), async {
        for _ in 0..3 {
            out_send
                .send(SirenSendable {
                    command_data: CommandData::new(),
                    topic: "Calypso/Bidir/Command/fan".to_owned(),
                })
                .await
                .unwrap();
        }
    })
    .await
    .expect("commands queued up while waiting for a router");

    token.cancel();
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("did not stop when cancelled")
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_zenoh_processor_forwards_data_once_its_router_comes_up() {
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
    .unwrap();
    let payload = ServerData {
        unit: "V".to_owned(),
        values: vec![12.5],
        ..Default::default()
    }
    .write_to_bytes()
    .unwrap();

    // the processor subscribes some time after the router comes up, so publish until it hears
    let received = tokio::time::timeout(Duration::from_secs(20), async {
        loop {
            router
                .put("BMS/Pack/Voltage", payload.clone())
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
    assert_eq!(received.values, [12.5]);

    token.cancel();
    tokio::time::timeout(Duration::from_secs(5), task)
        .await
        .expect("did not stop when cancelled")
        .unwrap();
    router.close().wait().unwrap();
}
