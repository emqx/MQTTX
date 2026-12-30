// bench conn / pub / sub. Each connection is one tokio task (no thread per connection).
use crate::batch::publish::Connection;
use crate::cli::{BenchCmd, BenchConnCmd, BenchOpts, BenchPubCmd, BenchSubCmd, Common, Session};
use crate::client::{self, Event, PublishFailure};
use crate::commands::{
    exit_err, publish_body, publish_options, resolve, subscribe_properties, subscriptions,
};
use crate::connection_error::PollError;
use crate::{batch, log, payload, simulate};
use bytes::Bytes;
use flowsdk::mqtt_serde::mqttv5::Property;
use futures_util::{stream::FuturesUnordered, FutureExt, StreamExt};
use std::io;
use std::sync::atomic::{
    AtomicBool, AtomicU64,
    Ordering::{AcqRel, Acquire, Relaxed},
};
use std::sync::{Arc, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{watch, Notify};
use tokio::time::{interval, sleep, Interval, MissedTickBehavior};

#[derive(Default)]
struct Stats {
    connected: AtomicU64,
    subscribed: AtomicU64,
    granted: AtomicU64,
    /// Workers out of retries or connected with every subscription denied.
    unavailable: AtomicU64,
    total: AtomicU64,
    failed: AtomicU64,
    batch_packets: AtomicU64,
    ordinary: AtomicU64,
    unknown: AtomicU64,
    settled: AtomicU64,
    finished: Notify,
    /// Messages handed to a client so far; reserving here keeps -L exact across tasks.
    reserved: AtomicU64,
    /// Reserved records plus all records still reachable by live file cursors.
    replay_capacity: AtomicU64,
    /// Set once every connection is up; publishing starts then, like the Node edition.
    started: OnceLock<Instant>,
    ready: Notify,
    aborted: AtomicBool,
    stopped: Notify,
    generation_error: OnceLock<String>,
    stdout_error: OnceLock<io::Error>,
    output_closed: Notify,
    shutdown: watch::Sender<()>,
}

impl Stats {
    fn report(&self, write: impl FnOnce() -> io::Result<()>) {
        if self.stdout_error.get().is_some() {
            return;
        }
        if let Err(e) = write() {
            if self.stdout_error.set(e).is_ok() {
                self.output_closed.notify_one();
            }
        }
    }

    fn line(&self, msg: impl std::fmt::Display) {
        self.report(|| log::line(msg));
    }

    fn progress(&self, msg: &str) {
        self.report(|| log::interactive(msg));
    }

    fn start(&self) -> Instant {
        let start = *self.started.get_or_init(Instant::now);
        self.ready.notify_waiters();
        start
    }

    async fn wait_for_start(&self) {
        // Register before checking the timestamp so a concurrent start cannot
        // be missed. Cancelling the coordinator must never release publishers.
        let ready = self.ready.notified();
        if self.started.get().is_none() {
            ready.await;
        }
    }

    fn elapsed(&self) -> f64 {
        self.started
            .get()
            .map_or(0.0, |t| t.elapsed().as_secs_f64())
    }

    fn stop(&self) {
        self.aborted.store(true, Relaxed);
        self.stopped.notify_one();
    }

    fn mark_unavailable(&self, count: u32) {
        if self.unavailable.fetch_add(1, Relaxed) + 1 == u64::from(count) {
            self.stop();
        }
    }

    fn exhausted(&self, count: u32) {
        if self.started.get().is_some() {
            self.mark_unavailable(count);
        } else {
            self.stop();
        }
    }

    fn retire_publisher(&self, count: u32, remaining: Option<u64>, limit: u64) {
        // Only this cursor's unread records are lost. Other publishers may
        // still reach a global cap without replaying another client's file.
        if let Some(left) = remaining {
            let capacity = self.replay_capacity.fetch_sub(left, Relaxed) - left;
            if capacity < limit {
                self.stop();
                return;
            }
        }
        self.exhausted(count);
    }

    fn subscribed(&self, accepted: u64, count: u32) {
        if accepted == 0 {
            self.mark_unavailable(count);
        }
        self.granted.fetch_add(accepted, Relaxed);
        self.subscribed.fetch_add(1, AcqRel);
    }

    fn unsubscribed(&self, accepted: u64) {
        self.subscribed.fetch_sub(1, AcqRel);
        self.granted.fetch_sub(accepted, Relaxed);
        if accepted == 0 {
            self.unavailable.fetch_sub(1, Relaxed);
        }
    }

    fn reserve(&self, limit: u64) -> bool {
        if limit == 0 {
            return true;
        }
        let mut used = self.reserved.load(Relaxed);
        while used < limit {
            match self
                .reserved
                .compare_exchange_weak(used, used + 1, Relaxed, Relaxed)
            {
                Ok(_) => return true,
                Err(current) => used = current,
            }
        }
        false
    }

    fn settle(&self, result: Result<(), PublishFailure>, limit: u64) {
        let bucket = match result {
            Ok(()) => &self.total,
            Err(ref err) => {
                log::fail(&err.to_string());
                match err {
                    PublishFailure::Failed(_) => &self.failed,
                    PublishFailure::Unknown(_) => &self.unknown,
                }
            }
        };
        bucket.fetch_add(1, Relaxed);
        // Only signal after all outcome counters have been updated. Reservations
        // are global, while each worker owns its own set of SDK operations.
        if limit > 0 && self.settled.fetch_add(1, AcqRel) + 1 == limit {
            self.finished.notify_one();
        }
    }

    fn summary(&self, batch_items: Option<u16>) -> String {
        if let Some(items) = batch_items {
            let total = self.total.load(Relaxed);
            let failed = self.failed.load(Relaxed);
            let unknown = self.unknown.load(Relaxed);
            let mut message = format!(
                "Published total: {} items ({total} packets), failed: {failed} packets",
                total * u64::from(items)
            );
            if unknown > 0 {
                message.push_str(&format!(", unknown: {unknown} packets"));
            }
            return message;
        }
        format!(
            "Published total: {}, failed: {}, unknown: {}",
            self.total.load(Relaxed),
            self.failed.load(Relaxed),
            self.unknown.load(Relaxed)
        )
    }
    fn received(&self, batch: bool) -> String {
        let total = self.total.load(Relaxed);
        if !batch {
            return format!("Received total: {total}");
        }
        let mut message = format!(
            "Received total: {total} items ({} batch packets)",
            self.batch_packets.load(Relaxed)
        );
        for (label, counter) in [("failed", &self.failed), ("ordinary", &self.ordinary)] {
            let count = counter.load(Relaxed);
            if count > 0 {
                message.push_str(&format!(", {label}: {count} packets"));
            }
        }
        message
    }
}

pub(crate) fn publish_interval(ms: f64) -> Result<Duration, String> {
    // Keep the existing minimum delay for an explicit zero. Positive fractions
    // are real durations, even on platforms where timer wakeups are coarser.
    if ms == 0.0 {
        return Ok(Duration::from_millis(1));
    }
    Duration::try_from_secs_f64(ms / 1000.0)
        .ok()
        .filter(|d| !d.is_zero() && Instant::now().checked_add(*d).is_some())
        .ok_or_else(|| "Invalid message interval in milliseconds".to_owned())
}

// Pacing and tracked writes share a timer driver. For moderate workloads
// keeping the publisher and its SDK worker together avoids cross-thread wakes.
// These are scheduling hints, never a limit on the actual rate or payload.
pub fn use_current_thread(c: &BenchPubCmd) -> bool {
    let Ok(period) = publish_interval(c.schedule.message_interval) else {
        return false;
    };
    if c.props.batch {
        return false;
    }
    const MAX_RATE: f64 = 100_000.0;
    const MAX_PAYLOAD: usize = 4096;
    if f64::from(c.schedule.bench.count) > MAX_RATE * period.as_secs_f64() {
        return false;
    }
    // File input overrides -m and -S. Never open a pipe to estimate its size.
    if let Some(path) = &c.props.file_read {
        return path
            .metadata()
            .is_ok_and(|m| m.is_file() && m.len() <= MAX_PAYLOAD as u64);
    }
    match c.props.generated_size(&c.message) {
        Some(size) => payload::parse_size(size).is_ok_and(|n| n <= MAX_PAYLOAD),
        None => c.message.len() <= MAX_PAYLOAD,
    }
}

// Preserve the phase set by each client's CONNACK without waking up on
// every tick while the remaining clients are still connecting.
fn first_delay(period: Duration, elapsed: Duration) -> Duration {
    let remainder = elapsed.as_nanos() % period.as_nanos();
    period - Duration::from_nanos(remainder as u64)
}

// MissedTickBehavior::Skip still returns one overdue tick when polling resumes.
// Drop it after a disconnect or a full window. Keep future deadlines intact.
fn resume_publishing(tick: &mut Interval) {
    if tick.tick().now_or_never().is_some() {
        tick.reset();
    }
}

struct Rate {
    time: Instant,
    total: u64,
}

impl Rate {
    fn sample(&mut self, now: Instant, total: u64) -> u64 {
        let elapsed = now.duration_since(self.time);
        if elapsed.is_zero() {
            return 0;
        }
        let delta = total - self.total;
        self.time = now;
        self.total = total;
        (delta as f64 / elapsed.as_secs_f64()).round() as u64
    }
}

/// getBenchClientId: replace %i, or append _index when there are several clients.
pub(crate) fn bench_client_id(base: &str, i: u32, count: u32) -> String {
    if base.contains("%i") {
        base.replace("%i", &i.to_string())
    } else if count > 1 {
        format!("{base}_{i}")
    } else {
        base.to_string()
    }
}

pub(crate) fn topic_for(t: &str, i: u32, client_id: &str, username: Option<&str>) -> String {
    let t = t.replace("%i", &i.to_string()).replace("%c", client_id);
    match username {
        Some(u) => t.replace("%u", u),
        None => t,
    }
}

struct Plan {
    common: Common,
    session: Session,
    base_id: String,
    conn: client::Conn,
    opts: BenchOpts,
}

fn plan(mut common: Common, bench: BenchOpts, session: Session) -> Result<Plan, String> {
    let conn = resolve(&mut common, bench.client_id.clone())?;
    Ok(Plan {
        base_id: conn.client_id.clone(),
        common,
        session,
        conn,
        opts: bench,
    })
}

/// Connects clients one by one at --interval. `run` drives each client after creation.
async fn spawn_all<F, Fut>(p: &Plan, stats: &Arc<Stats>, run: F) -> Instant
where
    F: Fn(u32, String, Arc<client::Client>, client::EventLoop) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let start = Instant::now();
    // A fixed-rate ticker keeps the average spacing at --interval even when the OS timer is coarse.
    let mut pace = interval(Duration::from_millis(p.opts.interval.max(1)));
    for i in 1..=p.opts.count {
        if stats.aborted.load(Relaxed) {
            break;
        }
        if p.opts.interval > 0 {
            tokio::select! {
                _ = pace.tick() => {},
                _ = stats.stopped.notified() => break,
            }
        }
        let id = bench_client_id(&p.base_id, i, p.opts.count);
        let conn = client::Conn {
            client_id: id.clone(),
            ..clone_conn(&p.conn)
        };
        match client::create(&p.common, &p.session, &conn).await {
            Ok((c, el)) => {
                stats.progress(&format!(
                    "…  [{}/{}] - Connecting...",
                    stats.connected.load(Relaxed),
                    p.opts.count
                ));
                let client = Arc::new(c);
                let work = run(i, id, client.clone(), el);
                let mut shutdown = stats.shutdown.subscribe();
                tokio::spawn(async move {
                    tokio::select! {
                        biased;
                        // Keep the large SDK disconnect future out of each idle task.
                        _ = shutdown.changed() => Box::pin(client.disconnect()).await,
                        _ = work => {}
                    }
                });
            }
            Err(e) => {
                stats.line(format_args!("✖  {e}"));
                stats.stop();
                break;
            }
        }
    }
    start
}

