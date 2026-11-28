use std::{
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    time::Duration,
};

use diesel_async::{AsyncPgConnection, pooled_connection::bb8::Pool};
use protobuf::Message;
use rustc_hash::FxHashMap;
use tokio::{
    sync::{broadcast, mpsc, oneshot},
    time::{Instant, Interval, interval_at},
};
use tokio_util::sync::CancellationToken;
use tracing::{Level, debug, error, info, instrument, trace, warn};
use zenoh::{Wait, bytes::ZBytes, qos::CongestionControl, sample::Sample};

use crate::{
    RATE_LIMIT_MODE, RateLimitMode, STATIC_RATE_LIMIT_VALUE, SirenSendable,
    controllers::car_command_controller::CALYPSO_BIDIR_CMD_PREFIX, proto::serverdata,
    services::run_service,
};

use super::ClientData;

const YEAR_2000: chrono::DateTime<chrono::Utc> =
    chrono::DateTime::from_timestamp_millis(963_014_966_000).unwrap();

/// How often the processor logs that it is alive
const HEARTBEAT_PERIOD: Duration = Duration::from_secs(30);

/// Whether the zenoh processor's session is open, so the car can hear commands sent to it.
/// It is set once the session opens, and does not track later router disconnects: in client mode the session
/// stays open while zenoh reconnects to its router.
#[derive(Clone, Default, Debug)]
pub struct ZenohSessionOpen(Arc<AtomicBool>);

impl ZenohSessionOpen {
    #[must_use]
    pub fn is_open(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }

    pub fn set(&self, open: bool) {
        self.0.store(open, Ordering::Relaxed);
    }
}

/// Runs the zenoh processor's task (`process_zenoh`), cancelling `cancel_token` if it ends other than cleanly:
/// scylla is no use without Zenoh, so if the session can't open, or the task panics, scylla shuts down rather than
/// serve no data
/// * `task` - The zenoh processor's task
/// * `cancel_token` - The token which shuts scylla down
pub async fn run_zenoh_task(
    task: impl Future<Output = Result<(), zenoh::Error>> + Send + 'static,
    cancel_token: CancellationToken,
) {
    let res = tokio::spawn(task).await;
    warn!(task = "zenoh_processor", "task ended: {:?}", res);
    if !matches!(res, Ok(Ok(()))) {
        cancel_token.cancel();
    }
}

/// The chief processor of incoming siren data, this handles
/// - zenoh session state
/// - reception via siren and subsequent parsing
/// - labeling of data with runs
/// - sending data over the channel to a db handler and socket
///
/// It also is the main form of rate limiting
pub struct ZenohProcessor {
    db_channel: broadcast::Sender<ClientData>,
    socket_channel: broadcast::Sender<ClientData>,
    send_channel: mpsc::Receiver<SirenSendable>,
    cancel_token: CancellationToken,
    /// static rate limiter
    rate_limiter: FxHashMap<String, Instant>,
    config: zenoh::Config,
    session_open: ZenohSessionOpen,
}

impl ZenohProcessor {
    /// Creates a new zenoh reciever
    /// * `db_channel` - The mpsc channel to send the database data to
    /// * `socket_channel` - The mpsc channel to send the socket data to
    /// * `cancel_token` - The token which indicates cancellation of the task
    /// * `config` - The zenoh conf, which `process_zenoh` opens its session with
    ///   Returns the instance which is then used in the `process_zenoh` loop
    #[must_use]
    pub fn new(
        db_channel: broadcast::Sender<ClientData>,
        socket_channel: broadcast::Sender<ClientData>,
        send_channel: mpsc::Receiver<SirenSendable>,
        cancel_token: CancellationToken,
        config: zenoh::Config,
    ) -> Self {
        zenoh::init_log_from_env_or("info");

        ZenohProcessor {
            db_channel,
            socket_channel,
            send_channel,
            cancel_token,
            rate_limiter: FxHashMap::default(),
            config,
            session_open: ZenohSessionOpen::default(),
        }
    }

    /// Whether this processor's session is open yet, for those sending it commands
    #[must_use]
    pub fn session_open(&self) -> ZenohSessionOpen {
        self.session_open.clone()
    }

