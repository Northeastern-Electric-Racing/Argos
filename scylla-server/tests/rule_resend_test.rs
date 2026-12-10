//! Over a real Socket.IO connection: Rule notifications fired while a client was away are
//! delivered when it reconnects, in the order they fired, carrying the time they fired.

mod common;

use std::{net::SocketAddr, sync::Arc, time::Duration};

use chrono::{DateTime, TimeZone, Utc};
use common::TestSocket;
use scylla_server::{
    ClientData,
    argos_inserter::ArgosInserter,
    rule_structs::{ClientId, Rule, RuleId, RuleManager, Topic},
    socket_handler::socket_handler_with_metadata,
};
use socketioxide::SocketIo;
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;

const TIMEOUT: Duration = Duration::from_secs(5);
const CLIENT_ID: &str = "resend-client";

struct TestServer {
    addr: SocketAddr,
    io: SocketIo,
    data: broadcast::Sender<ClientData>,
    token: CancellationToken,
}

impl TestServer {
    /// The real socket delivery loop, with `CLIENT_ID` subscribed to one Rule per topic.
    async fn start(topics: &[&str]) -> Self {
        let token = CancellationToken::new();
        let rules_manager = Arc::new(RuleManager::new());
        for topic in topics {
            rules_manager
                .add_rule(
                    ClientId(CLIENT_ID.to_owned()),
                    Rule::new(
                        RuleId(format!("rule-{topic}")),
                        Topic((*topic).to_owned()),
                        Duration::from_secs(0),
                        "a > 10".to_owned(),
                    ),
                )
                .await
                .expect("rule should be added");
        }
        let (socket_layer, io) = SocketIo::new_layer();
        let (data, data_recv) = broadcast::channel::<ClientData>(100);
        let (db_send, _db_recv) = broadcast::channel::<ClientData>(100);
        tokio::spawn(socket_handler_with_metadata(
            token.clone(),
            data_recv,
            rules_manager,
            ArgosInserter::new(db_send),
            io.clone(),
        ));
        wait_for("the / namespace", || io.of("/").is_some()).await;

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let serve_token = token.clone();
        tokio::spawn(async move {
            axum::serve(listener, axum::Router::new().layer(socket_layer))
                .with_graceful_shutdown(async move { serve_token.cancelled().await })
                .await
                .unwrap();
        });
        Self {
            addr,
            io,
            data,
            token,
        }
    }

    async fn connect(&self) -> TestSocket {
        let mut socket = TestSocket::connect(self.addr, CLIENT_ID).await;
        tokio::time::timeout(TIMEOUT, socket.wait_until_delivering())
            .await
            .expect("server never delivered to the socket");
        socket
    }

    /// Closes the socket, as a page reload would, and waits until the server has dropped it.
    async fn disconnect(&self, socket: TestSocket) {
        socket.close().await;
        wait_for("the server to drop the socket", || {
            self.io.sockets().is_empty()
        })
        .await;
    }

    fn fire(&self, topic: &str, time: DateTime<Utc>) {
        self.data
            .send(ClientData {
                run_id: -1,
                name: topic.to_owned(),
                unit: String::new(),
                values: vec![42.0],
                timestamp: time,
            })
            .unwrap();
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.token.cancel();
    }
}

async fn wait_for(what: &str, done: impl Fn() -> bool) {
    tokio::time::timeout(TIMEOUT, async {
        while !done() {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
    })
    .await
    .unwrap_or_else(|_| panic!("timed out waiting for {what}"));
}

fn at(second: u32) -> DateTime<Utc> {
    Utc.with_ymd_and_hms(2026, 12, 10, 12, 0, second).unwrap()
}

async fn next_notification(socket: &mut TestSocket) -> (String, DateTime<Utc>) {
    let notification = tokio::time::timeout(TIMEOUT, socket.next_event("rule_notify"))
        .await
        .expect("no rule_notify within timeout");
    let time = notification["time"]
        .as_str()
        .and_then(|time| DateTime::parse_from_rfc3339(time).ok())
        .expect("notification should carry its time")
        .with_timezone(&Utc);
    (
        notification["id"].as_str().unwrap_or_default().to_owned(),
        time,
    )
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn notifications_fired_while_away_arrive_in_order_on_reconnect() {
    let (first, second) = ("Test/Resend/First", "Test/Resend/Second");
    let server = TestServer::start(&[first, second]).await;

    let socket = server.connect().await;
    server.disconnect(socket).await;

    server.fire(first, at(1));
    server.fire(second, at(2));
    tokio::time::sleep(Duration::from_millis(100)).await;

    let mut socket = server.connect().await;
    assert_eq!(
        next_notification(&mut socket).await,
        (format!("rule-{first}"), at(1))
    );
    assert_eq!(
        next_notification(&mut socket).await,
        (format!("rule-{second}"), at(2))
    );
    socket.close().await;
}