fn clone_conn(c: &client::Conn) -> client::Conn {
    client::Conn {
        host: c.host.clone(),
        port: c.port,
        protocol: c.protocol.clone(),
        v5: c.v5,
        client_id: c.client_id.clone(),
    }
}

async fn all_connected(stats: &Stats, count: u32, start: Instant) -> bool {
    while stats.connected.load(Relaxed) < count as u64 {
        if stats.aborted.load(Relaxed) {
            return false;
        }
        sleep(Duration::from_millis(5)).await;
    }
    if log::tty() {
        stats.line("");
    }
    stats.line(format_args!(
        "✔  Created {count} connections in {}s",
        start.elapsed().as_millis() as f64 / 1000.0
    ));
    true
}

#[derive(Default)]
struct ConnectionState {
    seen_connack: bool,
    online: bool,
    retries: u64,
}

impl ConnectionState {
    fn connected(&mut self, stats: &Stats, count: u32, id: &str) {
        self.online = true;
        let n = stats.connected.fetch_add(1, Relaxed) + 1;
        if self.seen_connack {
            log::success(&format!("[{n}/{count}] - Client ID: {id}, Reconnected"));
        } else {
            stats.progress(&format!("✔  [{n}/{count}] - Connected"));
            self.seen_connack = true;
        }
    }

