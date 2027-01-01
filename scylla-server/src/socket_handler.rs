use chrono::Utc;
use regex::Regex;
use ringbuffer::{AllocRingBuffer, RingBuffer};
use rustc_hash::{FxHashMap, FxHashSet};
use serde::Serialize;
use socketioxide::SocketIo;
use socketioxide::adapter::Adapter;
use socketioxide::extract::SocketRef;
use socketioxide::handler::{ConnectHandler, FromConnectParts, Value};
use socketioxide::socket::{Sid, Socket};
use std::convert::Infallible;
use std::sync::Arc;
use std::{
    sync::atomic::Ordering,
    time::{Duration, Instant},
};
use tokio::sync::{RwLock, broadcast};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, trace, warn};

use crate::argos_inserter::ArgosInserter;
use crate::metadata_structs::{
    DATA_SOCKET_KEY, FAULT_BINS, FAULT_MIN_REG_GAP, FAULT_SOCKET_KEY, FaultData,
    METADATA_SOCKET_KEY, Node, PlacedFault, TIMER_SOCKET_KEY, TIMERS_TOPICS, TimerData,
    TotalTimerData, map_dti_flt,
};
use crate::rule_structs::{CLIENT_GRACE_PERIOD, ClientGrace, RULE_SOCKET_KEY, RuleManager};
use crate::socket_subscriptions::{SubscribesTopics, Subscriptions};
use crate::track_handler::{LiveRun, LiveRunHandle};

/// How often the delivery loop checks which subscribed clients are without a socket.
const CLIENT_GRACE_SWEEP_INTERVAL: Duration = Duration::from_secs(5);
use crate::{ClientData, DataValue, SOCKET_DISCARD_PERCENT};

pub async fn socket_handler(
    cancel_token: CancellationToken,
    mut data_channel: broadcast::Receiver<ClientData>,
    io: SocketIo,
) {
    info!(task = "socket_handler", "starting");
    let mut upload_counter = 0u8;
    let mut heartbeat = tokio::time::interval(Duration::from_secs(30));
    let mut iter_count: u64 = 0;
    let mut msgs_since_hb: u64 = 0;
    loop {
        iter_count = iter_count.wrapping_add(1);
        tokio::select! {
            () = cancel_token.cancelled() => {
                debug!("Shutting down socket handler!");
                break;
            },
            res = data_channel.recv() => {
                match res {
                    Ok(data) => {
                        msgs_since_hb += 1;
                        send_socket_msg(&data, &mut upload_counter, &io, DATA_SOCKET_KEY).await;
                    }
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        warn!("Socket handler lagged behind, skipped {} messages!", n);
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        debug!("Socket data channel closed, shutting down socket handler!");
                        break;
                    }
                }
            }
            _ = heartbeat.tick() => {
                info!(
                    task = "socket_handler",
                    iter = iter_count,
                    data_channel_len = data_channel.len(),
                    msgs_in_window = msgs_since_hb,
                    "heartbeat"
                );
                msgs_since_hb = 0;
            }
        }
    }
}

struct SocketClientId(String);

/**
 * Extracts a client ID from the query string of the socket connection, and uses that as the client ID for rule notifications.
 * This allows clients to persist their identity across reconnects by including the same clientId in the
 *
 * Based on the documentation page and example from socketioxide: <https://docs.rs/socketioxide/latest/socketioxide/extract/index.html>
 */
impl<A: Adapter> FromConnectParts<A> for SocketClientId {
    type Error = Infallible;

    fn from_connect_parts(s: &Arc<Socket<A>>, _: &Option<Value>) -> Result<Self, Self::Error> {
        // Use query-string identity to persist client identity across reconnects.
        let client_id = s
            .req_parts()
            .uri
            .query()
            .and_then(|query| {
                query.split('&').find_map(|pair| {
                    let mut parts = pair.splitn(2, '=');
                    match (parts.next(), parts.next()) {
                        (Some("clientId"), Some(value)) if !value.is_empty() => Some(value),
                        _ => None,
                    }
                })
            })
            .unwrap_or_default();

        Ok(SocketClientId(client_id.to_string()))
    }
}

/// Cadence at which `Argos/Message_Rate` is recomputed and emitted.
const MESSAGE_RATE_INTERVAL: Duration = Duration::from_millis(500);