    /// Opens the zenoh session, which waits until a router is reachable (forever, with siren-base's conf).
    /// `zenoh::open` blocks its thread while it waits, so it gets a thread of its own: on a tokio worker it would
    /// stall the runtime, and as a blocking task it would hold up shutdown.
    /// The command API refuses commands meanwhile, as the car can't hear them.
    /// * `heartbeat` - ticks while waiting, to log that the processor is still waiting
    ///   Returns the session, or `None` if cancelled first
    async fn open_session(
        &mut self,
        heartbeat: &mut Interval,
    ) -> Result<Option<zenoh::Session>, zenoh::Error> {
        let config = self.config.clone();
        let (send, mut opened) = oneshot::channel();
        std::thread::Builder::new()
            .name("zenoh-open".to_owned())
            .spawn(move || {
                // the receiver is gone if the processor was cancelled meanwhile, so the session is dropped
                let _ = send.send(zenoh::open(config).wait());
            })
            .expect("Could not spawn the Zenoh open thread");

        loop {
            tokio::select! {
                () = self.cancel_token.cancelled() => return Ok(None),
                res = &mut opened => {
                    let session = res.map_err(|_| "Zenoh open thread ended without a session")??;
                    info!(task = "zenoh_processor", "Zenoh session open");
                    return Ok(Some(session));
                },
                _ = heartbeat.tick() => info!(task = "zenoh_processor", "heartbeat: waiting for a Zenoh router"),
            }
        }
    }

    /// This handles the reception of zenoh messages, returning once cancelled.
    /// It connects first, which may take forever, so nothing should wait on it.
    /// * `pool` - The database pool, used to create the initial run
    ///   Returns an error if the session could not be opened (an invalid conf, or a router it gave up on)
    /// # Panics
    /// Panics if the subscription call fails
    pub async fn process_zenoh(
        mut self,
        pool: Pool<AsyncPgConnection>,
    ) -> Result<(), zenoh::Error> {
        info!(task = "zenoh_processor", "starting");
        // the first tick waits a period, so the processor doesn't report waiting before it has
        let mut heartbeat = interval_at(Instant::now() + HEARTBEAT_PERIOD, HEARTBEAT_PERIOD);

        let session = match self.open_session(&mut heartbeat).await {
            Ok(Some(session)) => session,
            Ok(None) => {
                debug!("Shutting down Zenoh processor before it connected!");
                return Ok(());
            }
            Err(err) => {
                error!(
                    task = "zenoh_processor",
                    "Could not open a Zenoh session: {}", err
                );
                return Err(err);
            }
        };
        self.session_open.set(true);

        debug!("Subscribing to siren");
        let subscriber = session
            .declare_subscriber("**")
            .await
            .expect("Could not subscribe to Zenoh");

        let mut iter_count: u64 = 0;
        let mut msgs_since_hb: u64 = 0;

        loop {
            iter_count = iter_count.wrapping_add(1);
            tokio::select! {
                () = self.cancel_token.cancelled() => {
                    debug!("Shutting down Zenoh processor!");
                    break;
                },
                Ok(msg_raw) = subscriber.recv_async() =>  {
                        msgs_since_hb = msgs_since_hb.wrapping_add(1);
                        trace!("Received zenoh message: {:?}", msg_raw);
                        // parse the message into the data and the node name it falls under
                        let (send_db, msg) = self.parse_msg(msg_raw, &pool).await;
                        if let Some(msg) = msg {
                            if send_db {
                                self.send_db_msg(msg.clone());
                            }
                            self.send_channel_msg(msg.clone());
                        }
                },
                Some(res) = self.send_channel.recv() => {
                    let (data, ref mut topic) = Self::convert_to_zenoh(res);
                    trace!("Sending zenoh message {}", topic);
                    if let Err(err)= session.put(topic, data)
                        .encoding(zenoh::bytes::Encoding::APPLICATION_PROTOBUF)
                        // commands must not be silently dropped under congestion;
                        // zenoh defaults pushes to CongestionControl::Drop
                        .congestion_control(CongestionControl::Block)
                        .await {
                        warn!("Error sending zenoh message: {}", err);
                    }
                },
                _ = heartbeat.tick() => {
                    info!(
                        task = "zenoh_processor",
                        iter = iter_count,
                        db_channel_len = self.db_channel.len(),
                        socket_channel_len = self.socket_channel.len(),
                        msgs_in_window = msgs_since_hb,
                        "heartbeat"
                    );
                    msgs_since_hb = 0;
                },
            }
        }
        Ok(())
    }