    fn reconnect(
        &mut self,
        common: &Common,
        stats: &Stats,
        count: u32,
        id: &str,
        error: PollError,
    ) -> bool {
        let prefix = || {
            format!(
                "[{}/{count}] - Client ID: {id}",
                stats.connected.load(Relaxed)
            )
        };
        log::fail(&format!("{}, {error}", prefix()));
        if self.online {
            stats.connected.fetch_sub(1, Relaxed);
            self.online = false;
        }
        log::fail(&format!("{}, Connection closed", prefix()));
        if common.reconnect_period == 0 || !error.should_retry() {
            return false;
        }
        if self.retries as f64 + 1.0 > common.maximum_reconnect_times.unwrap_or(10.0) {
            log::fail(&format!(
                "{}, Exceed the maximum reconnect times limit, stop retry",
                prefix()
            ));
            return false;
        }
        self.retries += 1;
        log::wait(&format!("{}, Reconnecting...", prefix()));
        true
    }
}

// Poll the signal handler before starting any clients. A script may interrupt
// during the first handshake or immediately after observing a readiness line.
async fn interruptible(
    work: impl std::future::Future<Output = i32>,
    summary: impl FnOnce() -> String,
) -> i32 {
    tokio::select! {
        biased;
        interrupt = tokio::signal::ctrl_c() => {
            if let Err(e) = interrupt {
                return exit_err(&e.to_string());
            }
            if log::tty() { let _ = log::line(""); }
            let _ = log::line(summary());
            130
        }
        code = work => code,
    }
}

