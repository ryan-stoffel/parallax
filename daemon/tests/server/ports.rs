//! This host's localhost sites on other devices (PLX-1993, 0117): what `port/open` refuses, what
//! ends a stream, and that one stream's bytes never hold up the connection.

use std::io::{BufRead as _, BufReader, Read as _, Write as _};
use std::net::{Ipv4Addr, Ipv6Addr, TcpListener};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use data_encoding::BASE64;
use parallax_protocol::jsonrpc::{INVALID_PARAMS, Message};
use parallax_protocol::methods::{
    HostHealth, HostSettingsSet, NotificationMethod as _, PortAck, PortClose, PortData, PortEnd,
    PortList, PortOpen, RemoteRevoke, RemoteSessions,
};
use parallax_protocol::{
    ErrorKind, HostHealthParams, HostSettingsSetParams, PORT_WINDOW, PortAckParams,
    PortCloseParams, PortDataParams, PortEndParams, PortListParams, PortOpenParams,
    RemoteRevokeParams, RemoteSessionsParams,
};
use plxd::remote;
use serde_json::{Value, json};
use tokio::sync::mpsc;
use tokio::time::{Instant, timeout};

use crate::connect::free_port;
use crate::remote::{LOOPBACK, listening, new_code, open, refusal, set_remote};
use crate::support::{Client, InProcess, PATIENCE, kind, temp_dir};

/// A large download. 100 MB took 6.5 s in a debug build, too long for every CI run.
const DOWNLOAD: usize = 16 * 1024 * 1024;

/// Not a test of its own: a copy of this binary runs it as another program's server, since plxd
/// refuses its own process's ports. A connection's first byte asks for what it does: `e` echoes,
/// `d` sends [`DOWNLOAD`] bytes. Each connection's end prints a line.
#[test]
fn site() {
    if std::env::var_os("PLXD_TEST_SITE").is_none() {
        return;
    }
    // Vite listens on `::1` alone on a Mac, so plxd has to try it.
    let server = TcpListener::bind((Ipv6Addr::LOCALHOST, 0))
        .or_else(|_| TcpListener::bind((Ipv4Addr::LOCALHOST, 0)))
        .unwrap();
    println!("PORT={}", server.local_addr().unwrap().port());
    for client in server.incoming() {
        std::thread::spawn(move || {
            let mut client = client.unwrap();
            let mut wants = [0];
            // Nothing arrives when the client closes the stream first.
            let _ = client.read_exact(&mut wants);
            if wants == *b"e" {
                let _ = std::io::copy(&mut client.try_clone().unwrap(), &mut client);
            } else if wants == *b"d" {
                let _ = client.write_all(&vec![b'x'; DOWNLOAD]);
            }
            println!("ENDED");
        });
    }
}

struct Site {
    child: Child,
    port: u16,
    lines: mpsc::UnboundedReceiver<String>,
}

impl Site {
    async fn start() -> Self {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args(["ports::site", "--exact", "--nocapture"])
            .env("PLXD_TEST_SITE", "1")
            .stdout(Stdio::piped())
            .spawn()
            .unwrap();
        let (send, mut lines) = mpsc::unbounded_channel();
        let output = BufReader::new(child.stdout.take().unwrap());
        std::thread::spawn(move || {
            for line in output.lines().map_while(Result::ok) {
                let _ = send.send(line);
            }
        });
        let port = loop {
            let line = next(&mut lines).await;
            if let Some((_, port)) = line.split_once("PORT=") {
                break port.parse().unwrap();
            }
        };
        Self { child, port, lines }
    }

    /// Waits until one of the site's connections ends.
    async fn ended(&mut self) {
        let line = next(&mut self.lines).await;
        assert!(line.ends_with("ENDED"), "{line}");
    }
}

async fn next(lines: &mut mpsc::UnboundedReceiver<String>) -> String {
    let line = timeout(PATIENCE, lines.recv()).await;
    line.expect("a line in time").expect("the site runs")
}

