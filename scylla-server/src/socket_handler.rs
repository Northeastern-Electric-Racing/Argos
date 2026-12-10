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
use std::{sync::atomic::Ordering, time::Duration};
use tokio::sync::{RwLock, broadcast};
use tokio_util::sync::CancellationToken;
use tracing::{debug, info, trace, warn};

use crate::argos_inserter::ArgosInserter;
use crate::held_notifications::{HeldNotifications, MAX_HELD_FIRINGS};
use crate::metadata_structs::{
    DATA_SOCKET_KEY, FAULT_BINS, FAULT_MIN_REG_GAP, FAULT_SOCKET_KEY, FaultData,
    METADATA_SOCKET_KEY, Node, TIMER_SOCKET_KEY, TIMERS_TOPICS, TimerData, TotalTimerData,
    map_dti_flt,
};
use crate::rule_structs::{
    CLIENT_GRACE_PERIOD, ClientGrace, ClientId, RULE_SOCKET_KEY, RuleManager, RuleNotification,
};
use crate::socket_subscriptions::{SubscribesTopics, Subscriptions};

/// How often the delivery loop checks which subscribed clients are without a socket.
const CLIENT_GRACE_SWEEP_INTERVAL: Duration = Duration::from_secs(5);
/// How often the delivery loop sends reconnected clients the notifications held for them.
const HELD_DELIVERY_INTERVAL: Duration = Duration::from_secs(1);
use crate::{ClientData, SOCKET_DISCARD_PERCENT};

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

    // init faults, only cirtical faults, as of 3/31 can JSON
    let fault_regex_bms: Regex =
        Regex::new(r"BMS\/Faults\/(.*)").expect("Could not compile regex!");
    let fault_regex_charger: Regex =
        Regex::new(r"Charger\/Box\/F_(.*)").expect("Could not compile regex!");
    let fault_regex_mpu: Regex =
        Regex::new(r"MPU\/Fault\/Critical\/(.*)").expect("Could not compile regex!");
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
    let mut held_notifications = HeldNotifications::new(MAX_HELD_FIRINGS);
    let mut held_delivery_interval = tokio::time::interval(HELD_DELIVERY_INTERVAL);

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
                        handle_socket_msg(&data, &fault_regex_mpu, &fault_regex_bms, &fault_regex_charger, &mut timer_map, &mut fault_ringbuffer);
                        handle_rule_processing(&data, &rules_manager, &client_socket_map, &io, &mut held_notifications).await;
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
                expire_disconnected_clients(&mut client_grace, &mut held_notifications, &rules_manager, &client_socket_map, &io).await;
            }
            _ = held_delivery_interval.tick() => {
                deliver_held_notifications(&mut held_notifications, &client_socket_map, &io).await;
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
                send_socket_msg(
                    &fault_ringbuffer.to_vec(),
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
                    let sockets_cnt = io.sockets().len() as f32;
                    let item = ClientData {
                        name: "Argos/Viewers".to_string(),
                        unit: String::new(),
                        run_id: crate::RUN_ID.load(Ordering::Relaxed),
                        timestamp: chrono::offset::Utc::now(),
                        values: vec![sockets_cnt]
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
                    values: vec![rate]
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
                    values: vec![rate],
                });
                msg_cnt = 0;
                last_instant = tokio::time::Instant::now();
            }
        }
    }
}