pub async fn run(cmd: BenchCmd, scenario: Option<simulate::Scenario>) -> i32 {
    let stats = Arc::new(Stats::default());
    // A finite publish run still owes the caller an outcome. Do not leave an
    // unlimited workload running after its progress reader has exited.
    let bounded =
        matches!(&cmd, BenchCmd::Pub(c) if c.schedule.limit > 0 || c.props.split.is_some());
    let code = tokio::select! {
        biased;
        code = benchmark(cmd, &stats, scenario) => code,
        _ = stats.output_closed.notified(), if !bounded => 0,
    };
    if let Some(e) = stats.stdout_error.get() {
        // Each worker holds a receiver until its SDK disconnect completes.
        let _ = stats.shutdown.send(());
        stats.shutdown.closed().await;
        if e.kind() != io::ErrorKind::BrokenPipe {
            return exit_err(&format!("Cannot write to stdout: {e}"));
        }
    }
    code
}

async fn benchmark(cmd: BenchCmd, stats: &Arc<Stats>, scenario: Option<simulate::Scenario>) -> i32 {
    match cmd {
        BenchCmd::Conn(c) => {
            let count = c.bench.count;
            interruptible(conn(c, stats), || {
                format!("Connected total: {}/{count}", stats.connected.load(Relaxed))
            })
            .await
        }
        BenchCmd::Pub(c) => {
            let batch_items = c.props.batch.then_some(c.batch_items.unwrap_or(100));
            interruptible(publish(c, stats, batch_items, scenario), || {
                format!(
                    "{}, elapsed: {:.2}s",
                    stats.summary(batch_items),
                    stats.elapsed()
                )
            })
            .await
        }
        BenchCmd::Sub(c) => {
            let batch = c.sub.batch;
            interruptible(subscribe(c, stats), || {
                format!(
                    "{}, elapsed: {:.2}s",
                    stats.received(batch),
                    stats.elapsed()
                )
            })
            .await
        }
    }
}

async fn conn(c: BenchConnCmd, stats: &Arc<Stats>) -> i32 {
    let session = Session {
        keepalive: c.keepalive,
        connect_user_properties: c.user_properties.clone(),
        req_response_info: c.bench.req_response_info,
        inflight: 1,
        compact: true,
    };
    let p = match plan(c.common, c.bench, session) {
        Ok(p) => p,
        Err(e) => return exit_err(&e),
    };
    let count = p.opts.count;
    stats.line(format_args!(
        "❯  Starting connect benchmark, connections: {count}, req interval: {}ms",
        p.opts.interval
    ));
    let common = Arc::new(p.common.clone());
    let start = spawn_all(&p, stats, |_, id, client, mut el| {
        let (stats, common) = (stats.clone(), common.clone());
        async move {
            let _client = client;
            let mut state = ConnectionState::default();
            loop {
                match el.poll().await {
                    Ok(Event::ConnAck { .. }) => {
                        state.connected(&stats, count, &id);
                        state.retries = 0;
                    }
                    Ok(Event::Disconnect { code, reason }) => log::warn(&format!(
                        "Client ID: {id}, The Broker has actively disconnected, Reason: {reason} (Code: {code})"
                    )),
                    Ok(_) => {}
                    Err(e) => {
                        if !state.reconnect(&common, &stats, count, &id, e) {
                            stats.exhausted(count);
                            return;
                        }
                    }
                }
            }
        }
    })
    .await;
    if !all_connected(stats, count, start).await {
        return 1;
    }
    stats.start();
    stats.stopped.notified().await;
    1
}

