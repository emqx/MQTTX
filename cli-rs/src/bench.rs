// bench conn / pub / sub. Each connection is one tokio task (no thread per connection).
use crate::cli::{BenchConnCmd, BenchOpts, BenchPubCmd, BenchSubCmd, Common, Session};
use crate::client::{self, Event};
use crate::commands::{exit_err, publish_options, resolve, subscribe_properties, subscriptions};
use crate::{log, payload};
use bytes::Bytes;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering::Relaxed};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::time::{interval, sleep, MissedTickBehavior};

#[derive(Default)]
struct Stats {
    connected: AtomicU64,
    subscribed: AtomicU64,
    total: AtomicU64,
    failed: AtomicU64,
    inflight: AtomicU64,
    /// Messages handed to a client so far; reserving here keeps -L exact across tasks.
    reserved: AtomicU64,
    /// Set once every connection is up; publishing starts then, like the Node edition.
    started: AtomicBool,
    done: AtomicBool,
}

/// getBenchClientId: replace %i, or append _index when there are several clients.
fn bench_client_id(base: &str, i: u32, count: u32) -> String {
    if base.contains("%i") {
        base.replace("%i", &i.to_string())
    } else if count > 1 {
        format!("{base}_{i}")
    } else {
        base.to_string()
    }
}

fn topic_for(t: &str, i: u32, client_id: &str, username: Option<&str>) -> String {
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
    Ok(Plan { base_id: conn.client_id.clone(), common, session, conn, opts: bench })
}