impl Drop for Site {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

async fn sites(client: &mut Client, on: bool) {
    let params = HostSettingsSetParams {
        localhost_sites: Some(on),
        ..HostSettingsSetParams::default()
    };
    let id = client.send::<HostSettingsSet>(params).await;
    // A stream the change ends can say so before the answer.
    loop {
        if let Some(Message::Response(response)) = client.next().await {
            assert_eq!(response.id, Some(id));
            assert_eq!(
                response.into_result::<Value>().unwrap()["localhostSites"],
                json!(on)
            );
            return;
        }
    }
}

async fn data(client: &mut Client, stream: u32, bytes: &[u8]) {
    let data = BASE64.encode(bytes);
    client
        .notify::<PortData>(PortDataParams { stream, data })
        .await;
}

/// The next notification, which must be `N`.
async fn told<N: parallax_protocol::methods::NotificationMethod>(client: &mut Client) -> N::Params {
    match client.next().await {
        Some(Message::Notification(told)) if told.method == N::NAME => told.params().unwrap(),
        other => panic!("expected {}, got {other:?}", N::NAME),
    }
}

#[tokio::test]
async fn a_stream_carries_bytes_both_ways_until_either_side_ends_it() {
    let dir = temp_dir();
    let server = InProcess::start(InProcess::config(dir.path()));
    let mut client = Client::ready(&server.socket).await;
    let mut site = Site::start().await;
    let port = site.port;

    // The site ends it once the client has no more to send.
    client
        .call::<PortOpen>(PortOpenParams { stream: 1, port })
        .await
        .unwrap();
    data(&mut client, 1, b"ehello").await;
    let echo = told::<PortData>(&mut client).await;
    assert_eq!(
        (echo.stream, BASE64.decode(echo.data.as_bytes()).unwrap()),
        (1, b"hello".to_vec())
    );
    client.notify::<PortEnd>(PortEndParams { stream: 1 }).await;
    assert_eq!(told::<PortEnd>(&mut client).await.stream, 1);
    let closed = told::<PortClose>(&mut client).await;
    assert_eq!((closed.stream, closed.error), (1, None));
    site.ended().await;

    // The client ends it at once.
    client
        .call::<PortOpen>(PortOpenParams { stream: 2, port })
        .await
        .unwrap();
    data(&mut client, 2, b"e").await;
    let close = PortCloseParams {
        stream: 2,
        error: None,
    };
    client.notify::<PortClose>(close).await;
    site.ended().await;

    // A client that sends more than its window breaks the rules, and plxd ends it.
    client
        .call::<PortOpen>(PortOpenParams { stream: 3, port })
        .await
        .unwrap();
    data(&mut client, 3, &vec![b'd'; PORT_WINDOW + 1]).await;
    let closed = told::<PortClose>(&mut client).await;
    assert_eq!(closed.stream, 3);
    assert!(closed.error.unwrap().contains("window"));
    server.stop().await;
}

#[tokio::test]
async fn only_an_open_loopback_port_that_isnt_plxds_or_the_systems_opens_while_the_setting_is_on() {
    let dir = temp_dir();
    let mut config = InProcess::config(dir.path());
    let own = free_port();
    config.remote_address = Some(LOOPBACK);
    config.remote_port = own;
    let server = InProcess::start(config);
    let mut client = Client::ready(&server.socket).await;
    set_remote(&mut client, true).await;
    listening(&mut client, own).await;
    let mut site = Site::start().await;
    let port = site.port;

    for refused in [0, 22, 80, 1023, own] {
        let params = PortOpenParams {
            stream: 1,
            port: refused,
        };
        let error = client.call::<PortOpen>(params).await.unwrap_err();
        assert_eq!(error.code, INVALID_PARAMS, "port {refused}: {error:?}");
    }
    let closed = PortOpenParams {
        stream: 1,
        port: free_port(),
    };
    let error = client.call::<PortOpen>(closed).await.unwrap_err();
    assert_eq!(kind(&error), ErrorKind::PortClosed);

    // An address is no part of the message: naming one still reaches this host's own loopback.
    let elsewhere = json!({
        "jsonrpc": "2.0",
        "id": "elsewhere",
        "method": "port/open",
        "params": { "stream": 1, "port": port, "host": "192.0.2.1", "address": "192.0.2.1" },
    });
    client.send_message(&elsewhere).await;
    client.response().await.into_result::<Value>().unwrap();
    data(&mut client, 1, b"ehere").await;
    let echo = told::<PortData>(&mut client).await;
    assert_eq!(echo.data, BASE64.encode(b"here"));

    // Off ends what's open, and refuses what comes next.
    sites(&mut client, false).await;
    site.ended().await;
    let mut other = Client::ready(&server.socket).await;
    let error = other
        .call::<PortOpen>(PortOpenParams { stream: 1, port })
        .await
        .unwrap_err();
    assert_eq!(kind(&error), ErrorKind::LocalhostSitesOff);
    let folder = std::env::current_dir().unwrap().display().to_string();
    let list = other
        .call::<PortList>(PortListParams { folder })
        .await
        .unwrap();
    assert!(!list.on && list.ports.is_empty());

    sites(&mut other, true).await;
    other
        .call::<PortOpen>(PortOpenParams { stream: 1, port })
        .await
        .unwrap();
    set_remote(&mut other, false).await;
    server.stop().await;
}

#[tokio::test]
async fn removing_a_device_ends_its_streams() {
    let port = free_port();
    let dir = temp_dir();
    let mut config = InProcess::config(dir.path());
    config.remote_address = Some(LOOPBACK);
    config.remote_port = port;
    let server = InProcess::start(config);
    let mut client = Client::ready(&server.socket).await;
    set_remote(&mut client, true).await;
    listening(&mut client, port).await;
    let laptop = temp_dir();
    let code = new_code(&mut client).await;
    let routes = [format!("127.0.0.1:{port}")];
    let paired = remote::pair(&routes, &code, "laptop", laptop.path())
        .await
        .unwrap();
    let mut app = open(&routes, &paired.fingerprint, laptop.path())
        .await
        .unwrap();
    app.initialize().await;
    let mut site = Site::start().await;
    let params = json!({ "stream": 1, "port": site.port }).to_string();
    assert_eq!(refusal(&mut app, 2, "port/open", &params).await, None);
    let hello = json!({
        "jsonrpc": "2.0",
        "method": "port/data",
        "params": { "stream": 1, "data": BASE64.encode(b"ehello") },
    });
    app.send(&hello.to_string()).await;
    let echo: Value = serde_json::from_str(&app.next().await).unwrap();
    assert_eq!(echo["params"]["data"], BASE64.encode(b"hello"));

    let sessions = client
        .call::<RemoteSessions>(RemoteSessionsParams {})
        .await
        .unwrap()
        .sessions;
    let id = sessions[0].id.clone();
    client
        .call::<RemoteRevoke>(RemoteRevokeParams { id })
        .await
        .unwrap();
    site.ended().await;
    assert!(app.closes().await);
    set_remote(&mut client, false).await;
    server.stop().await;
}

/// `host/health` answers while a stream nobody reads is full and another downloads, on one
/// connection. With `--nocapture` it prints how fast.
#[tokio::test]
async fn a_stalled_stream_and_a_large_download_leave_the_connection_answering() {
    let dir = temp_dir();
    let server = InProcess::start(InProcess::config(dir.path()));
    let mut client = Client::ready(&server.socket).await;
    let site = Site::start().await;
    let port = site.port;

    // Nothing acknowledges the first stream, so plxd stops at its window.
    client
        .call::<PortOpen>(PortOpenParams { stream: 1, port })
        .await
        .unwrap();
    data(&mut client, 1, b"d").await;
    let mut stalled = 0;
    while stalled < PORT_WINDOW {
        let bytes = told::<PortData>(&mut client).await;
        stalled += BASE64.decode(bytes.data.as_bytes()).unwrap().len();
    }
    assert_eq!(stalled, PORT_WINDOW);
    client.stays_quiet(Duration::from_millis(200)).await;

    client
        .call::<PortOpen>(PortOpenParams { stream: 2, port })
        .await
        .unwrap();
    data(&mut client, 2, b"d").await;
    let started = Instant::now();
    let (mut downloaded, mut unsaid) = (0, 0);
    let mut asked = None;
    let mut answers = Vec::new();
    loop {
        if asked.is_none() {
            let id = client.send::<HostHealth>(HostHealthParams {}).await;
            asked = Some((id, Instant::now()));
        }
        match client.next().await.unwrap() {
            Message::Response(response) => {
                let (id, at) = asked.take().unwrap();
                assert_eq!(response.id, Some(id));
                answers.push(at.elapsed());
            }
            Message::Notification(told) if told.method == PortData::NAME => {
                let told: PortDataParams = told.params().unwrap();
                assert_eq!(told.stream, 2, "the stalled stream stays stalled");
                let bytes = BASE64.decode(told.data.as_bytes()).unwrap().len();
                downloaded += bytes;
                unsaid += bytes;
                if unsaid >= PORT_WINDOW / 2 {
                    let bytes = u32::try_from(unsaid).unwrap();
                    unsaid = 0;
                    client
                        .notify::<PortAck>(PortAckParams { stream: 2, bytes })
                        .await;
                }
            }
            Message::Notification(told) if told.method == PortEnd::NAME => break,
            other => panic!("{other:?}"),
        }
    }
    assert_eq!(downloaded, DOWNLOAD);
    answers.sort();
    let (middle, slowest) = (answers[answers.len() / 2], answers[answers.len() - 1]);
    println!(
        "{DOWNLOAD} bytes in {:?}; {} host/health calls meanwhile, median {middle:?}, slowest {slowest:?}",
        started.elapsed(),
        answers.len(),
    );
    assert!(slowest < Duration::from_secs(1), "{slowest:?}");
    server.stop().await;
}