async fn publish(
    c: BenchPubCmd,
    stats: &Arc<Stats>,
    batch_items: Option<u16>,
    scenario: Option<simulate::Scenario>,
) -> i32 {
    if c.batch_items.is_some() && !c.props.batch {
        return exit_err("-bi requires -b.");
    }
    let separator = match c.props.split.as_deref().map(batch::separator).transpose() {
        Ok(s) => s,
        Err(e) => return exit_err(&e),
    };
    let period = match publish_interval(c.schedule.message_interval) {
        Ok(period) => period,
        Err(e) => return exit_err(&e),
    };
    let session = Session {
        keepalive: c.schedule.keepalive,
        connect_user_properties: c.schedule.conn_user_properties,
        req_response_info: c.schedule.bench.req_response_info,
        inflight: c.schedule.max_inflight.min(u16::MAX as u32) as u16,
        compact: true,
    };
    let mut p = match plan(c.schedule.common, c.schedule.bench, session) {
        Ok(p) => p,
        Err(e) => return exit_err(&e),
    };
    // The shared profile can disable retries, which affects negotiated QoS 1 replay.
    let selection = match Connection::new(
        &p.common,
        &c.props,
        &c.topic,
        &mut p.session.connect_user_properties,
        true,
    ) {
        Ok(s) => s,
        Err(e) => return exit_err(&e),
    };
    let opts = match publish_options(&c.props.delivery, p.conn.v5) {
        Ok(o) => Arc::new(o),
        Err(e) => return exit_err(&e),
    };
    // Check the longest expanded topic before a worker saves its options or connects.
    if let Some(n) = batch_items {
        let last = p.opts.count;
        let id = bench_client_id(&p.base_id, last, last);
        let topic = topic_for(&c.topic, last, &id, p.common.username.as_deref());
        if let Err(e) = batch::publish::wire(&topic, p.conn.v5, &opts, n) {
            return exit_err(&e);
        }
    }
    let body = match publish_body(&c.props, c.message).await {
        Ok(bytes) => Bytes::from(bytes),
        Err(e) => return exit_err(&e),
    };
    let body = if let Some(n) = batch_items {
        match batch::publish::repeat(&body, n) {
            Ok(payload) => payload,
            Err(e) => return exit_err(&e),
        }
    } else {
        body
    };
    let (count, max_inflight) = (p.opts.count, c.schedule.max_inflight as usize);
    // Each client has its own cursor into one shared byte buffer. Keep trailing
    // empty records, and count the total once to bound the global reservation.
    let records = match separator
        .as_ref()
        .map(|re| batch::record_count(re, &body))
        .transpose()
    {
        Ok(n) => n,
        Err(e) => return exit_err(&e),
    };
    let mut limit = c.schedule.limit;
    if let Some(n) = records {
        let capacity = n * u64::from(count);
        stats.replay_capacity.store(capacity, Relaxed);
        if limit == 0 || limit > capacity {
            limit = capacity;
        }
    }
    let v5 = p.conn.v5;
    let has_alias = c.props.delivery.topic_alias.is_some();
    let action = if scenario.is_some() {
        "simulation"
    } else {
        "publish benchmark"
    };
    stats.line(format_args!(
        "❯  Starting {action}, connections: {count}, req interval: {}ms, message interval: {}ms",
        p.opts.interval, c.schedule.message_interval
    ));
    let common = Arc::new(p.common.clone());
    let username = p.common.username.clone();
    let start = spawn_all(&p, stats, |i, id, client, mut el| {
        let (stats, common, opts, body) = (stats.clone(), common.clone(), opts.clone(), body.clone());
        let topic = topic_for(&c.topic, i, &id, username.as_deref());
        let separator = separator.clone();
        let device = scenario.as_ref().map(|sc| sc.device(i, &id, username.as_deref()));
        async move {
            let (topic, mut opts) = if let Some(n) = batch_items {
                match batch::publish::wire(&topic, v5, &opts, n) {
                    Ok((topic, opts)) => (topic, Arc::new(opts)),
                    Err(e) => {
                        log::fail(&e);
                        stats.stop();
                        return;
                    }
                }
            } else { (topic, opts) };
            let mut device = device;
            let mut selection = selection;
            let mut remaining = records;
            let mut replay = separator.as_ref().map(|re| re.split(&body));
            let mut state = ConnectionState::default();
            let mut publish = client.bench_publisher(&topic, opts.qos);
            let mut window = max_inflight;
            let mut warned = false;
            let mut tick = interval(period);
            tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
            let mut pending = FuturesUnordered::new();
            let mut started = false;
            let mut connected_at = Instant::now();
            loop {
                let inflight = pending.len();
                if remaining == Some(0) && inflight == 0 { return; }
                let can_send = started && state.online && inflight < window && remaining != Some(0)
                    && (limit == 0 || stats.reserved.load(Relaxed) < limit);
                let sampling = device.as_ref().is_some_and(|d| d.sampling());
                tokio::select! {
                    biased;
                    Some(result) = pending.next(), if inflight > 0 => {
                        if state.online && inflight == window {
                            resume_publishing(&mut tick);
                        }
                        stats.settle(result, limit);
                    }
                    event = el.poll() => match event {
                        Ok(Event::ConnAck { session_present, properties, .. }) => {
                            if has_alias {
                                if state.seen_connack {
                                    Arc::make_mut(&mut opts).clear_alias();
                                    if let Some(device) = &mut device {
                                        device.clear_alias();
                                    }
                                } else if let Err(e) = opts.check_alias(&properties) {
                                    log::fail(&format!("Client ID: {id}, {e}"));
                                    stats.stop();
                                    return;
                                }
                            }
                            if device.is_some() {
                                window = properties.iter().find_map(|p| match p {
                                    Property::ReceiveMaximum(n) => Some(max_inflight.min(*n as usize)),
                                    _ => None,
                                }).unwrap_or(max_inflight);
                            }
                            if batch_items.is_some() {
                                let check = selection.check(session_present, &properties, &opts).and_then(|broker| {
                                    if opts.qos == 1 {
                                        window = max_inflight.min(broker.receive_maximum.unwrap_or(max_inflight));
                                    }
                                    batch::publish::check_size(&topic, &opts, body.len(), v5, broker.maximum)
                                });
                                if let Err(e) = check {
                                    log::fail(&e);
                                    stats.stop();
                                    return;
                                }
                            }
                            if started {
                                resume_publishing(&mut tick);
                            } else {
                                connected_at = Instant::now();
                            }
                            state.connected(&stats, count, &id);
                            state.retries = 0;
                        }
                        Ok(Event::Disconnect { code, reason }) => log::warn(&format!(
                            "Client ID: {id}, The Broker has actively disconnected, Reason: {reason} (Code: {code})"
                        )),
                        Ok(_) => {}
                        Err(e) => {
                            if !state.reconnect(&common, &stats, count, &id, e) {
                                // A worker going away must not strand any global -L slots.
                                // Acknowledgments already available were drained first.
                                for _ in 0..inflight {
                                    stats.settle(Err(PublishFailure::Unknown("connection lost".into())), limit);
                                }
                                stats.retire_publisher(count, remaining, limit);
                                return;
                            }
                        }
                    },
                    _ = stats.wait_for_start(), if !started => {
                        started = true;
                        tick.reset_after(first_delay(period, connected_at.elapsed()));
                    }
                    result = simulate::prepare(&mut device, &mut tick, &opts), if can_send || sampling => {
                        if let Err(e) = result {
                            let _ = stats.generation_error.set(e);
                            stats.stop();
                            return;
                        }
                        if !can_send { continue; }
                        let generated = device.as_mut().and_then(|d| d.pop_message());
                        if device.is_some() && generated.is_none() { continue; }
                        if stats.reserve(limit) {
                            let operation = if let Some(message) = generated {
                                // Generated messages may have different topics and QoS levels.
                                client.publish(&message.topic, message.body, &message.options)
                            } else {
                                let payload = match (&mut replay, &mut remaining) {
                                    (Some(items), Some(left)) => {
                                        *left -= 1;
                                        body.slice_ref(items.next().expect("counted file record"))
                                    }
                                    _ => body.clone(),
                                };
                                publish(payload, &opts)
                            };
                            match operation {
                                Ok(operation) => pending.push(operation.finish()),
                                Err(e) => stats.settle(Err(PublishFailure::Failed(e)), limit),
                            }
                            if !warned && window < max_inflight && pending.len() == window {
                                log::info(&format!("Client ID: {id}, broker Receive Maximum {window} reached"));
                                warned = true;
                            }
                        }
                    }
                }
            }
        }
    })
    .await;
    if !all_connected(stats, count, start).await {
        return 1;
    }
    let ready_at = stats.start();
    let failure = simulate::worker_failure(scenario.as_ref());
    tokio::pin!(failure);
    let mut progress_visible = false;
    let report_summary = |progress_visible: bool| {
        if progress_visible {
            stats.line("");
        }
        stats.line(stats.summary(batch_items));
    };
    let mut tick = interval(Duration::from_secs(1));
    tick.tick().await;
    let mut rate = Rate {
        time: ready_at,
        total: 0,
    };
    loop {
        tokio::select! {
            biased;
            error = &mut failure => {
                report_summary(progress_visible);
                return exit_err(&error);
            }
            _ = stats.finished.notified() => {
                report_summary(progress_visible);
                if let Some(sc) = &scenario {
                    if let Err(error) = sc.finish().await {
                        return exit_err(&error);
                    }
                }
                if let Some(error) = stats.generation_error.get() {
                    return exit_err(error);
                }
                if stats.total.load(Relaxed) != limit {
                    return 1;
                }
                if records.is_some() && c.schedule.limit != limit {
                    let file = c.props.file_read.as_ref().expect("split file").display();
                    log::success(&format!("All {limit} messages from the {file} have been successfully sent."));
                } else if batch_items.is_none() {
                    log::success(&format!("All {limit} messages have been sent, reaching the limit of {limit}."));
                }
                return 0;
            }
            _ = stats.stopped.notified() => {
                report_summary(progress_visible);
                if let Some(error) = stats.generation_error.get() {
                    return exit_err(error);
                }
                return 1;
            }
            _ = tick.tick() => {
                let total = stats.total.load(Relaxed);
                let speed = rate.sample(Instant::now(), total);
                let line = if let Some(items) = batch_items {
                    format!("{}, rate: {} items/s ({speed} packets/s)", stats.summary(batch_items), speed * u64::from(items))
                } else {
                    format!("Published total: {total}, message rate: {speed}/s")
                };
                if c.schedule.verbose {
                    stats.line(&line);
                } else {
                    stats.progress(&line);
                    progress_visible = log::interactive_enabled();
                }
            }
        }
    }
}

