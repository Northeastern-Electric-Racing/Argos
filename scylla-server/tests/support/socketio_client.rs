//! A minimal Socket.IO client for end-to-end tests against scylla-server: engine.io v4 over a
//! plain websocket, connecting with a `clientId` query parameter the way angular-client does.
//! It only joins the default namespace, answers pings, and reads events; nothing else.
#![allow(dead_code)] // each test file uses only part of it

use std::net::SocketAddr;

use futures_util::{SinkExt, StreamExt};
use serde_json::Value;
use tokio::net::TcpStream;
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, connect_async, tungstenite::Message};

pub struct TestSocket {
    ws: WebSocketStream<MaybeTlsStream<TcpStream>>,
}

impl TestSocket {
    /// Connects to the default namespace as `client_id`, returning once the server has acked it.
    pub async fn connect(addr: SocketAddr, client_id: &str) -> Self {
        let url = format!("ws://{addr}/socket.io/?EIO=4&transport=websocket&clientId={client_id}");
        let (ws, _) = connect_async(url).await.expect("websocket should connect");
        let mut socket = Self { ws };
        // engine.io OPEN, then join "/" and wait for its CONNECT ack
        socket
            .next_frame_where(|frame| frame.starts_with('0'))
            .await;
        socket.send("40").await;
        socket
            .next_frame_where(|frame| frame.starts_with("40"))
            .await;
        socket
    }

    /// Waits for the next `event`, returning its first argument and skipping every other event.
    /// Panics if the connection closes; wrap it in a timeout.
    pub async fn next_event(&mut self, event: &str) -> Value {
        loop {
            let frame = self.next_frame_where(|frame| frame.starts_with("42")).await;
            let Ok(Value::Array(mut parts)) = serde_json::from_str::<Value>(&frame[2..]) else {
                continue;
            };
            if parts.first().and_then(Value::as_str) == Some(event) && parts.len() > 1 {
                return parts.swap_remove(1);
            }
        }
    }

    /// Waits for the first event of any kind. socketioxide marks a socket connected only after it
    /// sends the CONNECT ack, and emits to it fail until then, so an event arriving means the
    /// server can deliver to this socket. scylla-server broadcasts metadata every 500 ms.
    pub async fn wait_until_delivering(&mut self) {
        self.next_frame_where(|frame| frame.starts_with("42")).await;
    }

    /// Closes the connection, as a page reload or a dropped connection would.
    pub async fn close(mut self) {
        let _ = self.ws.close(None).await;
    }

    async fn send(&mut self, frame: &str) {
        self.ws
            .send(Message::Text(frame.into()))
            .await
            .expect("websocket should send");
    }

    /// Reads text frames until one matches, answering the server's pings on the way.
    async fn next_frame_where(&mut self, matches: impl Fn(&str) -> bool) -> String {
        loop {
            match self.ws.next().await {
                Some(Ok(Message::Text(text))) => {
                    let frame = text.as_str();
                    if frame == "2" {
                        self.send("3").await;
                    } else if matches(frame) {
                        return frame.to_owned();
                    }
                }
                Some(Ok(_)) => {}
                other => panic!("socket closed while waiting for a frame: {other:?}"),
            }
        }
    }
}