///
/// # Panics
/// Panics if Regex is invalid
pub async fn socket_handler_with_metadata(
    cancel_token: CancellationToken,
    mut data_channel: broadcast::Receiver<ClientData>,
    rules_manager: Arc<RuleManager>,
    argos_inserter: ArgosInserter,
    LiveRunHandle(live_run): LiveRunHandle,
    io: SocketIo,
) {
    info!(task = "socket_handler_with_metadata", "starting");
    let mut upload_counter = 0u8;

    // BEGIN METADATA

    // INTERVAL TIMERS for periodic things to be sent
    let mut view_interval = tokio::time::interval(Duration::from_millis(500));
    let mut timers_interval = tokio::time::interval(Duration::from_secs(1));
    let mut recent_faults_interval = tokio::time::interval(Duration::from_secs(1));
    let mut message_rate_interval = tokio::time::interval(MESSAGE_RATE_INTERVAL);

    // init timers
    let mut timer_map: FxHashMap<String, TimerData> = FxHashMap::default();
    for item in TIMERS_TOPICS {
        timer_map.insert(
            item.to_string(),
            TimerData {
                topic: item,
                last_change: chrono::offset::Utc::now(), // ensure that UTC offset is now
                last_value: -1.0f32, // create a value that isn't possibly in the range of statuses
                total_time_per_value_map: FxHashMap::default(),
            },
        );
    }

    let (fault_regex_mpu, fault_regex_bms, fault_regex_charger) = fault_regexes();
    let mut fault_ringbuffer = AllocRingBuffer::<FaultData>::new(100);

    // END METADATA

    // BEGIN rules
    // a map of client_ids to their respective socket IDs for identifying where notifications go;
    // written only by the handlers attach_namespace attaches
    let client_socket_map: Arc<RwLock<FxHashMap<String, Sid>>> =
        Arc::new(RwLock::new(FxHashMap::default()));
    let subscriptions = Arc::new(Subscriptions::default());
    attach_namespace(&io, subscriptions.clone(), client_socket_map.clone());

    let mut msg_cnt = 0u64;
    let mut last_instant = tokio::time::Instant::now();

    let mut heartbeat = tokio::time::interval(Duration::from_secs(30));
    let mut iter_count: u64 = 0;
    let mut msgs_since_hb: u64 = 0;

    let mut client_grace = ClientGrace::new(CLIENT_GRACE_PERIOD);
    let mut client_grace_interval = tokio::time::interval(CLIENT_GRACE_SWEEP_INTERVAL);

    loop {
        iter_count = iter_count.wrapping_add(1);
        tokio::select! {
            () = cancel_token.cancelled() => {
                debug!("Shutting down socket handler!");
                break;
            },
            res = data_channel.recv() => {
                match res {
                    Ok(data) => {
                        msg_cnt += 1;
                        msgs_since_hb += 1;
                        // DIAGNOSTIC PROBE (disabled): sample 1/500 messages to localize lag --
                        // emit() duration vs data age at emit. Re-enable when isolating socket
                        // vs upstream latency.
                        // let sample = msg_cnt % 500 == 0;
                        // let age_ms = sample.then(|| (Utc::now() - data.timestamp).num_milliseconds());
                        // let emit_start = sample.then(tokio::time::Instant::now);
                        if keep_message(&mut upload_counter)
                            && let Err(err) = subscriptions.emit_data(&io, &data).await
                        {
                            log_broadcast_err(&err);
                        }
                        // if let (Some(age), Some(start)) = (age_ms, emit_start) {
                        //     debug!(
                        //         "emit sample: io.emit() took {:?}; data was {} ms old when emitted (sockets: {})",
                        //         start.elapsed(),
                        //         age,
                        //         io.sockets().len()
                        //     );
                        // }
                        handle_socket_msg(&data, Instant::now(), &fault_regex_mpu, &fault_regex_bms, &fault_regex_charger, &mut timer_map, &mut fault_ringbuffer);
                        handle_rule_processing(&data, &rules_manager, &client_socket_map, &io).await;
                    }
                    Err(broadcast::error::RecvError::Lagged(n)) => {
                        warn!("Socket handler lagged behind, skipped {} messages!", n);
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        debug!("Socket data channel closed, shutting down socket handler!");
                        break;
                    }
                }
            }
            _ = client_grace_interval.tick() => {
                expire_disconnected_clients(&mut client_grace, &rules_manager, &client_socket_map).await;
            }
            _ = heartbeat.tick() => {
                info!(
                    task = "socket_handler_with_metadata",
                    iter = iter_count,
                    data_channel_len = data_channel.len(),
                    msgs_in_window = msgs_since_hb,
                    "heartbeat"
                );
                msgs_since_hb = 0;
            }
            _ = recent_faults_interval.tick() => {
                expire_quiet_faults(&mut fault_ringbuffer, Instant::now());
                let faults = place_faults(&fault_ringbuffer, &*live_run.lock().await);
                send_socket_msg(
                    &faults,
                    &mut upload_counter,
                        &io,
                        FAULT_SOCKET_KEY,
                ).await;
            },
            _ = timers_interval.tick() => {
                trace!("Sending Timers Intervals!");
                for item in timer_map.values() {
                    send_socket_msg(item, &mut upload_counter, &io, TIMER_SOCKET_KEY).await;
                }
            },
            _ = view_interval.tick() => {
                    trace!("Updating viewership data!");
                    let sockets_cnt = i32::try_from(io.sockets().len()).unwrap_or(i32::MAX);
                    let item = ClientData {
                        name: "Argos/Viewers".to_string(),
                        unit: String::new(),
                        run_id: crate::RUN_ID.load(Ordering::Relaxed),
                        timestamp: chrono::offset::Utc::now(),
                        value: DataValue::Int(sockets_cnt)
                    };
                    send_socket_msg(
                        &item,
                        &mut upload_counter,
                        &io,
                        METADATA_SOCKET_KEY,
                    ).await;
            },
            _ = message_rate_interval.tick() => {
                let rate = (msg_cnt as f32 / (tokio::time::Instant::now() - last_instant).as_millis() as f32) * 1000f32;
                debug!("Updating message rate to be {} msg/sec", rate);
                let item = ClientData {
                    name: "Argos/Message_Rate".to_string(),
                    unit: String::new(),
                    run_id: crate::RUN_ID.load(Ordering::Relaxed),
                    timestamp: chrono::offset::Utc::now(),
                    value: DataValue::Float(rate)
                };
                send_socket_msg(
                        &item,
                        &mut upload_counter,
                        &io,
                        METADATA_SOCKET_KEY,
                    ).await;
                // persist the same rate to the DB under a separate topic so it
                // shows up in /datatypes and the Data table without affecting
                // the existing Argos/Message_Rate Socket.io stream
                argos_inserter.insert(ClientData {
                    name: "Argos/Message".to_string(),
                    unit: String::new(),
                    run_id: crate::RUN_ID.load(Ordering::Relaxed),
                    timestamp: chrono::offset::Utc::now(),
                    value: DataValue::Float(rate),
                });
                msg_cnt = 0;
                last_instant = tokio::time::Instant::now();
            }
        }
    }
}