/// Connects clients one by one at --interval. `run` drives each client after creation.
async fn spawn_all<F, Fut>(p: &Plan, stats: &Arc<Stats>, run: F) -> Instant
where
    F: Fn(u32, String, client::Client, client::EventLoop) -> Fut,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let start = Instant::now();
    // A fixed-rate ticker keeps the average spacing at --interval even when the OS timer is coarse.
    let mut pace = interval(Duration::from_millis(p.opts.interval.max(1)));
    for i in 1..=p.opts.count {
        if p.opts.interval > 0 {
            pace.tick().await;
        }
        let id = bench_client_id(&p.base_id, i, p.opts.count);
        let conn = client::Conn { client_id: id.clone(), ..clone_conn(&p.conn) };
        match client::create(&p.common, &p.session, &conn) {
            Ok((c, el)) => {
                log::interactive(&format!("…  [{}/{}] - Connecting...", stats.connected.load(Relaxed), p.opts.count));
                tokio::spawn(run(i, id, c, el));
            }
            Err(e) => {
                log::s_fail(&e);
                std::process::exit(1);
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

async fn all_connected(stats: &Stats, count: u32, start: Instant) {
    while stats.connected.load(Relaxed) < count as u64 {
        sleep(Duration::from_millis(5)).await;
    }
    if log::tty() {
        println!();
    }
    log::s_success(&format!("Created {count} connections in {}s", start.elapsed().as_millis() as f64 / 1000.0));
}

/// Shared per-connection event handling: connection count, reconnects and errors.
fn on_connack(stats: &Stats, connected_once: &mut bool, count: u32, id: &str) {
    if !*connected_once {
        *connected_once = true;
        let n = stats.connected.fetch_add(1, Relaxed) + 1;
        log::interactive(&format!("✔  [{n}/{count}] - Connected"));
    } else {
        log::s_success(&format!("[{}/{count}] - Client ID: {id}, Reconnected", stats.connected.load(Relaxed)));
    }
}

async fn on_error(common: &Common, stats: &Stats, retries: &mut u32, count: u32, id: &str, e: &str) -> bool {
    log::s_fail(&format!("[{}/{count}] - Client ID: {id}, Error: {e}", stats.connected.load(Relaxed)));
    let max = common.maximum_reconnect_times.unwrap_or(10);
    if common.reconnect_period == 0 || *retries >= max {
        if *retries >= max {
            log::s_fail(&format!(
                "[{}/{count}] - Client ID: {id}, Exceed the maximum reconnect times limit, stop retry",
                stats.connected.load(Relaxed)
            ));
        }
        return false;
    }
    *retries += 1;
    sleep(Duration::from_millis(common.reconnect_period)).await;
    log::s_await(&format!("[{}/{count}] - Client ID: {id}, Reconnecting...", stats.connected.load(Relaxed)));
    true
}

pub async fn conn(c: BenchConnCmd) -> i32 {
    let session = Session {
        keepalive: c.keepalive,
        connect_user_properties: c.user_properties.clone(),
        req_response_info: c.bench.req_response_info,
        inflight: 1,
    };
    let p = match plan(c.common, c.bench, session) {
        Ok(p) => p,
        Err(e) => return exit_err(&e),
    };
    let count = p.opts.count;
    log::running(&format!("Starting connect benchmark, connections: {count}, req interval: {}ms", p.opts.interval));
    let stats = Arc::new(Stats::default());
    let common = Arc::new(p.common.clone());
    let start = spawn_all(&p, &stats, |_, id, client, mut el| {
        let (stats, common) = (stats.clone(), common.clone());
        async move {
            let _client = client;
            let (mut once, mut retries) = (false, 0);
            loop {
                match el.poll().await {
                    Ok(Event::ConnAck { .. }) => {
                        retries = 0;
                        on_connack(&stats, &mut once, count, &id)
                    }
                    Ok(_) => {}
                    Err(e) => {
                        if !on_error(&common, &stats, &mut retries, count, &id, &e).await {
                            return;
                        }
                    }
                }
            }
        }
    })
    .await;
    all_connected(&stats, count, start).await;
    log::wait("Press Ctrl+C to disconnect and exit");
    let _ = tokio::signal::ctrl_c().await;
    0
}

pub async fn publish(c: BenchPubCmd) -> i32 {
    let session = Session {
        keepalive: c.keepalive,
        connect_user_properties: c.conn_user_properties.clone(),
        req_response_info: c.bench.req_response_info,
        inflight: c.max_inflight.min(u16::MAX as u32) as u16,
    };
    let p = match plan(c.common, c.bench, session) {
        Ok(p) => p,
        Err(e) => return exit_err(&e),
    };
    let opts = match publish_options(&c.props, p.conn.v5) {
        Ok(o) => Arc::new(o),
        Err(e) => return exit_err(&e),
    };
    let body = match &c.props.payload_size {
        Some(s) if c.message == "Hello From MQTTX CLI" => match payload::parse_size(s) {
            Ok(n) => payload::random_payload(n),
            Err(e) => return exit_err(&e),
        },
        _ => c.message.clone().into_bytes(),
    };
    let body = Bytes::from(body);
    let (count, limit, max_inflight) = (p.opts.count, c.limit, c.max_inflight as u64);
    log::running(&format!(
        "Starting publish benchmark, connections: {count}, req interval: {}ms, message interval: {}ms",
        p.opts.interval, c.message_interval
    ));
    let stats = Arc::new(Stats::default());
    let common = Arc::new(p.common.clone());
    let username = p.common.username.clone();
    let start = spawn_all(&p, &stats, |i, id, client, mut el| {
        let (stats, common, opts, body) = (stats.clone(), common.clone(), opts.clone(), body.clone());
        let topic = topic_for(&c.topic, i, &id, username.as_deref());
        let message_interval = c.message_interval.max(1);
        async move {
            let client = Arc::new(client);
            let mine = Arc::new(AtomicU64::new(0));
            let ready = Arc::new(AtomicBool::new(false));
            // Publisher: one message per --message-interval while connected.
            {
                let (client, stats, mine, ready, opts) =
                    (client.clone(), stats.clone(), mine.clone(), ready.clone(), opts.clone());
                tokio::spawn(async move {
                    let mut tick = interval(Duration::from_millis(message_interval));
                    tick.set_missed_tick_behavior(MissedTickBehavior::Skip);
                    loop {
                        tick.tick().await;
                        if stats.done.load(Relaxed) || !stats.started.load(Relaxed) || !ready.load(Relaxed) {
                            continue;
                        }
                        if mine.load(Relaxed) >= max_inflight {
                            continue;
                        }
                        if limit > 0 && stats.reserved.fetch_add(1, Relaxed) >= limit {
                            stats.reserved.fetch_sub(1, Relaxed);
                            continue;
                        }
                        mine.fetch_add(1, Relaxed);
                        stats.inflight.fetch_add(1, Relaxed);
                        if client.publish(&topic, body.clone(), &opts).await.is_err() {
                            mine.fetch_sub(1, Relaxed);
                            stats.inflight.fetch_sub(1, Relaxed);
                            stats.failed.fetch_add(1, Relaxed);
                        }
                    }
                });
            }
            let qos = opts.qos;
            let (mut once, mut retries) = (false, 0);
            loop {
                match el.poll().await {
                    Ok(Event::ConnAck { .. }) => {
                        retries = 0;
                        ready.store(true, Relaxed);
                        on_connack(&stats, &mut once, count, &id)
                    }
                    Ok(Event::SentQos0) if qos == 0 => {
                        mine.fetch_sub(1, Relaxed);
                        stats.inflight.fetch_sub(1, Relaxed);
                        stats.total.fetch_add(1, Relaxed);
                    }
                    Ok(Event::Acked { reason }) => {
                        mine.fetch_sub(1, Relaxed);
                        stats.inflight.fetch_sub(1, Relaxed);
                        match reason {
                            None => stats.total.fetch_add(1, Relaxed),
                            Some(_) => stats.failed.fetch_add(1, Relaxed),
                        };
                    }
                    Ok(_) => {}
                    Err(e) => {
                        ready.store(false, Relaxed);
                        // Unacknowledged messages of this connection are lost with it (clean start).
                        let lost = mine.swap(0, Relaxed);
                        stats.inflight.fetch_sub(lost, Relaxed);
                        stats.failed.fetch_add(lost, Relaxed);
                        if !on_error(&common, &stats, &mut retries, count, &id, &e).await {
                            return;
                        }
                    }
                }
            }
        }
    })
    .await;
    all_connected(&stats, count, start).await;
    let ready_at = Instant::now();
    stats.started.store(true, Relaxed);
    let stats2 = stats.clone();
    let summary = move || {
        let (t, f) = (stats2.total.load(Relaxed), stats2.failed.load(Relaxed));
        format!("Published total: {t}{}", if f > 0 { format!(", failed: {f}") } else { String::new() })
    };
    let mut tick = interval(Duration::from_secs(1));
    tick.tick().await;
    let mut last = 0u64;
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                if log::tty() { println!(); }
                println!("{}, elapsed: {:.2}s", summary(), ready_at.elapsed().as_secs_f64());
                return 130;
            }
            _ = tick.tick() => {
                let total = stats.total.load(Relaxed);
                let line = format!("Published total: {total}, message rate: {}/s", total - last);
                last = total;
                if c.verbose { println!("{line}") } else { log::interactive(&line) }
                let (failed, sent) = (stats.failed.load(Relaxed), total + stats.failed.load(Relaxed));
                if limit > 0 && sent >= limit {
                    stats.done.store(true, Relaxed);
                    sleep(Duration::from_secs(1)).await;
                    if log::tty() { println!(); }
                    if failed > 0 {
                        log::fail(&format!("{failed} of {sent} messages failed to publish."));
                        return 1;
                    }
                    log::success(&format!("All {total} messages have been sent, reaching the limit of {limit}."));
                    return 0;
                }
            }
        }
    }
}