    /// Parse the message, labeling it with the current run (creating the first run if needed)
    /// * `msg` - The siren message to parse
    /// returns the `ClientData` and whether it should be saved
    #[instrument(skip(self), level = Level::TRACE)]
    async fn parse_msg(
        &mut self,
        msg: Sample,
        pool: &Pool<AsyncPgConnection>,
    ) -> (bool, Option<ClientData>) {
        let static_rate_limit = (RATE_LIMIT_MODE
            .load(Ordering::Relaxed)
            .try_into()
            .unwrap_or(RateLimitMode::None)
            == RateLimitMode::Static)
            .then(|| Duration::from_millis(STATIC_RATE_LIMIT_VALUE.load(Ordering::Relaxed).into()));

        let (save, Some(mut data)) = decode_msg(
            &mut self.rate_limiter,
            msg.key_expr().as_str(),
            &msg.payload().to_bytes(),
            static_rate_limit,
            Instant::now(),
            chrono::Utc::now(),
        ) else {
            return (false, None);
        };

        if save && crate::RUN_ID.load(Ordering::Relaxed) == -1 {
            // creates the initial run
            core::hint::cold_path();
            let curr_run = run_service::create_run(&mut pool.get().await.unwrap(), data.timestamp)
                .await
                .expect("Could not create initial run!");
            debug!("Configuring current run: {:?}", curr_run);

            crate::RUN_ID.store(curr_run.runId, Ordering::Relaxed);
        }

        data.run_id = crate::RUN_ID.load(Ordering::Relaxed);
        (save, Some(data))
    }

    /// Send a message to the channel, printing and IGNORING any error that may occur
    /// * `client_data` - The client data to send over the broadcast
    fn send_db_msg(&self, client_data: ClientData) {
        if let Err(err) = self.db_channel.send(client_data) {
            warn!("Error sending through channel: {:?}", err);
        }
    }

    /// Send a message to the socket channel, printing and IGNORING any error that may occur
    /// * `client_data` - The client data to send over the broadcast
    fn send_channel_msg(&self, client_data: ClientData) {
        if let Err(err) = self.socket_channel.send(client_data) {
            warn!("Error sending through channel: {:?}", err);
        }
    }

    fn convert_to_zenoh(msg: SirenSendable) -> (ZBytes, String) {
        let bytes = ZBytes::from(protobuf::Message::write_to_bytes(&msg.command_data).unwrap());

        (bytes, msg.topic)
    }
}

/// Decode a siren message into a datapoint, not yet labeled with a run (`run_id` is -1),
/// split from `ZenohProcessor::parse_msg` so it needs no database, globals or clock
/// * `rate_limiter` - When each topic last passed the static rate limit
/// * `topic` - The message's key expression
/// * `payload` - The message's protobuf payload
/// * `static_rate_limit` - The static rate limit, if in static rate limiting mode
/// * `now` - The time the message was received, for rate limiting
/// * `now_utc` - The system time the message was received, used when its own time is bad
///   returns the `ClientData` and whether it should be saved
fn decode_msg(
    rate_limiter: &mut FxHashMap<String, Instant>,
    topic: &str,
    payload: &[u8],
    static_rate_limit: Option<Duration>,
    now: Instant,
    now_utc: chrono::DateTime<chrono::Utc>,
) -> (bool, Option<ClientData>) {
    // ignore command messages, less confusing in logs than just failing to decode protobuf
    if topic.starts_with(CALYPSO_BIDIR_CMD_PREFIX) {
        debug!("Skipping command message: {}", topic);
        return (false, None);
    }

    // handle static rate limiting mode
    if let Some(limit) = static_rate_limit {
        // check if we have a previous time for a message based on its topic
        if let Some(old) = rate_limiter.get(topic) {
            // if the message is less than the rate limit, skip it and do not update the map
            if now.saturating_duration_since(*old) < limit {
                trace!("Static rate limit skipping message with topic {}", topic);
                return (false, None);
            }
        }
        // past the rate limit, or the first time we receive the topic in scylla's lifetime:
        // continue with the parsing of it and mark the new time last received
        rate_limiter.insert(topic.to_owned(), now);
    }

    // look at data after topic as if we dont have a topic the protobuf is useless anyways
    let Ok(data) = serverdata::ServerData::parse_from_bytes(payload) else {
        warn!("Could not parse message payload:{:?}", topic);
        return (false, None);
    };

    // extract the unix time
    // levels of time priority
    // - A: The time packaged in the protobuf, to microsecond precision
    // - B: The local scylla system time

    // note protobuf defaults to 0 for unfilled time

    // A
    let Some(unix_time) = chrono::DateTime::from_timestamp_micros(data.time_us.cast_signed())
    else {
        warn!(
            "Corrupted time in protobuf: {}, discarding message!",
            data.time_us
        );
        return (false, None);
    };

    // ts check for bad sources of time which may return 1970
    // if both system time and packet timestamp are before year 2000, the message cannot be recorded
    let mut save = true;
    let unix_clean = if unix_time < YEAR_2000 {
        debug!("Timestamp before year 2000: {}", unix_time.to_string());
        // B
        let sys_time = now_utc;
        if sys_time < YEAR_2000 {
            warn!("System has no good time, not saving message!");
            save = false;
        }
        sys_time
    } else {
        unix_time
    };

    (
        save,
        Some(ClientData {
            run_id: -1,
            name: topic.to_owned(),
            unit: data.unit,
            values: data.values,
            timestamp: unix_clean,
        }),
    )
}