/// Removes the subscriptions of clients that have been without a socket for the grace period.
async fn expire_disconnected_clients(
    client_grace: &mut ClientGrace,
    rule_manager: &Arc<RuleManager>,
    client_socket_map: &Arc<RwLock<FxHashMap<String, Sid>>>,
) {
    let subscribed = rule_manager.get_all_clients().await;
    // copy who is connected and drop the read lock before deleting anything
    let connected: FxHashSet<String> = client_socket_map.read().await.keys().cloned().collect();
    let expired = client_grace.sweep(
        &subscribed,
        |client| connected.contains(&client.0),
        tokio::time::Instant::now(),
    );
    for client in expired {
        info!(
            "Client {} disconnected for over {:?}, removing its Rule subscriptions",
            client, CLIENT_GRACE_PERIOD
        );
        let _ = rule_manager.delete_client(client).await;
    }
}

/// Attaches the `/` namespace's connect middleware and connect handler: each socket's `clientId`
/// is mapped to it in `client_socket_map`, and its `data` delivery goes through `subscriptions`.
///
/// `set_subscriptions` is registered in connect middleware, which socketioxide awaits before it
/// acks the connection, so a list the client sends as soon as it is acked finds its handler. The
/// socket is counted only from the connect handler: socketioxide accepts the socket after
/// middleware returns, and drops one whose transport closes before that without running its
/// disconnect handler.
pub(crate) fn attach_namespace(
    io: &SocketIo,
    subscriptions: Arc<Subscriptions>,
    client_socket_map: Arc<RwLock<FxHashMap<String, Sid>>>,
) {
    let mw_subscriptions = subscriptions.clone();
    let register_subscriptions =
        move |socket: SocketRef, SocketClientId(client_id): SocketClientId| {
            let subscriptions = mw_subscriptions.clone();
            let socket_map = client_socket_map.clone();
            async move {
                // Attached before the socket is mapped or started, so once it is accepted, whenever it
                // drops, both are undone, even before its connect handler has run.
                let gone_subscriptions = subscriptions.clone();
                let gone_socket_map = socket_map.clone();
                let gone_client_id = client_id.clone();
                socket.on_disconnect(async move |socket: SocketRef| {
                    gone_subscriptions.unregister(&socket);
                    if !gone_client_id.is_empty() {
                        unmap_if_current(
                            &mut *gone_socket_map.write().await,
                            &gone_client_id,
                            socket.id,
                        );
                    }
                });
                if !client_id.is_empty() {
                    debug!(
                        "Establishing client connection with {} on socket_id {}",
                        client_id, socket.id
                    );
                    socket_map.write().await.insert(client_id, socket.id);
                }
                subscriptions.register(&socket);
                Ok::<(), Infallible>(())
            }
        };
    io.ns(
        "/",
        (async move |socket: SocketRef,
                     SubscribesTopics(subscribes): SubscribesTopics,
                     SocketClientId(client_id): SocketClientId| {
            if client_id.is_empty() {
                warn!("Could not extract clientId query parameter, client unauthenticated");
            }
            #[cfg(test)]
            subscriptions.before_start().await;
            subscriptions.start(&socket, !subscribes);
            #[cfg(test)]
            subscriptions.after_start(socket.id);
        })
        .with(register_subscriptions),
    );
}

