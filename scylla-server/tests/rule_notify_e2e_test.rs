//! End-to-end check of the Rule -> notification path, in-process and without Postgres:
//! add a Rule over REST, feed datapoints into the socket delivery loop, and expect
//! `rule_notify` on a Socket.IO client connected with the same client id.

mod support;

use std::{net::SocketAddr, sync::Arc, time::Duration};

use axum::{
    Router,
    body::Body,
    http::{Request, StatusCode},
};
use scylla_server::{
    ClientData, DataValue, argos_inserter::ArgosInserter,
    controllers::rule_controller::rule_router, rule_structs::RuleManager,
    socket_handler::socket_handler_with_metadata, track_handler::LiveRunHandle,
};
use serde_json::json;
use socketioxide::SocketIo;
use support::socketio_client::TestSocket;
use tokio::sync::broadcast;
use tokio_util::sync::CancellationToken;
use tower::ServiceExt;

const CLIENT_ID: &str = "e2e-client";
const TOPIC: &str = "Test/E2E/Value";
const RULE_ID: &str = "e2e-rule";
const TIMEOUT: Duration = Duration::from_secs(5);

fn datapoint(value: f32) -> ClientData {
    ClientData {
        run_id: -1,
        name: TOPIC.to_owned(),
        unit: String::new(),
        value: DataValue::Float(value),
        timestamp: chrono::Utc::now(),
    }
}

/// The real Rule routes and socket delivery loop, served on an ephemeral port.
struct TestServer {
    addr: SocketAddr,
    app: Router,
    data: broadcast::Sender<ClientData>,
    token: CancellationToken,
}

impl TestServer {
    async fn start() -> Self {
        let token = CancellationToken::new();
        let rules_manager = Arc::new(RuleManager::new());
        let (socket_layer, io) = SocketIo::new_layer();
        let (data, data_recv) = broadcast::channel::<ClientData>(100);
        let (db_send, _db_recv) = broadcast::channel::<ClientData>(100);
        tokio::spawn(socket_handler_with_metadata(
            token.clone(),
            data_recv,
            rules_manager.clone(),
            ArgosInserter::new(db_send),
            LiveRunHandle::default(),
            io.clone(),
        ));
        // the handler registers the "/" namespace (and its clientId mapping) once it starts;
        // a client connecting before that is refused with "Invalid namespace"
        tokio::time::timeout(TIMEOUT, async {
            while io.of("/").is_none() {
                tokio::time::sleep(Duration::from_millis(1)).await;
            }
        })
        .await
        .expect("socket handler never registered the / namespace");

        let app = rule_router::<()>(rules_manager).layer(socket_layer);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let serve_app = app.clone();
        let serve_token = token.clone();
        tokio::spawn(async move {
            axum::serve(listener, serve_app)
                .with_graceful_shutdown(async move { serve_token.cancelled().await })
                .await
                .unwrap();
        });
        Self {
            addr,
            app,
            data,
            token,
        }
    }

    /// Adds a Rule through the real route table, as `client_id`.
    async fn add_rule(&self, client_id: &str, rule: serde_json::Value) -> StatusCode {
        let request = Request::builder()
            .method("PUT")
            .uri("/rules/add")
            .header("x-client-id", client_id)
            .header("content-type", "application/json")
            .body(Body::from(rule.to_string()))
            .unwrap();
        self.app.clone().oneshot(request).await.unwrap().status()
    }
}

impl Drop for TestServer {
    fn drop(&mut self) {
        self.token.cancel();
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn rule_added_over_rest_notifies_its_socket_client() {
    let server = TestServer::start().await;
    let mut socket = TestSocket::connect(server.addr, CLIENT_ID).await;
    tokio::time::timeout(TIMEOUT, socket.wait_until_delivering())
        .await
        .expect("server never delivered to the socket");

    let status = server
        .add_rule(
            CLIENT_ID,
            json!({ "id": RULE_ID, "topic": TOPIC, "debounce_time": 0, "expr": "value > 10" }),
        )
        .await;
    assert!(status.is_success(), "add rule failed: {status}");

    // a non-matching datapoint first, so a Rule that always fires is caught too
    server.data.send(datapoint(5.0)).unwrap();
    server.data.send(datapoint(42.0)).unwrap();

    let notification = tokio::time::timeout(TIMEOUT, socket.next_event("rule_notify"))
        .await
        .expect("no rule_notify within timeout");
    assert_eq!(notification["id"], RULE_ID);
    assert_eq!(notification["topic"], TOPIC);
    assert_eq!(notification["value"], json!(42.0));

    socket.close().await;
}