/// Removes the subscriptions, and held notifications, of clients that have been without a socket
/// for the grace period.
async fn expire_disconnected_clients(
    client_grace: &mut ClientGrace,
    held: &mut HeldNotifications,
    rule_manager: &Arc<RuleManager>,
    client_socket_map: &Arc<RwLock<FxHashMap<String, Sid>>>,
    io: &SocketIo,
) {
    let subscribed = rule_manager.get_all_clients().await;
    // copy who is connected and drop the read lock before deleting anything; a mapped socket
    // that no longer exists (e.g. dropped mid-connect) doesn't count as connected
    let connected: FxHashSet<String> = client_socket_map
        .read()
        .await
        .iter()
        .filter(|(_, sid)| io.get_socket(**sid).is_some())
        .map(|(client, _)| client.clone())
        .collect();
    let expired = client_grace.sweep(
        &subscribed,
        |client| connected.contains(&client.0),
        tokio::time::Instant::now(),
    );
    for client in expired {
        info!(
            "Client {} disconnected for over {:?}, removing its Rule subscriptions and held notifications",
            client, CLIENT_GRACE_PERIOD
        );
        held.drop_client(&client);
        let _ = rule_manager.delete_client(client).await;
    }
    // nothing more to hold for a client with no subscriptions left
    let subscribed: FxHashSet<ClientId> = subscribed.into_iter().collect();
    for client in held.waiting_clients() {
        if !subscribed.contains(&client) {
            held.drop_client(&client);
        }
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

/// The socket `client` is mapped to, if that socket still exists.
async fn reachable_socket(
    client: &ClientId,
    client_socket_map: &Arc<RwLock<FxHashMap<String, Sid>>>,
    io: &SocketIo,
) -> Option<SocketRef> {
    // copy the sid and drop the read lock before any other work
    let sid = client_socket_map.read().await.get(&client.0).copied()?;
    io.get_socket(sid)
}

/// Tries to send one notification, returning whether it was sent.
async fn try_deliver(
    client: &ClientId,
    notification: &RuleNotification,
    client_socket_map: &Arc<RwLock<FxHashMap<String, Sid>>>,
    io: &SocketIo,
) -> bool {
    // A client without a socket is reconnecting or away; it keeps its subscriptions until the
    // grace sweep in the delivery loop removes them (see ClientGrace).
    let Some(socket) = reachable_socket(client, client_socket_map, io).await else {
        debug!(
            "Client {} is not connected, holding notification of {}",
            client, notification.topic
        );
        return false;
    };
    match socket.emit(RULE_SOCKET_KEY, notification) {
        Ok(()) => {
            debug!("Sent notification of {} to {}", notification.topic, client);
            true
        }
        Err(err) => {
            warn!(
                "Could not send Rule notification of {} to {}, holding it: {}",
                notification.topic, client, err
            );
            false
        }
    }
}

/// Handles triggering rules based on a recieved datapoint. A notification that can't be sent is
/// held, and so is any later one for a client that already has something held, so they arrive in
/// the order they fired.
async fn handle_rule_processing(
    data: &ClientData,
    rule_manager: &Arc<RuleManager>,
    client_socket_map: &Arc<RwLock<FxHashMap<String, Sid>>>,
    io: &SocketIo,
    held: &mut HeldNotifications,
) {
    let Ok(Some(notifs)) = rule_manager.handle_msg(data).await else {
        return;
    };

    // every notification for one Rule in this message is the same firing: hold it once
    let mut missed: Vec<(RuleNotification, Vec<ClientId>)> = Vec::new();
    let mut missed_clients: FxHashSet<ClientId> = FxHashSet::default();
    for (client, notification) in notifs {
        let in_order = !missed_clients.contains(&client) && !held.is_holding_for(&client);
        if in_order && try_deliver(&client, &notification, client_socket_map, io).await {
            continue;
        }
        missed_clients.insert(client.clone());
        match missed
            .iter_mut()
            .find(|(held, _)| held.id == notification.id)
        {
            Some((_, clients)) => clients.push(client),
            None => missed.push((notification, vec![client])),
        }
    }
    for (notification, clients) in missed {
        held.hold(notification, clients);
    }
}

/// Sends each reachable client its held notifications, oldest first.
async fn deliver_held_notifications(
    held: &mut HeldNotifications,
    client_socket_map: &Arc<RwLock<FxHashMap<String, Sid>>>,
    io: &SocketIo,
) {
    if held.firing_count() == 0 {
        return;
    }
    for client in held.waiting_clients() {
        let Some(socket) = reachable_socket(&client, client_socket_map, io).await else {
            continue;
        };
        let delivered = held.deliver_to(&client, |notification| {
            match socket.emit(RULE_SOCKET_KEY, notification) {
                Ok(()) => true,
                Err(err) => {
                    debug!(
                        "Could not send held notification to {}, retrying later: {}",
                        client, err
                    );
                    false
                }
            }
        });
        if delivered > 0 {
            info!(
                "Delivered {} held Rule notification(s) to {}",
                delivered, client
            );
        }
    }
}

/// Handles parsing and creating metadata for a newly received socket message.
fn handle_socket_msg(
    data: &ClientData,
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
        let new_val = *data.values.first().unwrap_or(&-1f32);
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
                        let Some(flt) = map_dti_flt(*data.values.first().unwrap_or(&0f32) as usize)
                        else {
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

            if (item.last_seen - data.timestamp) > FAULT_MIN_REG_GAP {
                item.expired = true;
                should_push = true;
            } else {
                // otherwise, if the fault isnt expired, ensure we dont create a duplicate fault
                item.last_seen = data.timestamp;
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
}