/// Removes `client_id` from the client map if it still maps to `sid`: a reconnect with the same
/// `clientId` may already have mapped it to its new socket.
fn unmap_if_current(client_socket_map: &mut FxHashMap<String, Sid>, client_id: &str, sid: Sid) {
    if client_socket_map.get(client_id) == Some(&sid) {
        client_socket_map.remove(client_id);
    }
}

/// Handles triggering rules based on a recieved datapoint
async fn handle_rule_processing(
    data: &ClientData,
    rule_manager: &Arc<RuleManager>,
    client_socket_map: &Arc<RwLock<FxHashMap<String, Sid>>>,
    io: &SocketIo,
) {
    for notification in rule_manager.handle_msg(data).await {
        // Copy the sid and drop the read lock before any async work
        let sid_opt = {
            let read_clients = client_socket_map.read().await;
            read_clients.get(&notification.0.0).copied()
        };
        // A client without a socket is reconnecting or away; it keeps its subscriptions until
        // the grace sweep in the delivery loop removes them (see ClientGrace).
        let Some(sid) = sid_opt else {
            warn!(
                "Client {} is not connected, could not deliver notification of {}",
                notification.0, notification.1.topic
            );
            continue;
        };
        debug!(
            "Sending notification of {} to {}",
            notification.1.topic, notification.0
        );
        let Some(socket) = io.get_socket(sid) else {
            warn!(
                "Socket for client {} is gone, could not deliver notification of {}",
                notification.0, notification.1.topic
            );
            continue;
        };
        if let Err(err) = socket.emit(RULE_SOCKET_KEY, &notification.1) {
            warn!(
                "Could not send rule notification to {}, err {}",
                notification.0, err
            );
        } else {
            debug!("Successfully sent notification to {}", notification.0);
        }
    }
}

/// The fault topic regexes, as `(mpu, bms, charger)`; only critical faults, as of 3/31 can JSON
///
/// # Panics
/// Panics if a Regex is invalid
fn fault_regexes() -> (Regex, Regex, Regex) {
    (
        Regex::new(r"MPU\/Fault\/Critical\/(.*)").expect("Could not compile regex!"),
        Regex::new(r"BMS\/Faults\/(.*)").expect("Could not compile regex!"),
        Regex::new(r"Charger\/Box\/F_(.*)").expect("Could not compile regex!"),
    )
}