async fn subscribe(c: BenchSubCmd, stats: &Arc<Stats>) -> i32 {
    let batch = c.sub.batch;
    if batch {
        if let Err(e) = batch::validate_subscription(&c.common, &c.sub.qos, &c.topic) {
            return exit_err(&e);
        }
    }
    let session = Session {
        keepalive: 30,
        connect_user_properties: c.conn_user_properties.clone(),
        req_response_info: c.bench.req_response_info,
        inflight: 1,
        compact: false,
    };
    let p = match plan(c.common, c.bench, session) {
        Ok(p) => p,
        Err(e) => return exit_err(&e),
    };
    let props = match client::user_properties(&c.sub.user_properties) {
        Ok(users) => subscribe_properties(&users, c.sub.subscription_identifier.first(), p.conn.v5),
        Err(e) => return exit_err(&e),
    };
    let count = p.opts.count;
    // Only decimal digits vary across clients. The last index covers the
    // longest expansion and the same wildcard positions before the first save.
    let last_id = bench_client_id(&p.base_id, count, count);
    for topic in &c.topic {
        let filter = topic_for(topic, count, &last_id, p.common.username.as_deref());
        if !crate::commands::valid_filter(&filter, p.conn.v5) {
            return exit_err(&format!("Error: Invalid topic {topic}"));
        }
    }
    stats.line(format_args!(
        "❯  Starting subscribe benchmark, connections: {count}, req interval: {}ms, topic: {}",
        p.opts.interval,
        c.topic.join(", ")
    ));
    let common = Arc::new(p.common.clone());
    let username = p.common.username.clone();
    let filter_count = u64::from(count) * c.topic.len() as u64;
    let v5 = p.conn.v5;
    let start = spawn_all(&p, stats, |i, id, client, mut el| {
        let (stats, common, props) = (stats.clone(), common.clone(), props.clone());
        let topics: Vec<String> = c
            .topic
            .iter()
            .map(|t| topic_for(t, i, &id, username.as_deref()))
            .collect();
        let subs = subscriptions(&topics, &c.sub);
        async move {
            let mut state = ConnectionState::default();
            let mut granted = None;
            loop {
                match el.poll().await {
                    Ok(Event::ConnAck { session_present, .. }) => {
                        state.connected(&stats, count, &id);
                        if let Some(accepted) = granted.filter(|&n| session_present && n > 0) {
                            state.retries = 0;
                            stats.subscribed(accepted, count);
                            continue;
                        }
                        granted = None;
                        if let Err(e) = client.subscribe(&subs, props.clone()).await {
                            log::fail(&e);
                            stats.stop();
                            return;
                        }
                    }
                    Ok(Event::SubAck(codes)) => {
                        if granted.is_some() {
                            continue;
                        }
                        for (sub, code) in subs.iter().zip(&codes) {
                            if let Err(reason) = code {
                                log::fail(&format!(
                                    "Client ID: {id}, Subscription negated to {:?} with code {reason}",
                                    sub.topic_filter
                                ));
                            }
                        }
                        let accepted = codes.iter().filter(|code| code.is_ok()).count() as u64;
                        if accepted > 0 {
                            state.retries = 0;
                        }
                        granted = Some(accepted);
                        stats.subscribed(accepted, count);
                    }
                    Ok(Event::Publish(m)) if batch => {
                        match batch::decode(&m, v5, batch::PROTOCOL, false) {
                            Some(b) if b.items.is_ok() => {
                                stats.batch_packets.fetch_add(1, Relaxed);
                                stats.total.fetch_add(u64::from(b.count.expect("validated batch")), Relaxed);
                            }
                            Some(_) => { stats.failed.fetch_add(1, Relaxed); }
                            None => { stats.ordinary.fetch_add(1, Relaxed); }
                        }
                    }
                    Ok(Event::Publish(_)) => {
                        stats.total.fetch_add(1, Relaxed);
                    }
                    Ok(Event::Disconnect { code, reason }) => log::warn(&format!(
                        "Client ID: {id}, The Broker has actively disconnected, Reason: {reason} (Code: {code})"
                    )),
                    Ok(_) => {}
                    Err(e) => {
                        // Remove the online count only once across failed connection
                        // attempts. CONNACK decides whether the last grant still applies.
                        if let Some(accepted) = granted.filter(|_| state.online) {
                            stats.unsubscribed(accepted);
                        }
                        if !state.reconnect(&common, &stats, count, &id, e) {
                            stats.exhausted(count);
                            return;
                        }
                    }
                }
            }
        }
    })
    .await;
    if !all_connected(stats, count, start).await {
        return 1;
    }
    while stats.subscribed.load(Acquire) < count as u64 {
        if stats.aborted.load(Relaxed) {
            return 1;
        }
        sleep(Duration::from_millis(5)).await;
    }
    let granted = stats.granted.load(Relaxed);
    if granted == 0 {
        return 1;
    }
    if granted == filter_count {
        log::success("All connections subscribed");
    } else {
        log::warn(&format!(
            "Subscribed {granted} of {filter_count} subscriptions"
        ));
    }
    let ready_at = stats.start();
    let mut tick = interval(Duration::from_secs(1));
    tick.tick().await;
    let mut rate = Rate {
        time: ready_at,
        total: 0,
    };
    loop {
        tokio::select! {
            _ = stats.stopped.notified() => return 1,
            _ = tick.tick() => {
                let total = stats.total.load(Relaxed);
                let line = format!("{}, rate: {}{}/s", stats.received(batch), rate.sample(Instant::now(), total), if batch { " items" } else { "" });
                if c.verbose { stats.line(&line) } else { stats.progress(&line) }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn retired_cursors_stop_replay_only_when_the_limit_is_unreachable() {
        let stats = Stats::default();
        stats.replay_capacity.store(12, Relaxed);
        stats.start();
        stats.retire_publisher(3, Some(3), 9);
        assert!(!stats.aborted.load(Relaxed));
        stats.retire_publisher(3, Some(1), 9);
        assert!(stats.aborted.load(Relaxed));

        let full = Stats::default();
        full.replay_capacity.store(8, Relaxed);
        full.start();
        full.retire_publisher(2, Some(1), 8);
        assert!(full.aborted.load(Relaxed));
    }

    #[tokio::test]
    async fn only_readiness_releases_waiting_and_late_publishers() {
        let stats = Arc::new(Stats::default());
        let coordinator = stats.clone();
        let waiting = stats.wait_for_start();
        tokio::pin!(waiting);
        assert!(waiting.as_mut().now_or_never().is_none());
        drop(coordinator);
        assert!(waiting.as_mut().now_or_never().is_none());
        stats.start();
        assert!(waiting.as_mut().now_or_never().is_some());
        assert!(stats.wait_for_start().now_or_never().is_some());
    }

    #[test]
    fn paced_publishers_keep_the_connection_phase_without_catching_up() {
        let period = Duration::from_micros(1250);
        assert_eq!(first_delay(period, Duration::ZERO), period);
        assert_eq!(first_delay(period, period * 10_000), period);
        assert_eq!(
            first_delay(period, period * 10_000 + Duration::from_micros(200)),
            Duration::from_micros(1050)
        );
    }

    #[test]
    fn publish_runtime_accounts_for_target_rate_and_effective_payload() {
        use crate::cli::{Cli, Cmd};
        use clap::Parser;

        let cli = Cli::try_parse_from(["mqttx", "bench", "pub", "-t", "test"]).unwrap();
        let Cmd::Bench(BenchCmd::Pub(mut c)) = cli.cmd else {
            unreachable!()
        };
        c.schedule.bench.count = 100;
        c.schedule.message_interval = 0.0; // The CLI treats zero as one millisecond.
        assert!(use_current_thread(&c));
        c.schedule.message_interval = 0.5;
        assert!(!use_current_thread(&c));
        c.schedule.bench.count = 50;
        assert!(use_current_thread(&c));
        c.props.payload_size = Some("8KB".into());
        assert!(!use_current_thread(&c));
        c.message = "explicit message".into();
        assert!(use_current_thread(&c));
        c.props.file_read = Some(std::env::current_exe().unwrap());
        assert!(!use_current_thread(&c));
        c.props.file_read = None;
        c.message = "a".repeat(8192);
        assert!(!use_current_thread(&c));
    }

    #[tokio::test(start_paused = true)]
    async fn resuming_a_publisher_keeps_future_ticks_and_drops_overdue_ones() {
        let period = Duration::from_millis(120);
        let mut tick = interval(period);
        tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
        let first = tick.tick().await;

        // A prompt ACK frees a slot before the next publish is due.
        tokio::time::advance(Duration::from_millis(20)).await;
        resume_publishing(&mut tick);
        assert_eq!(tick.tick().await, first + period);

        // A slow ACK or reconnect would otherwise release two sends close together.
        tokio::time::advance(Duration::from_millis(344)).await;
        let resumed = tokio::time::Instant::now();
        resume_publishing(&mut tick);
        assert_eq!(tick.tick().await, resumed + period);
        assert_eq!(tick.tick().await, resumed + period * 2);
    }

    #[test]
    fn supports_fractional_milliseconds() {
        assert_eq!(publish_interval(0.1).unwrap(), Duration::from_micros(100));
        assert_eq!(publish_interval(1.25).unwrap(), Duration::from_micros(1250));
        for bad in [-1.0, f64::INFINITY, f64::NAN, 1e-9] {
            assert!(publish_interval(bad).is_err());
        }
    }

    #[test]
    fn samples_use_actual_elapsed_time() {
        let start = Instant::now();
        let mut rate = Rate {
            time: start,
            total: 0,
        };
        assert_eq!(rate.sample(start + Duration::from_millis(1500), 120), 80);
        assert_eq!(rate.sample(start + Duration::from_millis(1750), 150), 120);
    }
}
