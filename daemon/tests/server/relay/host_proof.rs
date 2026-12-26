//! Disposable host stays resident. Each measured client runs once in a fresh test process.
use super::*;
use futures_util::stream::FuturesUnordered;
use std::collections::BTreeMap;
use std::ops::Range;
use std::path::Path;
use std::process::Stdio;
use std::time::{SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt as _, AsyncReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::process::Command;
use tokio::time::sleep_until;

const CHILD: &str = "PLXD_HOST_PROOF_ATTEMPT";
const MARKER: &str = "host-proof-child ";

fn emit(stage: &str, data: serde_json::Value) {
    println!(
        "{MARKER}{}",
        serde_json::json!({"stage":stage,"data":data,"pid":std::process::id()})
    );
}

/// Names the gate that runs next. `relay/scripts/host-proof.mjs` fails a host that skipped one, and
/// says which one a host failed at.
fn gate(name: &str) {
    eprintln!("host-proof gate {name}");
}

/// Prints a result for that script in one write, so nothing a client or the relay prints meanwhile
/// lands inside the line.
fn report(name: &str, value: &serde_json::Value) {
    let line = format!("host-proof {name} {value}\n");
    eprint!("{line}");
}

#[tokio::test]
async fn client_attempt() {
    let Ok(config) = std::env::var(CHILD) else {
        return;
    };
    // Clients overlap, so a panic is told apart from the others' only in this client's result.
    let print = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |panic| {
        emit("panicked", serde_json::json!(panic.to_string()));
        print(panic);
    }));
    let config: serde_json::Value = serde_json::from_str(&config).unwrap();
    let text = |key: &str| config[key].as_str().unwrap();
    relay::sign_in(
        std::env::var("PLXD_TEST_RELAY_URL").unwrap(),
        std::env::var("PLXD_TEST_RELAY_TOKEN").unwrap(),
    );
    relay::host_proof_client(config["candidate"] == true);
    emit("started", serde_json::Value::Null);
    let route = text("route").to_owned();
    let intent = Instant::now();
    let dialed = remote::dial(
        std::slice::from_ref(&route),
        text("pin"),
        Path::new(text("dir")),
    )
    .await
    .unwrap();
    emit(
        "connected",
        serde_json::json!({"networkMs":intent.elapsed().as_secs_f64()*1000.0}),
    );
    let mut app = App::bridged(dialed.socket);
    assert!(app.initialize().await["result"].is_object());
    emit("initialized", serde_json::Value::Null);
    app.send(r#"{"jsonrpc":"2.0","id":2,"method":"events/subscribe","params":{"after":0}}"#)
        .await;
    while !app.next().await.contains(r#""method":"events/event""#) {}
    emit("replayed", serde_json::Value::Null);
    let mut health = Vec::new();
    for _ in 0..50 {
        let started = Instant::now();
        app.send(r#"{"jsonrpc":"2.0","id":9,"method":"host/health","params":{}}"#)
            .await;
        loop {
            let answer: serde_json::Value = serde_json::from_str(&app.next().await).unwrap();
            if answer["id"] == 9 {
                assert!(answer["result"].is_object());
                break;
            }
        }
        health.push(started.elapsed().as_secs_f64() * 1000.0);
    }
    emit("complete", serde_json::json!({"healthMs":health}));
}

/// Parent's clock starts before spawn and records received readiness markers, including launch/IPC.
async fn attempt(route: &str, pin: &str, dir: &Path, candidate: bool) -> serde_json::Value {
    let intent = Instant::now();
    let mut child = Command::new(std::env::current_exe().unwrap())
        .args([
            "--exact",
            "relay::host_proof::client_attempt",
            "--nocapture",
            "--test-threads=1",
        ])
        .env(
            CHILD,
            serde_json::json!({"route":route,"pin":pin,"dir":dir,"candidate":candidate})
                .to_string(),
        )
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::inherit())
        .kill_on_drop(true)
        .spawn()
        .unwrap();
    let mut sample = serde_json::json!({"candidate":candidate,"pid":child.id()});
    let mut panicked = None;
    let mut lines = BufReader::new(child.stdout.take().unwrap()).lines();
    while let Some(line) = lines.next_line().await.unwrap() {
        let Some((_, record)) = line.split_once(MARKER) else {
            continue;
        };
        let record: serde_json::Value = serde_json::from_str(record).unwrap();
        assert_eq!(record["pid"].as_u64(), child.id().map(u64::from));
        let field = match record["stage"].as_str().unwrap() {
            "started" => "launchToChildMs",
            "connected" => "launchToReadyMs",
            "initialized" => "launchToInitializeMs",
            "replayed" => "launchToActualReplayMs",
            "complete" => {
                sample["healthMs"] = record["data"]["healthMs"].clone();
                continue;
            }
            "panicked" => {
                panicked.get_or_insert(record["data"].clone());
                continue;
            }
            _ => panic!("unknown proof child stage"),
        };
        sample[field] = serde_json::json!(intent.elapsed().as_secs_f64() * 1000.0);
        if field == "launchToReadyMs" {
            sample["networkMs"] = record["data"]["networkMs"].clone();
        }
    }
    let status = child.wait().await.unwrap();
    if !status.success() || sample["healthMs"].as_array().is_none_or(|s| s.len() != 50) {
        let exit = format!("client exit {status}, incomplete markers/RPCs");
        sample["failure"] = panicked.unwrap_or(serde_json::json!(exit));
    }
    sample
}

/// The pairs of clients this host runs, such as `0..15` of its delay's 30.
fn pairs() -> Range<usize> {
    let pairs = std::env::var("PLX_HOST_PROOF_PAIRS").expect("run through host-proof.mjs");
    let (first, end) = pairs.split_once("..").unwrap();
    first.parse().unwrap()..end.parse().unwrap()
}

/// When each stream was opened to this host. Its relay refuses the 31st in 60 s (`LIMITS.opens` in
/// relay/src/host.ts). Here the next one waits until fewer than 20 came in the last 60 s, so the
/// relay never has to (PLX-1886).
#[derive(Default)]
struct Opens {
    at: Vec<Instant>,
    /// How many of them the proof asked for. Any others are second ones by the same client.
    dials: usize,
}

impl Opens {
    fn count(&mut self) {
        self.at.push(Instant::now());
        self.dials += 1;
    }

    /// When the next one may come, once there were 20. The 61st second is for one that gets to the
    /// relay sooner after its start than an earlier one did.
    fn room_at(&self) -> Option<Instant> {
        let oldest = self.at.len().checked_sub(20)?;
        Some(self.at[oldest] + Duration::from_secs(61))
    }

    /// Waits until the next one may come, and counts it.
    async fn wait(&mut self) {
        if let Some(room) = self.room_at() {
            sleep_until(room).await;
        }
        self.count();
    }

    /// Adds those the relay counted that aren't here yet. A client opens a second stream when its
    /// first ends before the host joined it, which PLX-1605 did to every candidate.
    fn recount(&mut self, limits: &serde_json::Value) {
        let all: usize = limits["opens"]["all"].as_u64().unwrap().try_into().unwrap();
        self.at.resize(self.at.len().max(all), Instant::now());
        // Each time, so the script knows both numbers for a host it had to stop (PLX-1912).
        report("opens", &serde_json::json!({"all":all,"dials":self.dials}));
    }

    /// Waits until `due`, or this host's first turn after it that has room, and counts the client
    /// that starts then.
    async fn wait_turn(&mut self, due: Instant, host: &str) {
        // Asked a second ahead, so the answer is here by `due`. If one fails, the next ask makes up
        // for it.
        sleep_until(due - Duration::from_secs(1)).await;
        if let Ok(limits) = relay::host_proof_limits(host).await {
            self.recount(&limits);
        }
        let start = match self.room_at() {
            Some(room) if room > due => turn(room),
            _ => due,
        };
        sleep_until(start).await;
        self.count();
    }
}

/// This host's first turn at or after `from`. The proof's hosts share a runner, so their clients
/// take turns to start, each host once in 3 s, instead of all starting at once.
fn turn(from: Instant) -> Instant {
    let turn = std::env::var("PLX_HOST_PROOF_TURN_MS").expect("run through host-proof.mjs");
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap();
    let from_epoch = now + from.saturating_duration_since(Instant::now());
    let wait = (turn.parse::<u128>().unwrap() + 3000 - from_epoch.as_millis() % 3000) % 3000;
    from + Duration::from_millis(wait.try_into().unwrap())
}

/// Runs `pairs` of clients on the one host and returns how many clients failed. One starts every
/// 3 s without waiting for the last to end, since a client mostly waits for the network (PLX-1813).
/// So they overlap, and each sample prints when its client ends. None starts while `opens` is full.
async fn run_samples(
    route: &str,
    pin: &str,
    dir: &Path,
    pairs: Range<usize>,
    opens: &mut Opens,
) -> usize {
    let host = route.strip_prefix("relay:").unwrap();
    let mut failures = 0;
    // Polled here, not spawned, so a panic in one attempt drops the others and kills their clients.
    let mut running = FuturesUnordered::new();
    let mut due = turn(Instant::now());
    for pair in pairs {
        for candidate in if pair % 2 == 0 {
            [false, true]
        } else {
            [true, false]
        } {
            let next = opens.wait_turn(due, host);
            tokio::pin!(next);
            loop {
                tokio::select! {
                    () = &mut next => break,
                    Some(failed) = running.next() => failures += usize::from(failed),
                }
            }
            // Counted from this start, not the planned one, so a stall moves the later starts back
            // and never bunches them.
            due = Instant::now() + Duration::from_secs(3);
            running.push(async move {
                let sample = attempt(route, pin, dir, candidate).await;
                let failed = !sample["failure"].is_null();
                let sample = serde_json::json!({"pair":pair,"sample":sample});
                report("sample", &sample);
                failed
            });
        }
    }
    while let Some(failed) = running.next().await {
        failures += usize::from(failed);
    }
    failures
}

/// What `host` holds for its clients, by name: plxd's own counts, the tasks and sockets of this
/// process, which plxd runs in, and the relay's counts.
async fn held(host: &str) -> BTreeMap<String, usize> {
    let [ours, relays] = relay::host_proof_held(host).await.unwrap();
    let mut held = BTreeMap::new();
    for (end, counts) in [("plxd", ours), ("relay", relays)] {
        for (name, count) in counts.as_object().unwrap() {
            let count = count.as_u64().unwrap().try_into().unwrap();
            held.insert(format!("{end} {name}"), count);
        }
    }
    let tasks = tokio::runtime::Handle::current().metrics();
    held.insert("plxd tasks".to_owned(), tasks.num_alive_tasks());
    let files = std::fs::read_dir("/proc/self/fd").unwrap();
    let sockets = files
        .filter_map(|file| std::fs::read_link(file.unwrap().path()).ok())
        .filter(|file| file.to_string_lossy().starts_with("socket:"));
    held.insert("plxd sockets".to_owned(), sockets.count());
    held
}

/// [`held`], once it has no stream and stayed the same for a second, so nothing of the gates'
/// clients is left in it. Staying the same isn't enough. A last stream that ends a second late is
/// in both readings with its tasks, which the host then seems to lose by the end (PLX-1912).
async fn held_at_rest(host: &str) -> BTreeMap<String, usize> {
    let deadline = Instant::now() + PATIENCE;
    let mut last = held(host).await;
    loop {
        sleep(Duration::from_secs(1)).await;
        let now = held(host).await;
        let streams = now.iter().filter(|(name, _)| name.ends_with("streams"));
        let left: BTreeMap<_, _> = streams.filter(|(_, count)| **count != 0).collect();
        if left.is_empty() && now == last {
            return now;
        }
        if Instant::now() >= deadline {
            assert!(!left.is_empty(), "was {last:?}, now {now:?}");
            // As `let_go` does, so the script names this leak too.
            let none: BTreeMap<_, _> = left.keys().map(|name| (name, 0)).collect();
            report("held", &serde_json::json!({"before":none,"after":left}));
            panic!("the gates' clients are gone, but not their streams: {left:?}");
        }
        last = now;
    }
}

/// Waits until `host` holds what it held `before` its clients. PLX-1605's leak of one stream per
/// client failed a client only from the 22nd on, when 16 were stuck. A host now runs 30, half of
/// them on that route, so all could pass with such a leak. Here one stuck stream fails (PLX-1886).
async fn let_go(host: &str, before: &BTreeMap<String, usize>) {
    let deadline = Instant::now() + PATIENCE;
    let mut after = held(host).await;
    while after != *before && Instant::now() < deadline {
        // Not more often: the relay takes 120 requests a minute from one address for a host.
        sleep(Duration::from_millis(500)).await;
        after = held(host).await;
    }
    report("held", &serde_json::json!({"before":before,"after":after}));
    assert_eq!(after, *before, "clients are gone, but not all they held");
}

async fn wait_carrier(host: &str) {
    let deadline = Instant::now() + PATIENCE;
    while !relay::host_proof_carrier(host, None).await.unwrap() {
        assert!(Instant::now() < deadline, "carrier not ready");
        sleep(Duration::from_millis(100)).await;
    }
}

async fn final_http(route: &str, pin: &str) {
    let (mut http, _) = remote::open(route, Some(pin)).await.unwrap();
    http.write_all(
        b"GET /.well-known/parallax HTTP/1.1\r\nHost: parallax\r\nConnection: close\r\n\r\n",
    )
    .await
    .unwrap();
    let mut response = Vec::new();
    tokio::time::timeout(PATIENCE, http.read_to_end(&mut response))
        .await
        .unwrap()
        .unwrap();
    let split = response.windows(4).position(|w| w == b"\r\n\r\n").unwrap();
    let head = String::from_utf8_lossy(&response[..split]);
    assert!(head.starts_with("HTTP/1.1 200"), "{head}");
    let length: usize = head
        .lines()
        .find_map(|line| {
            let (name, value) = line.split_once(':')?;
            name.eq_ignore_ascii_case("content-length")
                .then(|| value.trim().parse().unwrap())
        })
        .unwrap();
    assert_eq!(response.len() - split - 4, length);
    assert!(
        serde_json::from_slice::<serde_json::Value>(&response[split + 4..])
            .unwrap()
            .is_object()
    );
    eprintln!("host-proof finalHttp=ok bytes={length}");
}

async fn replace_carrier(
    client: &mut Client,
    route: &str,
    pin: &str,
    dir: &Path,
    opens: &mut Opens,
) {
    relay::host_proof_client(true);
    let routes = &[route.to_owned()];
    let host = route.strip_prefix("relay:").unwrap();
    opens.wait().await;
    let dialed = remote::dial(routes, pin, dir).await.unwrap();
    let mut old = App::bridged(dialed.socket);
    assert!(old.initialize().await["result"].is_object());
    assert!(answers(&mut old).await);
    assert!(!relay::host_proof_carrier(host, Some(false)).await.unwrap());
    assert!(
        old.closes().await,
        "old logical connection survived data carrier loss"
    );
    opens.wait().await;
    assert!(
        remote::dial(routes, pin, dir).await.is_err(),
        "candidate accepted without data carrier"
    );
    assert!(relay_status(client, |s| s.connected).await.connected);
    // A working legacy session proves the host/control remained reachable during candidate loss.
    relay::host_proof_client(false);
    opens.wait().await;
    let baseline = remote::dial(routes, pin, dir).await.unwrap();
    let mut baseline = App::bridged(baseline.socket);
    assert!(baseline.initialize().await["result"].is_object());
    assert!(answers(&mut baseline).await);
    let restart = Instant::now();
    relay::host_proof_carrier(host, Some(true)).await.unwrap();
    wait_carrier(host).await;
    relay::host_proof_client(true);
    let before_launch = restart.elapsed();
    opens.wait().await;
    let recovered = attempt(route, pin, dir, true).await;
    eprintln!(
        "host-proof carrierReplacement {}",
        serde_json::json!({
        "throughAuthenticatedReadyMs": recovered["launchToReadyMs"].as_f64()
            .map(|ready| before_launch.as_secs_f64()*1000.0 + ready),
        "sample":recovered})
    );
    assert!(recovered["failure"].is_null(), "{}", recovered["failure"]);
    // The old app remains closed; its application writes are never replayed on the replacement.
    assert!(old.closes().await);
}

#[tokio::test]
async fn fresh_clients_use_persistent_host_carrier_for_real_rpc() {
    let url = std::env::var("PLXD_TEST_RELAY_URL").expect("run through host-proof.mjs");
    let token = std::env::var("PLXD_TEST_RELAY_TOKEN").unwrap();
    gate("pairing");
    let dir = temp_dir();
    let port = free_port();
    let mut config = InProcess::config(dir.path());
    config.remote_address = Some(LOOPBACK);
    config.remote_port = port;
    config.relay_url.clone_from(&url);
    config.backends = Some(fake(Vec::new()));
    let startup = Instant::now();
    let server = InProcess::start(config);
    let mut client = Client::ready(&server.socket).await;
    set_remote(&mut client, true).await;
    listening(&mut client, port).await;
    client
        .call::<RelayRegister>(RelayRegisterParams {
            token: token.clone(),
            signed: None,
        })
        .await
        .unwrap();
    let status = relay_status(&mut client, |s| s.connected).await;
    let control_online = startup.elapsed();
    let host = status
        .hook_url
        .unwrap()
        .rsplit('/')
        .next()
        .unwrap()
        .to_owned();
    let route = format!("relay:{host}");
    relay::sign_in(url, token);
    relay::host_proof_client(true);
    wait_carrier(&host).await;
    let phone = temp_dir();
    let code = new_code(&mut client).await;
    // Settings' code pairs only directly (PLX-1629). The session then dials through the relay.
    let direct = format!("127.0.0.1:{port}");
    let paired = remote::pair(
        std::slice::from_ref(&direct),
        &code,
        "proof-client",
        phone.path(),
    )
    .await
    .unwrap();
    client
        .call::<OrchestratorCreate>(crate::agents::orchestrator_params(dir.path()))
        .await
        .unwrap();
    gate("first client");
    let before_launch = startup.elapsed();
    let mut opens = Opens::default();
    opens.wait().await;
    let first = attempt(&route, &paired.fingerprint, phone.path(), true).await;
    eprintln!(
        "host-proof startup {}",
        serde_json::json!({"controlOnlineMs":control_online.as_secs_f64()*1000.0,
        "firstUsableCandidateMs":first["launchToReadyMs"].as_f64().map(|ready| before_launch.as_secs_f64()*1000.0 + ready),
        "includesFixtureEnrollment":true,"sample":first})
    );
    assert!(first["failure"].is_null(), "{}", first["failure"]);
    gate("wrong pin");
    opens.wait().await;
    assert!(matches!(
        remote::open(&route, Some(&"00".repeat(32))).await,
        Err(remote::Error::WrongHost)
    ));
    gate("final response");
    opens.wait().await;
    final_http(&route, &paired.fingerprint).await;
    gate("carrier replacement");
    replace_carrier(
        &mut client,
        &route,
        &paired.fingerprint,
        phone.path(),
        &mut opens,
    )
    .await;
    let admin_last_used = Instant::now();
    // By then the proof's last host is up too. Starting one takes much of the runner, which would
    // slow the first clients.
    sleep_until(opens.at[0] + Duration::from_secs(15)).await;
    let before = held_at_rest(&host).await;
    gate("clients");
    let pin = &paired.fingerprint;
    let failures = run_samples(&route, pin, phone.path(), pairs(), &mut opens).await;
    gate("idle admin");
    eprintln!(
        "host-proof lifecycle: samples complete; local admin idle for at least {:?}",
        admin_last_used.elapsed()
    );
    // Config's unchanged 90 s idle deadline closes only this unused local connection.
    assert!(
        client.closes_within(PATIENCE).await,
        "expected stale local admin EOF after benchmark idle; not a carrier result"
    );
    gate("nothing held");
    // `before` counts an admin connection, so a new one takes the closed one's place.
    client = Client::ready(&server.socket).await;
    let mut limits = relay::host_proof_limits(&host).await.unwrap();
    opens.recount(&limits);
    limits["dials"] = serde_json::json!(opens.dials);
    report("limits", &limits);
    let_go(&host, &before).await;
    // Only after that, since a leak can be why a client failed.
    gate("no client failed");
    assert_eq!(failures, 0, "raw failures above, no timing acceptance");
    gate("revocation");
    relay::host_proof_client(true);
    opens.wait().await;
    let dialed = remote::dial(
        std::slice::from_ref(&route),
        &paired.fingerprint,
        phone.path(),
    )
    .await
    .unwrap();
    let mut app = App::bridged(dialed.socket);
    assert!(app.initialize().await["result"].is_object());
    eprintln!("host-proof lifecycle: remote app initialized; checking the new local admin");
    client
        .call::<parallax_protocol::methods::HostHealth>(parallax_protocol::HostHealthParams {})
        .await
        .expect(
            "fresh local admin health must answer; distinguish daemon failure from stale admin EOF",
        );
    eprintln!("host-proof lifecycle: fresh local admin healthy; listing remote sessions");
    let sessions = client
        .call::<RemoteSessions>(RemoteSessionsParams {})
        .await
        .unwrap();
    let session = sessions
        .sessions
        .iter()
        .find(|s| s.name == "proof-client")
        .unwrap();
    eprintln!(
        "host-proof lifecycle: revoking session with the original remote app still connected"
    );
    client
        .call::<RemoteRevoke>(RemoteRevokeParams {
            id: session.id.clone(),
        })
        .await
        .unwrap();
    assert!(
        app.closes().await,
        "revocation must close metadata-registered relay stream"
    );
    gate("redial");
    // The dial opens a stream for its saved session, and one to ask for a new ticket.
    opens.wait().await;
    opens.wait().await;
    assert!(
        remote::dial(
            std::slice::from_ref(&route),
            &paired.fingerprint,
            phone.path()
        )
        .await
        .is_err()
    );
    relay::host_proof_client(false);
    server.stop().await;
    gate("done");
}