/// Marks expired every Fault not received for more than [`FAULT_MIN_REG_GAP`] before `now`,
/// so a fault that stops recurring expires without waiting for it to come back.
fn expire_quiet_faults(fault_ringbuffer: &mut AllocRingBuffer<FaultData>, now: Instant) {
    for item in fault_ringbuffer.iter_mut() {
        if !item.expired && now.saturating_duration_since(item.last_received) > FAULT_MIN_REG_GAP {
            item.expired = true;
        }
    }
}

fn place_faults<'a>(
    fault_ringbuffer: &'a AllocRingBuffer<FaultData>,
    live_run: &LiveRun,
) -> Vec<PlacedFault<'a>> {
    fault_ringbuffer
        .iter()
        .map(|fault| PlacedFault {
            fault,
            place: live_run.place_at(fault.occured_at.timestamp_millis() as f64),
        })
        .collect()
}

/// Handles parsing and creating metadata for a newly received socket message,
/// `received_at` being when scylla received it.
fn handle_socket_msg(
    data: &ClientData,
    received_at: Instant,
    fault_regex_mpu: &Regex,
    fault_regex_bms: &Regex,
    fault_regex_charger: &Regex,
    timer_map: &mut FxHashMap<String, TimerData>,
    fault_ringbuffer: &mut AllocRingBuffer<FaultData>,
) {
    // check to see if we fit a timer case, and then act upon it
    // IMPORTANT: assumes a timer is never also a fault
    if let Some(time) = timer_map.get_mut(&data.name) {
        trace!("Triggering timer: {}", data.name);
        let new_val = data.value.as_f32();
        if (time.last_value - new_val).abs() > 0.001 {
            // retrieves previous total time for the last value
            let prev_val = time
                .total_time_per_value_map
                .get_mut(&time.last_value.to_string());
            // create a record of the time the last value started, and record that it has now ended.
            let new_total_val = TotalTimerData {
                start_time: time.last_change,
                end_time: Utc::now(),
            };
            // insert the record, into the total record for the given value
            // (e.g. '0' was on from 10:00 to 10:15, is added to the vec
            // of all the previous)
            if let Some(prev_val) = prev_val {
                let mut new_vec = prev_val.clone();
                new_vec.push(new_total_val);
                time.total_time_per_value_map
                    .insert(time.last_value.to_string(), new_vec);
            } else if time.last_change.timestamp_millis() != 0 {
                let new_vec = vec![new_total_val];
                time.total_time_per_value_map
                    .insert(time.last_value.to_string(), new_vec);
            }

            time.last_value = new_val;
            time.last_change = Utc::now();
        }
        return;
    }

    // Only says that some critical fault is active, which the BMS also sends by name
    if data.name == "BMS/Faults/Critically_Faulted" {
        return;
    }

    // check to see if this is a fault, and return the fault name and node
    // each bring is the logic to get a node, note the difference in DTI
    let (flt_txt, node) = match fault_regex_bms.captures_iter(&data.name).next() {
        Some(mtch) => (mtch.get(1).map_or("", |m| m.as_str()), Node::Bms),
        _ => match fault_regex_charger.captures_iter(&data.name).next() {
            Some(mtch) => (mtch.get(1).map_or("", |m| m.as_str()), Node::Charger),
            _ => match fault_regex_mpu.captures_iter(&data.name).next() {
                Some(mtch) => (mtch.get(1).map_or("", |m| m.as_str()), Node::Mpu),
                _ => {
                    if FAULT_BINS[0] == data.name {
                        // the fault code is an int, but take a float one too rather than drop the fault
                        let code = match data.value {
                            DataValue::Int(i) => usize::try_from(i).unwrap_or(0),
                            DataValue::Float(f) => f as usize,
                        };
                        let Some(flt) = map_dti_flt(code) else {
                            return;
                        };
                        (flt, Node::Dti)
                    } else {
                        return;
                    }
                }
            },
        },
    };

    // fault flags are published continuously as 0 (not faulted) or non-zero (faulted),
    // so only a non-zero value raises or refreshes a fault
    if data.value.as_f32() == 0f32 {
        return;
    }

    // flt_text is the fault text name
    trace!("Matched on {}, {:?}", flt_txt, node);

    // default to sending a new fault
    //fault_ringbuffer is basically json of the most recent error
    let mut should_push = true;
    // iterate through current faults
    for item in fault_ringbuffer.iter_mut() {
        // if a fault of the same type is in the queue, and not expired

        if item.name == flt_txt && node.clone() == item.node && !item.expired {
            // update the last seen metric
            should_push = false;
            // if the time since the last fault is greater than [FAULT_MIN_REG_GAP], mark this fault as expired

            if received_at.saturating_duration_since(item.last_received) > FAULT_MIN_REG_GAP {
                item.expired = true;
                should_push = true;
            } else {
                // otherwise, if the fault isnt expired, ensure we dont create a duplicate fault
                item.last_seen = data.timestamp;
                item.last_received = received_at;
            }
        }
    }
    // send a new fault if no message matches and is not expired
    if should_push {
        fault_ringbuffer.enqueue(FaultData {
            node,
            name: flt_txt.to_string(),
            occured_at: data.timestamp,
            last_seen: data.timestamp,
            expired: false,
            last_received: received_at,
        });
    }
}