#[cfg(test)]
mod tests {
    use chrono::{DateTime, TimeDelta, Utc};

    use super::*;

    const TOPIC: &str = "BMS/Status/Temp_Average";
    const LIMIT: Duration = Duration::from_millis(100);
    /// 2024-01-01T00:00:00Z
    const GOOD_TIME_US: u64 = 1_704_067_200_000_000;
    /// 2025-06-01T00:00:00Z, the system time the tests receive messages at
    const SYSTEM_TIME: DateTime<Utc> =
        DateTime::from_timestamp_micros(1_748_736_000_000_000).unwrap();

    fn payload(time_us: u64) -> Vec<u8> {
        serverdata::ServerData {
            unit: "C".to_owned(),
            time_us,
            values: vec![21.5, 22.0],
            ..Default::default()
        }
        .write_to_bytes()
        .unwrap()
    }

    fn time_us(time: DateTime<Utc>) -> u64 {
        time.timestamp_micros().cast_unsigned()
    }

    #[test]
    fn decodes_a_datapoint_and_keeps_its_timestamp() {
        let (save, data) = decode_msg(
            &mut FxHashMap::default(),
            TOPIC,
            &payload(GOOD_TIME_US),
            None,
            Instant::now(),
            SYSTEM_TIME,
        );

        let data = data.expect("datapoint");
        assert!(save);
        assert_eq!(data.run_id, -1);
        assert_eq!(data.name, TOPIC);
        assert_eq!(data.unit, "C");
        assert_eq!(data.values, vec![21.5, 22.0]);
        assert_eq!(
            data.timestamp.timestamp_micros(),
            GOOD_TIME_US.cast_signed()
        );
    }

    #[test]
    fn command_messages_are_skipped() {
        let mut limiter = FxHashMap::default();
        let topic = format!("{CALYPSO_BIDIR_CMD_PREFIX}set_mode");

        let result = decode_msg(
            &mut limiter,
            &topic,
            &payload(GOOD_TIME_US),
            Some(LIMIT),
            Instant::now(),
            SYSTEM_TIME,
        );

        assert!(matches!(result, (false, None)));
        assert!(
            limiter.is_empty(),
            "a command must not start a rate-limit window"
        );
    }