pub async fn subscribe(c: BenchSubCmd) -> i32 {
    let session = Session {
        keepalive: 30,
        connect_user_properties: c.conn_user_properties.clone(),
        req_response_info: c.bench.req_response_info,
        inflight: 1,
    };
    let p = match plan(c.common, c.bench, session) {
        Ok(p) => p,
        Err(e) => return exit_err(&e),
    };
    let props = match subscribe_properties(&c.sub) {
        Ok(v) => v.filter(|_| p.conn.v5),
        Err(e) => return exit_err(&e),
    };
    let count = p.opts.count;
    log::running(&format!(
        "Starting subscribe benchmark, connections: {count}, req interval: {}ms, topic: {}",
        p.opts.interval,
        c.topic.join(",")
    ));
    let stats = Arc::new(Stats::default());
    let common = Arc::new(p.common.clone());
    let username = p.common.username.clone();
    let start = spawn_all(&p, &stats, |i, id, client, mut el| {
        let (stats, common, props) = (stats.clone(), common.clone(), props.clone());
        let topics: Vec<String> = c.topic.iter().map(|t| topic_for(t, i, &id, username.as_deref())).collect();
        let subs = subscriptions(&topics, &c.sub);
        async move {
            let (mut once, mut retries, mut subscribed) = (false, 0, false);
            loop {
                match el.poll().await {
                    Ok(Event::ConnAck { .. }) => {
                        retries = 0;
                        on_connack(&stats, &mut once, count, &id);
                        if client.subscribe(&subs, props.clone()).await.is_err() {
                            return;
                        }
                    }
                    Ok(Event::SubAck(codes)) => {
                        for (s, code) in subs.iter().zip(&codes) {
                            if let Err(r) = code {
                                log::s_fail(&format!(
                                    "Client ID: {id}, Subscription negated to \"{}\" with code {r}",
                                    s.topic
                                ));
                            }
                        }
                        if !subscribed {
                            subscribed = true;
                            stats.subscribed.fetch_add(1, Relaxed);
                        }
                    }
                    Ok(Event::Publish(_)) => {
                        stats.total.fetch_add(1, Relaxed);
                    }
                    Ok(_) => {}
                    Err(e) => {
                        if !on_error(&common, &stats, &mut retries, count, &id, &e).await {
                            return;
                        }
                    }
                }
            }
        }
    })
    .await;
    all_connected(&stats, count, start).await;
    while stats.subscribed.load(Relaxed) < count as u64 {
        sleep(Duration::from_millis(5)).await;
    }
    log::s_success("All connections subscribed");
    let mut tick = interval(Duration::from_secs(1));
    tick.tick().await;
    let mut last = 0u64;
    loop {
        tokio::select! {
            _ = tokio::signal::ctrl_c() => {
                if log::tty() { println!(); }
                println!("Received total: {}", stats.total.load(Relaxed));
                return 130;
            }
            _ = tick.tick() => {
                let total = stats.total.load(Relaxed);
                let line = format!("Received total: {total}, rate: {}/s", total - last);
                last = total;
                if c.verbose { println!("{line}") } else { log::interactive(&line) }
            }
        }
    }
}