/// Sends a message to the socket, printing and IGNORING any error that may occur
/// * `client_data` - The client data to send over the broadcast
/// * `upload_counter` - A rolling 0..100 position used to decide whether to keep this message
/// * `io` - The socket to upload to
/// * `socket_key` - The socket key to send to
async fn send_socket_msg<T>(
    client_data: &T,
    upload_counter: &mut u8,
    io: &SocketIo,
    socket_key: &'static str,
) where
    T: Serialize,
{
    if keep_message(upload_counter)
        && let Err(err) = io
            .emit(
                socket_key,
                &serde_json::to_string(client_data).expect("Could not serialize ClientData"),
            )
            .await
    {
        log_broadcast_err(&err);
    }
}

/// `SOCKET_DISCARD_PERCENT` is the percent of messages to DROP: 0 keeps everything,
/// 100 drops everything. Cycle the counter through 0..100 and keep the message only
/// when its position is at or above the discard threshold, e.g. a value of 25 drops
/// positions 0..24 (~25%) and keeps positions 25..99 (~75%).
fn keep_message(upload_counter: &mut u8) -> bool {
    *upload_counter = upload_counter.wrapping_add(1) % 100;
    let keep = *upload_counter >= SOCKET_DISCARD_PERCENT.load(Ordering::Relaxed);
    if !keep {
        trace!("Discarding message!");
    }
    keep
}