    #[test]
    fn messages_within_a_data_types_rate_limit_are_dropped() {
        let mut limiter = FxHashMap::default();
        let start = Instant::now();
        let mut at = |topic: &str, ms: u64| {
            let (save, data) = decode_msg(
                &mut limiter,
                topic,
                &payload(GOOD_TIME_US),
                Some(LIMIT),
                start + Duration::from_millis(ms),
                SYSTEM_TIME,
            );
            (save, data.map(|data| data.name))
        };
        let passed = |topic: &str| (true, Some(topic.to_owned()));

        assert_eq!(
            at(TOPIC, 0),
            passed(TOPIC),
            "first message of a data type passes"
        );
        assert_eq!(at(TOPIC, 60), (false, None), "inside the limit is dropped");
        assert_eq!(
            at("VCU/CarState/speed", 60),
            passed("VCU/CarState/speed"),
            "other data types are limited separately"
        );
        // the dropped message did not restart the window, so 110ms after the first one passes
        assert_eq!(at(TOPIC, 110), passed(TOPIC), "past the limit passes");
        assert_eq!(
            at(TOPIC, 150),
            (false, None),
            "a passed message restarts the window"
        );
    }

    #[test]
    fn a_message_exactly_at_the_rate_limit_passes() {
        let mut limiter = FxHashMap::default();
        let start = Instant::now();
        let mut at = |now: Instant| {
            let (save, data) = decode_msg(
                &mut limiter,
                TOPIC,
                &payload(GOOD_TIME_US),
                Some(LIMIT),
                now,
                SYSTEM_TIME,
            );
            (save, data.is_some())
        };

        assert_eq!(at(start), (true, true));
        assert_eq!(at(start + LIMIT - Duration::from_nanos(1)), (false, false));
        assert_eq!(at(start + LIMIT), (true, true));
    }

    #[test]
    fn messages_are_not_rate_limited_without_static_mode() {
        let mut limiter = FxHashMap::default();
        let now = Instant::now();

        for _ in 0..2 {
            let (save, data) = decode_msg(
                &mut limiter,
                TOPIC,
                &payload(GOOD_TIME_US),
                None,
                now,
                SYSTEM_TIME,
            );
            assert!(save);
            assert_eq!(data.expect("datapoint").name, TOPIC);
        }
        assert!(
            limiter.is_empty(),
            "no rate-limit window outside static mode"
        );
    }

    // YEAR_2000 is really 2000-07-08T00:09:26Z, so the cutoff is tested around it, not at 2000-01-01

    #[test]
    fn timestamps_before_year_2000_are_replaced_with_system_time() {
        // an unset protobuf time (1970) and the last microsecond before the cutoff
        let just_before = YEAR_2000 - TimeDelta::microseconds(1);
        for time_us in [0, time_us(just_before)] {
            let (save, data) = decode_msg(
                &mut FxHashMap::default(),
                TOPIC,
                &payload(time_us),
                None,
                Instant::now(),
                SYSTEM_TIME,
            );

            assert!(save);
            assert_eq!(
                data.expect("datapoint").timestamp,
                SYSTEM_TIME,
                "{time_us}us was not replaced with the system time"
            );
        }
    }

    #[test]
    fn timestamps_from_year_2000_on_are_kept() {
        for time in [YEAR_2000, YEAR_2000 + TimeDelta::microseconds(1)] {
            let (save, data) = decode_msg(
                &mut FxHashMap::default(),
                TOPIC,
                &payload(time_us(time)),
                None,
                Instant::now(),
                SYSTEM_TIME,
            );

            assert!(save);
            assert_eq!(data.expect("datapoint").timestamp, time);
        }
    }

    #[test]
    fn messages_are_not_saved_when_the_system_time_is_also_before_year_2000() {
        let system_time = YEAR_2000 - TimeDelta::microseconds(1);
        let (save, data) = decode_msg(
            &mut FxHashMap::default(),
            TOPIC,
            &payload(0),
            None,
            Instant::now(),
            system_time,
        );

        assert!(!save);
        assert_eq!(data.expect("datapoint").timestamp, system_time);
    }

    #[test]
    fn corrupted_timestamps_are_dropped() {
        // past chrono's range; u64::MAX would cast to -1us and take the system-time fallback
        let result = decode_msg(
            &mut FxHashMap::default(),
            TOPIC,
            &payload(i64::MAX.cast_unsigned()),
            None,
            Instant::now(),
            SYSTEM_TIME,
        );

        assert!(matches!(result, (false, None)));
    }

    #[test]
    fn undecodable_payloads_are_dropped() {
        let result = decode_msg(
            &mut FxHashMap::default(),
            TOPIC,
            &[0xff, 0xff],
            None,
            Instant::now(),
            SYSTEM_TIME,
        );

        assert!(matches!(result, (false, None)));
    }
}