fn log_broadcast_err(err: &socketioxide::BroadcastError) {
    match err {
        socketioxide::BroadcastError::Socket(e) => {
            trace!("Socket: Transmit error: {:?}", e);
        }
        socketioxide::BroadcastError::Serialize(_) => {
            warn!("Socket: Serialize error: {}", err);
        }
        socketioxide::BroadcastError::Adapter(_) => {
            warn!("Socket: Adapter error: {}", err);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        lap_timing::{GeoPoint, GpsFix},
        track_handler::Place,
    };

    #[test]
    fn client_is_unmapped_only_from_its_current_socket() {
        let (old, new) = (Sid::new(), Sid::new());
        let mut map = FxHashMap::default();
        map.insert("client".to_string(), new);
        unmap_if_current(&mut map, "client", old); // the old socket's late disconnect
        assert_eq!(map.get("client"), Some(&new));
        unmap_if_current(&mut map, "client", new);
        assert!(map.is_empty());
    }

    /// Feeds one message on `topic` through `handle_socket_msg` with the
    /// production fault regexes, updating the fault feed `ring`.
    fn feed_fault(
        ring: &mut AllocRingBuffer<FaultData>,
        topic: &str,
        value: f32,
        timestamp: chrono::DateTime<Utc>,
    ) {
        let data = ClientData {
            run_id: 0,
            name: topic.to_string(),
            unit: String::new(),
            value: DataValue::Float(value),
            timestamp,
        };
        handle_socket_msg(
            &data,
            Instant::now(),
            &Regex::new(r"MPU\/Fault\/Critical\/(.*)").unwrap(),
            &Regex::new(r"BMS\/Faults\/(.*)").unwrap(),
            &Regex::new(r"Charger\/Box\/F_(.*)").unwrap(),
            &mut FxHashMap::default(),
            ring,
        );
    }

    const FAULT_TOPICS: [(&str, &str, Node); 3] = [
        (
            "BMS/Faults/Critical/Cell_Voltage_Low",
            "Critical/Cell_Voltage_Low",
            Node::Bms,
        ),
        ("Charger/Box/F_OverTemp", "OverTemp", Node::Charger),
        ("MPU/Fault/Critical/Some_Fault", "Some_Fault", Node::Mpu),
    ];

    #[test]
    fn zero_value_on_a_fault_topic_raises_no_fault() {
        for (topic, _, _) in FAULT_TOPICS {
            let mut ring = AllocRingBuffer::<FaultData>::new(100);
            feed_fault(&mut ring, topic, 0.0, Utc::now());
            assert!(ring.is_empty(), "{topic} with value 0 raised a fault");
        }
    }

    #[test]
    fn non_zero_value_on_a_fault_topic_raises_a_fault() {
        for (topic, name, node) in FAULT_TOPICS {
            let mut ring = AllocRingBuffer::<FaultData>::new(100);
            feed_fault(&mut ring, topic, 1.0, Utc::now());
            let faults = ring.to_vec();
            assert_eq!(faults.len(), 1, "{topic} with value 1 raised no fault");
            assert_eq!(faults[0].name, name);
            assert_eq!(faults[0].node, node);
            assert!(!faults[0].expired);
        }
    }

    #[test]
    fn zero_value_does_not_refresh_an_existing_fault() {
        for (topic, _, _) in FAULT_TOPICS {
            let mut ring = AllocRingBuffer::<FaultData>::new(100);
            let raised = Utc::now();
            feed_fault(&mut ring, topic, 1.0, raised);
            feed_fault(
                &mut ring,
                topic,
                0.0,
                raised + chrono::TimeDelta::seconds(1),
            );
            let faults = ring.to_vec();
            assert_eq!(faults.len(), 1);
            assert_eq!(
                faults[0].last_seen, raised,
                "{topic} value 0 refreshed last_seen"
            );
        }
    }

    #[test]
    fn dti_fault_code_zero_is_no_fault_and_non_zero_is_mapped() {
        let mut ring = AllocRingBuffer::<FaultData>::new(100);
        feed_fault(&mut ring, FAULT_BINS[0], 0.0, Utc::now());
        assert!(ring.is_empty());
        feed_fault(&mut ring, FAULT_BINS[0], 1.0, Utc::now());
        let faults = ring.to_vec();
        assert_eq!(faults.len(), 1);
        assert_eq!(faults[0].name, "Overvoltage");
        assert_eq!(faults[0].node, Node::Dti);
    }

    /// Feeds fault messages through [`handle_socket_msg`] and sweeps with [`expire_quiet_faults`],
    /// at times given in seconds after the start. The car's clock is set a day off scylla's, as it
    /// can be on track; the Faults still carry the car's times while expiring on scylla's.
    struct FaultFeed {
        regexes: (Regex, Regex, Regex),
        timer_map: FxHashMap<String, TimerData>,
        faults: AllocRingBuffer<FaultData>,
        start: Instant,
        car_start: chrono::DateTime<Utc>,
    }

    impl FaultFeed {
        fn new() -> Self {
            Self {
                regexes: fault_regexes(),
                timer_map: FxHashMap::default(),
                faults: AllocRingBuffer::new(100),
                start: Instant::now(),
                car_start: Utc::now() - chrono::TimeDelta::days(1),
            }
        }

        fn car_time(&self, secs: f64) -> chrono::DateTime<Utc> {
            self.car_start + chrono::TimeDelta::milliseconds((secs * 1000.0) as i64)
        }

        fn receive(&mut self, topic: &str, secs: f64) {
            let data = ClientData {
                run_id: 1,
                name: topic.to_string(),
                unit: String::new(),
                value: DataValue::Float(1.0),
                timestamp: self.car_time(secs),
            };
            let (mpu, bms, charger) = &self.regexes;
            handle_socket_msg(
                &data,
                self.start + Duration::from_secs_f64(secs),
                mpu,
                bms,
                charger,
                &mut self.timer_map,
                &mut self.faults,
            );
        }

        fn sweep(&mut self, secs: f64) {
            expire_quiet_faults(&mut self.faults, self.start + Duration::from_secs_f64(secs));
        }

        /// `(name, occured_at, last_seen, expired)` of each Fault, oldest first
        fn faults(&self) -> Vec<(String, chrono::DateTime<Utc>, chrono::DateTime<Utc>, bool)> {
            self.faults
                .iter()
                .map(|f| (f.name.clone(), f.occured_at, f.last_seen, f.expired))
                .collect()
        }
    }

    const OVERCURRENT: &str = "BMS/Faults/Overcurrent";

    #[test]
    fn fault_not_seen_for_more_than_the_gap_expires_without_recurring() {
        let mut feed = FaultFeed::new();
        feed.receive(OVERCURRENT, 0.0);

        feed.sweep(8.0);
        assert!(!feed.faults()[0].3, "still live at exactly the gap");

        feed.sweep(8.5);
        assert!(feed.faults()[0].3, "expired once past the gap");
    }

    #[test]
    fn sweep_expires_only_the_faults_that_went_quiet() {
        let mut feed = FaultFeed::new();
        feed.receive(OVERCURRENT, 0.0);
        feed.receive("MPU/Fault/Critical/Overtemp", 5.0);

        feed.sweep(9.0);

        let faults = feed.faults();
        assert!(faults[0].3, "Overcurrent was quiet for 9 s");
        assert!(!faults[1].3, "Overtemp was quiet for only 4 s");
    }

    #[test]
    fn fault_recurring_after_expiring_is_a_new_fault() {
        let mut feed = FaultFeed::new();
        feed.receive(OVERCURRENT, 0.0);
        feed.sweep(9.0);
        feed.receive(OVERCURRENT, 12.0);

        let faults = feed.faults();
        assert_eq!(faults.len(), 2);
        assert_eq!(
            faults[0],
            (
                "Overcurrent".to_string(),
                feed.car_time(0.0),
                feed.car_time(0.0),
                true
            )
        );
        assert_eq!(
            faults[1],
            (
                "Overcurrent".to_string(),
                feed.car_time(12.0),
                feed.car_time(12.0),
                false
            )
        );
    }

    #[test]
    fn fault_recurring_after_the_gap_before_a_sweep_is_a_new_fault() {
        let mut feed = FaultFeed::new();
        feed.receive(OVERCURRENT, 0.0);
        feed.receive(OVERCURRENT, 9.0);

        let faults = feed.faults();
        assert_eq!(faults.len(), 2);
        assert!(faults[0].3, "the old Fault expired");
        assert_eq!(faults[1].1, feed.car_time(9.0));
        assert!(!faults[1].3);
    }

    #[test]
    fn fault_recurring_within_the_gap_stays_one_fault_and_updates_last_seen() {
        let mut feed = FaultFeed::new();
        for secs in [0.0, 5.0, 10.0, 15.0] {
            feed.receive(OVERCURRENT, secs);
            feed.sweep(secs + 1.0);
        }
        feed.sweep(22.0);

        assert_eq!(
            feed.faults(),
            vec![(
                "Overcurrent".to_string(),
                feed.car_time(0.0),
                feed.car_time(15.0),
                false
            )]
        );
    }

    #[test]
    fn the_bms_flag_for_any_critical_fault_is_not_a_fault_of_its_own() {
        let mut feed = FaultFeed::new();
        feed.receive(OVERCURRENT, 0.0);
        feed.receive("BMS/Faults/Critically_Faulted", 0.0);

        assert_eq!(feed.faults().len(), 1);
    }

    #[test]
    fn a_fault_is_placed_where_it_began_not_where_it_was_last_seen() {
        let mut feed = FaultFeed::new();
        feed.receive("BMS/Faults/Critical/Overcurrent", 1.0);
        feed.receive("BMS/Faults/Critical/Overcurrent", 2.0);
        let fixes = [0.0, 1.0, 2.0].map(|secs| GpsFix {
            point: GeoPoint {
                lat: 42.0 + secs * 1e-5,
                lon: -71.0,
            },
            time_ms: feed.car_time(secs).timestamp_millis() as f64,
        });
        let mut live_run = LiveRun::default();
        for fix in fixes {
            live_run.push(1, fix);
        }

        let placed = place_faults(&feed.faults, &live_run);

        let point = fixes[1].point;
        assert_eq!(placed[0].place, Some(Place { point, gps: true }));
    }
}
