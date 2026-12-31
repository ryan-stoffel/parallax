//! Devices and computers on the account that join by themselves (0116): what names their keys, what
//! `requireApproval` holds back, and how a computer hears what was removed while it was off.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use parallax_protocol::methods::{
    AccessApprove, AccessForgetHost, AccessMerge, AccessProve, AccessRemove, AccessSetReadOnly,
    AccessSignOut, HostSettingsGet, HostSettingsSet, RelayRegister, RelaySign, RemoteRevoke,
    RemoteSessions,
};
use parallax_protocol::{
    AccessApproveParams, AccessForgetHostParams, AccessMergeParams, AccessRemoveParams,
    AccessSetReadOnlyParams, AccessSignOutParams, AccessState, AccountProof, HostSettings,
    HostSettingsGetParams, HostSettingsSetParams, RelayRegisterParams, RelaySignParams,
    RemoteRevokeParams, RemoteSessionsParams,
};
use plxd::remote::{self, Ask, DpopKey, Report, SignIn};
use serde_json::json;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::broadcast;
use tokio::time::{Instant, sleep};
use tokio_tungstenite::tungstenite::Message;

use crate::account::{
    USER, access, clerk, clerk_signing_as, config, host_as, host_at, signed, signed_as, thumbprint,
    token,
};
use crate::connect::free_port;
use crate::peers::ask;
use crate::remote::{LOOPBACK, https, open_account};
use crate::support::{Client, InProcess, temp_dir};

/// Nothing answers here, so no relay is reached.
const NO_RELAY: &str = "http://127.0.0.1:9";

/// The claims of an ID token that names `device` and `computer`.
fn claims(
    issuer: &str,
    user: &str,
    device: Option<&str>,
    computer: Option<&str>,
) -> serde_json::Value {
    let now = remote::now_seconds();
    json!({
        "iss": issuer, "sub": user, "aud": ["devices"], "sid": "sess", "iat": now,
        "exp": now + 86_400, "nonce": remote::proof_nonce(device, computer),
    })
}

/// What a browser sign-in of `user` that names `device` and `computer` leaves.
fn proof(issuer: &str, user: &str, device: Option<&str>, computer: Option<&str>) -> AccountProof {
    AccountProof {
        id_token: signed(&claims(issuer, user, device, computer)),
        device: device.map(str::to_owned),
        computer: computer.map(str::to_owned),
    }
}

/// A host on [`USER`]'s account, on a relay of its own.
async fn host(dir: &Path, issuer: &str) -> (InProcess, Client, [String; 1], String) {
    host_on(&Hub::start().await, dir, issuer).await
}

/// A host on [`USER`]'s account at `hub`, which joins devices and computers as soon as every other
/// computer there answered. It hears what the hub says from now on.
async fn host_on(hub: &Hub, dir: &Path, issuer: &str) -> (InProcess, Client, [String; 1], String) {
    let mut config = config(dir, issuer, &hub.url, free_port());
    config.join_settle = Duration::ZERO;
    let (server, client, route, host_id) = host_at(config).await;
    let deadline = Instant::now() + Duration::from_secs(10);
    while !hub.account.lock().unwrap().online.contains_key(&host_id) {
        assert!(Instant::now() < deadline, "it never reached its relay");
        sleep(Duration::from_millis(10)).await;
    }
    (server, client, [route], host_id)
}

/// Signs in to `host_id` from the device whose data folder is `dir`, showing `proof`.
async fn join(
    issuer: &str,
    routes: &[String],
    host_id: &str,
    proof: &AccountProof,
    dir: &Path,
) -> Result<SignIn, remote::Error> {
    let token = token(issuer, USER);
    let joined = remote::join(routes, host_id, &token, "phone", proof, dir).await;
    joined.map(|(_, signed_in)| signed_in)
}

/// [`join`] with a proof that names the device's own key.
async fn join_as_itself(
    issuer: &str,
    routes: &[String],
    host_id: &str,
    dir: &Path,
) -> Result<SignIn, remote::Error> {
    let own = proof(issuer, USER, Some(&thumbprint(dir)), None);
    join(issuer, routes, host_id, &own, dir).await
}

fn let_in(signed_in: &Result<SignIn, remote::Error>) -> bool {
    matches!(signed_in, Ok(SignIn::Approved { .. }))
}

fn asked(signed_in: &Result<SignIn, remote::Error>) -> bool {
    matches!(signed_in, Ok(SignIn::Pending { .. }))
}

async fn require_approval(client: &mut Client, on: bool) -> HostSettings {
    client
        .call::<HostSettingsSet>(HostSettingsSetParams {
            require_approval: Some(on),
            ..HostSettingsSetParams::default()
        })
        .await
        .unwrap()
}

/// `client`'s state once `ready` holds for it, or the last one after 5 s.
async fn until(client: &mut Client, ready: impl Fn(&AccessState) -> bool) -> AccessState {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let state = access(client).await;
        if ready(&state) || Instant::now() > deadline {
            return state;
        }
        sleep(Duration::from_millis(20)).await;
    }
}

/// A relay on loopback, as the real one: it passes each `removed` statement on to the other connected
/// computers, no more than 30 a minute from each, and lists the account's computers. What's sent on
/// `all` goes to every computer but the one it's from.
#[derive(Clone)]
struct Hub {
    url: String,
    all: broadcast::Sender<(String, String)>,
    account: Arc<Mutex<OnAccount>>,
}

/// What the relay knows of the account.
#[derive(Default)]
struct OnAccount {
    /// The computers online, by relay id, each with its name.
    online: BTreeMap<String, String>,
    /// Those that left the account.
    removed: Vec<String>,
    /// How many statements each connected computer sent.
    sent: BTreeMap<String, usize>,
    /// How often the list was asked for, and whether the relay fails to give it.
    asked: usize,
    fails: bool,
}

impl Hub {
    async fn start() -> Self {
        let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let hub = Self {
            url: format!("http://{}", listener.local_addr().unwrap()),
            all: broadcast::channel(256).0,
            account: Arc::default(),
        };
        let serving = hub.clone();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                tokio::spawn(serving.clone().serve(tcp));
            }
        });
        hub
    }

    /// Answers a request for the list, or takes a computer's control socket.
    async fn serve(self, mut tcp: TcpStream) {
        let mut head = [0; 2048];
        let read = tcp.peek(&mut head).await.unwrap_or(0);
        let head = String::from_utf8_lossy(&head[..read]).into_owned();
        let path = head.split(' ').nth(1).unwrap_or_default();
        let Some(id) = path.strip_prefix("/v1/hosts/") else {
            let (list, status) = {
                let mut account = self.account.lock().unwrap();
                account.asked += 1;
                let online = account.online.iter();
                let hosts =
                    online.map(|(id, name)| json!({ "hostId": id, "name": name, "online": true }));
                let list =
                    json!({ "hosts": hosts.collect::<Vec<_>>(), "removed": account.removed });
                let status = if account.fails { "500 Down" } else { "200 OK" };
                (list.to_string(), status)
            };
            let _ = tcp.read(&mut [0; 4096]).await;
            let answer = format!(
                "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{list}",
                list.len()
            );
            let _ = tcp.write_all(answer.as_bytes()).await;
            return;
        };
        let id = id.split('/').next().unwrap_or_default().to_owned();
        let Ok(mut socket) = tokio_tungstenite::accept_async(tcp).await else {
            return;
        };
        let mut others = self.all.subscribe();
        // From here on it misses nothing the hub says.
        self.lists(&id, "a computer");
        let ready = Message::text(r#"{"t":"ready"}"#);
        let mut open = socket.send(ready).await.is_ok();
        while open {
            tokio::select! {
                Ok((from, statement)) = others.recv() => {
                    let frame = json!({ "t": "removed", "statement": statement }).to_string();
                    open = from == id || socket.send(Message::text(frame)).await.is_ok();
                }
                read = socket.next() => match read {
                    Some(Ok(Message::Text(text))) if text.as_str() == "ping" => {
                        open = socket.send(Message::text("pong")).await.is_ok();
                    }
                    Some(Ok(Message::Text(text))) => self.pass_on(&id, text.as_str()),
                    _ => open = false,
                },
            }
        }
        self.account.lock().unwrap().online.remove(&id);
    }

    fn pass_on(&self, id: &str, text: &str) {
        let frame: serde_json::Value = serde_json::from_str(text).unwrap_or_default();
        let Some(statement) = frame["statement"].as_str() else {
            return;
        };
        let mut account = self.account.lock().unwrap();
        let sent = account.sent.entry(id.to_owned()).or_default();
        *sent += 1;
        if *sent <= 30 {
            let _ = self.all.send((id.to_owned(), statement.to_owned()));
        }
    }

    /// Lists the computer `id` as online.
    fn lists(&self, id: &str, name: &str) {
        let mut account = self.account.lock().unwrap();
        account.online.insert(id.to_owned(), name.to_owned());
    }

    fn drops(&self, id: &str) {
        self.account.lock().unwrap().online.remove(id);
    }

    /// Sends `statement` to every connected computer, as one the relay made or passed on.
    fn say(&self, statement: String) {
        let _ = self.all.send((String::new(), statement));
    }

    /// Brings the computer with `key` online, which asks the others, and answers each question with
    /// `report`.
    fn answers(&self, key: &Arc<DpopKey>, report: Report) {
        self.lists(&key.thumbprint(), "a computer that answers");
        let (hub, key, mut all) = (self.clone(), Arc::clone(key), self.all.subscribe());
        let own = key.thumbprint();
        let asks = Report {
            ask: Some(Ask {
                id: remote::random_token(16),
                to: None,
            }),
            ..empty()
        };
        self.say(remote::signed_report(&key, USER, &asks));
        tokio::spawn(async move {
            while let Ok((from, statement)) = all.recv().await {
                let Ok((_, asked)) = remote::open_report(&statement, USER, now_ms()) else {
                    continue;
                };
                let to_us = |to: &Vec<String>| to.contains(&own);
                if let Some(ask) = asked.ask
                    && ask.to.as_ref().is_none_or(to_us)
                    && from != own
                {
                    let answers = vec![ask.id];
                    let said = remote::signed_report(
                        &key,
                        USER,
                        &Report {
                            at: now_ms(),
                            answers,
                            ..report.clone()
                        },
                    );
                    let _ = hub.all.send((own.clone(), said));
                }
            }
        });
    }
}

fn now_ms() -> i64 {
    remote::now_seconds() * 1000
}

/// A report in one part that says nothing.
fn empty() -> Report {
    Report {
        at: now_ms(),
        part: 1,
        of: 1,
        ..Report::default()
    }
}

/// The computer with `key` says it's online, and shows `proof`.
fn hello(key: &DpopKey, proof: Option<AccountProof>) -> String {
    let report = Report { proof, ..empty() };
    remote::signed_report(key, USER, &report)
}

#[tokio::test]
async fn a_device_on_the_account_joins_by_itself_with_full_access() {
    let issuer = clerk().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host(dir.path(), &issuer).await;
    let joined = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(let_in(&joined), "{joined:?}");

    let state = access(&mut client).await;
    assert_eq!(state.require_approval, Some(false));
    assert!(state.pending.is_none());
    assert!(
        state.approved_clients.is_empty(),
        "an older app copies those to every computer"
    );
    let [device] = &state.joined_clients[..] else {
        panic!("{:?}", state.joined_clients);
    };
    assert_eq!(device.thumbprint, thumbprint(phone.path()));
    assert_eq!(device.name, "phone");
    let sessions = client.call::<RemoteSessions>(RemoteSessionsParams {}).await;
    assert!(!sessions.unwrap().sessions[0].read_only);

    // From then on the key is enough, as an approved one is.
    let token = token(&issuer, USER);
    let again = remote::sign_in(&routes, &host_id, &token, "phone", false, phone.path()).await;
    assert!(let_in(&again.map(|(_, signed_in)| signed_in)));
    server.stop().await;
}

#[tokio::test]
async fn only_a_proof_of_this_account_for_this_key_lets_a_device_in() {
    let issuer = clerk().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host(dir.path(), &issuer).await;
    let key = thumbprint(phone.path());
    let other = DpopKey::generate().thumbprint();
    let with = |change: &dyn Fn(&mut serde_json::Value)| {
        let mut claims = claims(&issuer, USER, Some(&key), None);
        change(&mut claims);
        AccountProof {
            id_token: signed(&claims),
            device: Some(key.clone()),
            computer: None,
        }
    };
    let relabeled = AccountProof {
        device: Some(key.clone()),
        ..proof(&issuer, USER, Some(&other), None)
    };
    let cases = [
        (
            "another account's",
            proof(&issuer, "user_2", Some(&key), None),
        ),
        ("another key's", proof(&issuer, USER, Some(&other), None)),
        ("another key's under this one's name", relabeled),
        ("a computer's", proof(&issuer, USER, None, Some(&key))),
        (
            "another application's",
            with(&|c| c["aud"] = json!(["other"])),
        ),
        (
            "a refresh token's",
            with(&|c| drop(c.as_object_mut().unwrap().remove("sid"))),
        ),
        (
            "an access token",
            AccountProof {
                id_token: token(&issuer, USER),
                ..with(&|_| {})
            },
        ),
    ];
    for (what, proof) in cases {
        let refused = join(&issuer, &routes, &host_id, &proof, phone.path()).await;
        assert!(asked(&refused), "{what}: {refused:?}");
        assert!(
            access(&mut client).await.joined_clients.is_empty(),
            "{what}"
        );
    }

    // The proof lets nobody in without a fresh access token of the account and the key itself.
    let own = proof(&issuer, USER, Some(&key), None);
    let device = remote::device_key(phone.path()).unwrap();
    let now = remote::now_seconds();
    let stale = signed(&json!({
        "iss": issuer, "sub": USER, "sid": "sess", "iat": now - 900, "exp": now + 600,
    }));
    let url = format!("https://{}/api/auth/account", routes[0]);
    let post = async |token: &str, dpop: &str| {
        let body = json!({ "token": token, "clientLabel": "x", "proof": own }).to_string();
        let port = routes[0].rsplit(':').next().unwrap().parse().unwrap();
        let headers = [("DPoP", dpop)];
        https(port, "POST", "/api/auth/account", &headers, &body)
            .await
            .0
    };
    let elsewhere = token(&issuer, "user_2");
    for bad in [&own.id_token, &elsewhere, &stale] {
        let dpop = device.proof("POST", &url, Some(bad));
        assert_eq!(post(bad, &dpop).await, 401);
    }
    let fresh = token(&issuer, USER);
    let thief = DpopKey::generate().proof("POST", &url, Some(&fresh));
    assert_ne!(post(&fresh, &thief).await, 200, "a caught proof and token");
    let dpop = device.proof("POST", &url, Some(&fresh));
    assert!(access(&mut client).await.joined_clients.is_empty());
    assert_eq!(post(&fresh, &dpop).await, 200);
    assert_eq!(post(&fresh, &dpop).await, 401, "replayed");
    server.stop().await;
}

#[tokio::test]
async fn with_require_approval_on_a_new_device_asks_as_before() {
    let issuer = clerk().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host(dir.path(), &issuer).await;
    let settings = require_approval(&mut client, true).await;
    assert_eq!(settings.require_approval, Some(true));
    let waiting = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(asked(&waiting), "{waiting:?}");
    let state = access(&mut client).await;
    assert_eq!(state.require_approval, Some(true));
    assert!(state.pending.is_some_and(|request| request.code.is_some()));

    require_approval(&mut client, false).await;
    let joined = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(let_in(&joined), "{joined:?}");
    let state = access(&mut client).await;
    assert!(state.pending.is_none(), "the request it no longer needs");

    // An allowed device that signs in anew, rather than wait on its request, leaves none behind.
    require_approval(&mut client, true).await;
    let (tablet, laptop) = (temp_dir(), temp_dir());
    assert!(asked(
        &join_as_itself(&issuer, &routes, &host_id, tablet.path()).await
    ));
    let request = access(&mut client).await.pending.unwrap().id;
    let allow = AccessApproveParams {
        request,
        read_only: None,
    };
    client.call::<AccessApprove>(allow).await.unwrap();
    assert!(let_in(
        &join_as_itself(&issuer, &routes, &host_id, tablet.path()).await
    ));
    let next = join_as_itself(&issuer, &routes, &host_id, laptop.path()).await;
    assert!(asked(&next), "{next:?}");
    server.stop().await;
}

/// The person holding a removed device is still signed in to the account, so a new key would be
/// all it takes to come back.
#[tokio::test]
async fn a_removed_device_cant_come_back_under_a_new_key() {
    let issuer = clerk().await;
    let (dir, laptop) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host(dir.path(), &issuer).await;
    let joined = join_as_itself(&issuer, &routes, &host_id, laptop.path()).await;
    assert!(let_in(&joined));
    let mut app = open_account(&routes, &host_id, laptop.path())
        .await
        .unwrap();
    app.initialize().await;
    let key = thumbprint(laptop.path());
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: key.clone(),
        })
        .await
        .unwrap();
    assert!(app.closes().await);
    let state = access(&mut client).await;
    assert!(state.joined_clients.is_empty());
    assert_eq!(state.require_approval, Some(true));

    let same = join_as_itself(&issuer, &routes, &host_id, laptop.path()).await;
    assert!(matches!(same, Err(remote::Error::Removed)), "{same:?}");
    let fresh = temp_dir();
    let back = join_as_itself(&issuer, &routes, &host_id, fresh.path()).await;
    assert!(asked(&back), "{back:?}");

    // Turned off by hand, the removed key itself stays out.
    require_approval(&mut client, false).await;
    let same = join_as_itself(&issuer, &routes, &host_id, laptop.path()).await;
    assert!(matches!(same, Err(remote::Error::Removed)), "{same:?}");
    server.stop().await;
}

#[tokio::test]
async fn a_read_only_device_cant_lift_itself_with_a_new_key() {
    let issuer = clerk().await;
    let (dir, tablet) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host(dir.path(), &issuer).await;
    assert!(let_in(
        &join_as_itself(&issuer, &routes, &host_id, tablet.path()).await
    ));
    let sessions = client.call::<RemoteSessions>(RemoteSessionsParams {}).await;
    let id = sessions.unwrap().sessions[0].id.clone();
    client
        .call::<AccessSetReadOnly>(AccessSetReadOnlyParams { id })
        .await
        .unwrap();
    assert_eq!(access(&mut client).await.require_approval, Some(true));

    assert!(let_in(
        &join_as_itself(&issuer, &routes, &host_id, tablet.path()).await
    ));
    let sessions = client.call::<RemoteSessions>(RemoteSessionsParams {}).await;
    let sessions = sessions.unwrap().sessions;
    assert!(
        sessions.iter().all(|session| session.read_only),
        "{sessions:?}"
    );
    let fresh = temp_dir();
    let back = join_as_itself(&issuer, &routes, &host_id, fresh.path()).await;
    assert!(asked(&back), "{back:?}");
    server.stop().await;
}

/// A device paired with a code may be signed in to the account too, so revoking it holds new
/// devices back, though its key can pair again.
#[tokio::test]
async fn revoking_a_device_that_joined_removes_its_key() {
    let issuer = clerk().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host(dir.path(), &issuer).await;
    assert!(let_in(
        &join_as_itself(&issuer, &routes, &host_id, phone.path()).await
    ));
    let sessions = client.call::<RemoteSessions>(RemoteSessionsParams {}).await;
    let id = sessions.unwrap().sessions[0].id.clone();
    client
        .call::<RemoteRevoke>(RemoteRevokeParams { id })
        .await
        .unwrap();
    let state = access(&mut client).await;
    assert_eq!(state.removed_clients, [thumbprint(phone.path())]);
    assert_eq!(state.require_approval, Some(true));
    server.stop().await;
}

/// Where a device was removed or made read-only before this version, new ones ask from the start.
/// A new computer whose lists come from ones the user turned that off on doesn't.
#[tokio::test]
async fn lists_with_a_removal_turn_require_approval_on_unless_their_computers_have_it_off() {
    let issuer = clerk().await;
    let gone = DpopKey::generate().thumbprint();
    let merge = |require_approval| AccessMergeParams {
        removed_clients: vec![gone.clone()],
        require_approval,
        ..AccessMergeParams::default()
    };
    for (sources, on) in [(None, true), (Some(true), true), (Some(false), false)] {
        let dir = temp_dir();
        let (server, mut client, _, _) = host(dir.path(), &issuer).await;
        let state = client.call::<AccessMerge>(merge(sources)).await.unwrap();
        assert_eq!(state.require_approval, Some(on), "{sources:?}");
        server.stop().await;
    }
    // One that has it on keeps it on, whatever the others do.
    let dir = temp_dir();
    let (server, mut client, _, _) = host(dir.path(), &issuer).await;
    require_approval(&mut client, true).await;
    let state = client
        .call::<AccessMerge>(merge(Some(false)))
        .await
        .unwrap();
    assert_eq!(state.require_approval, Some(true));
    server.stop().await;
}

/// Clerk's old ID tokens stop checking out once it changes its signing key.
#[tokio::test]
async fn a_device_already_let_in_doesnt_notice_clerks_new_signing_key() {
    let issuer = clerk_signing_as("k2").await;
    let (dir, old, new) = (temp_dir(), temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host(dir.path(), &issuer).await;
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![thumbprint(old.path())],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let now = remote::now_seconds();
    let session = json!({
        "iss": issuer, "sub": USER, "sid": "sess", "iat": now, "exp": now + 600,
    });
    let token = signed_as("k2", &session);
    for (dir, welcome) in [(&old, true), (&new, false)] {
        // `proof` signs with the key Clerk no longer lists.
        let proof = proof(&issuer, USER, Some(&thumbprint(dir.path())), None);
        let signed_in = remote::join(&routes, &host_id, &token, "x", &proof, dir.path()).await;
        let signed_in = signed_in.map(|(_, signed_in)| signed_in);
        assert_eq!(let_in(&signed_in), welcome, "{signed_in:?}");
        assert_eq!(asked(&signed_in), !welcome, "never a dead end");
    }
    server.stop().await;
}

#[tokio::test]
async fn a_computer_is_trusted_once_it_shows_its_own_proof() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let dir = temp_dir();
    let (server, mut client, [route], _) = host_on(&hub, dir.path(), &issuer).await;
    let [new, allowed, gone, liar] = [(); 4].map(|()| DpopKey::generate());
    let own = |key: &DpopKey| proof(&issuer, USER, None, Some(&key.thumbprint()));
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_hosts: vec![allowed.thumbprint()],
            allowed_hosts: vec![allowed.thumbprint()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    client
        .call::<AccessForgetHost>(AccessForgetHostParams {
            host_id: gone.thumbprint(),
        })
        .await
        .unwrap();

    // A device was removed, so nothing joins by itself.
    hub.say(hello(&new, Some(own(&new))));
    hub.say(hello(&allowed, Some(own(&allowed))));
    sleep(Duration::from_millis(200)).await;
    let state = access(&mut client).await;
    assert!(state.joined_hosts.is_empty(), "{:?}", state.joined_hosts);

    // One added with Allow alone is trusted on its proof like a new one. Its count stays, so its
    // removal on a computer this one hasn't heard from still wins. The new one may join as well, if its
    // proof is only looked at now.
    require_approval(&mut client, false).await;
    hub.say(hello(&allowed, Some(own(&allowed))));
    let joined = |state: &AccessState| state.joined_hosts.contains(&allowed.thumbprint());
    let state = until(&mut client, joined).await;
    assert!(joined(&state), "{:?}", state.joined_hosts);
    assert_eq!(state.host_removals.get(&allowed.thumbprint()), None);

    hub.say(hello(&gone, Some(own(&gone))));
    hub.say(hello(&liar, None));
    hub.say(hello(&liar, Some(own(&new))));
    hub.say(hello(
        &liar,
        Some(proof(&issuer, "user_2", None, Some(&liar.thumbprint()))),
    ));
    hub.say(hello(&new, Some(own(&new))));
    let state = until(&mut client, |state| state.joined_hosts.len() > 1).await;
    let mut both = vec![new.thumbprint(), allowed.thumbprint()];
    both.sort();
    assert_eq!(state.joined_hosts, both);

    // It counts as an approved one from then on: its agents get in once they may work here, and
    // what it removed is removed here.
    let port = route.rsplit(':').next().unwrap().parse().unwrap();
    assert_eq!(ask(port, &new).await.0, 403, "the switch is off");
    client
        .call::<HostSettingsSet>(HostSettingsSetParams {
            agent_work: Some(true),
            ..HostSettingsSetParams::default()
        })
        .await
        .unwrap();
    assert_eq!(ask(port, &new).await.0, 200);
    assert_eq!(ask(port, &liar).await.0, 403);
    let phone = DpopKey::generate().thumbprint();
    let removal = |by: &DpopKey| remote::signed_removal(by, USER, std::slice::from_ref(&phone));
    hub.say(removal(&new));
    let state = until(&mut client, |state| !state.removed_clients.is_empty()).await;
    assert_eq!(state.removed_clients, std::slice::from_ref(&phone));
    let state = client
        .call::<AccessForgetHost>(AccessForgetHostParams {
            host_id: new.thumbprint(),
        })
        .await
        .unwrap();
    assert_eq!(state.joined_hosts, [allowed.thumbprint()]);
    server.stop().await;
}

/// The app's Remove takes a device's computer with it, and tells of the two once. So a device can't
/// name one of the user's computers as its own.
#[tokio::test]
async fn a_device_has_the_computer_that_names_it_back() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, app, other) = (temp_dir(), temp_dir(), temp_dir());
    let (server, mut client, [route], host_id) = host_on(&hub, dir.path(), &issuer).await;
    let laptop = DpopKey::generate();
    let on_laptop = |dir: &Path| {
        let (device, computer) = (thumbprint(dir), laptop.thumbprint());
        proof(&issuer, USER, Some(&device), Some(&computer))
    };
    for dir in [&app, &other] {
        let shown = on_laptop(dir.path());
        let route = std::slice::from_ref(&route);
        assert!(let_in(
            &join(&issuer, route, &host_id, &shown, dir.path()).await
        ));
    }
    let computers = |state: &AccessState| {
        let of = |dir: &Path| {
            let key = thumbprint(dir);
            let mut clients = state.joined_clients.iter();
            clients
                .find(|c| c.thumbprint == key)
                .unwrap()
                .computer
                .clone()
        };
        (of(app.path()), of(other.path()))
    };
    assert_eq!(computers(&access(&mut client).await), (None, None));

    hub.say(hello(&laptop, Some(on_laptop(app.path()))));
    let state = until(&mut client, |state| !state.joined_hosts.is_empty()).await;
    assert_eq!(computers(&state), (Some(laptop.thumbprint()), None));
    server.stop().await;
}

/// A device with full access may add any computer, so its word for its own is enough with
/// `requireApproval` on: Ryan's two Macs, where one holds the other as added with Allow alone.
#[tokio::test]
async fn an_approved_device_vouches_for_its_computer_where_approval_is_required() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, _, _) = host(dir.path(), &issuer).await;
    let [app, limited, stranger, mac] = [(); 4].map(|()| DpopKey::generate().thumbprint());
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![app.clone(), limited.clone()],
            read_only_clients: vec![limited.clone()],
            approved_hosts: vec![mac.clone()],
            allowed_hosts: vec![mac.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let vouch = async |client: &mut Client, by: &str, user: &str| {
        let params = AccessMergeParams {
            proof: Some(proof(&issuer, user, Some(by), Some(&mac))),
            ..AccessMergeParams::default()
        };
        client.call::<AccessMerge>(params).await.unwrap()
    };
    for (by, user) in [(&limited, USER), (&stranger, USER), (&app, "user_2")] {
        assert!(vouch(&mut client, by, user).await.joined_hosts.is_empty());
    }
    let state = vouch(&mut client, &app, USER).await;
    assert_eq!(state.joined_hosts, std::slice::from_ref(&mac));
    assert_eq!(state.require_approval, Some(true));

    // Removed, it takes more than that to come back.
    let state = client
        .call::<AccessForgetHost>(AccessForgetHostParams {
            host_id: mac.clone(),
        })
        .await
        .unwrap();
    assert!(state.joined_hosts.is_empty());
    let state = vouch(&mut client, &app, USER).await;
    assert!(state.joined_hosts.is_empty());
    server.stop().await;
}

/// The computer a device runs on could approve that device's next key for every other computer, so
/// it's trusted no longer than the device. Limiting the device requires approval, so its computer
/// doesn't come back by itself with a new key. With the old key it doesn't even once the user turns
/// that off.
///
/// Each round tries one key. Nothing says when a computer was turned down, and one with a new key may
/// join if its proof is only looked at once approval is off.
#[tokio::test]
async fn a_limited_devices_computer_is_no_longer_trusted() {
    let issuer = clerk().await;
    for (remove, turned_off) in [(true, false), (true, true), (false, false), (false, true)] {
        let hub = Hub::start().await;
        let (dir, laptop) = (temp_dir(), temp_dir());
        let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
        let (key, computer) = (thumbprint(laptop.path()), DpopKey::generate());
        let shown = proof(&issuer, USER, Some(&key), Some(&computer.thumbprint()));
        hub.say(hello(&computer, Some(shown.clone())));
        let state = until(&mut client, |state| !state.joined_hosts.is_empty()).await;
        assert_eq!(state.joined_hosts, [computer.thumbprint()]);

        let joined = join(&issuer, &routes, &host_id, &shown, laptop.path()).await;
        assert!(let_in(&joined), "{joined:?}");
        let mut lists = AccessMergeParams::default();
        if remove {
            lists.removed_clients.push(key);
        } else {
            lists.read_only_clients.push(key);
        }
        let state = client.call::<AccessMerge>(lists).await.unwrap();
        assert!(state.joined_hosts.is_empty(), "{:?}", state.joined_hosts);
        assert_eq!(state.require_approval, Some(true));

        let fresh = temp_dir();
        let next = proof(
            &issuer,
            USER,
            Some(&thumbprint(fresh.path())),
            Some(&computer.thumbprint()),
        );
        let back = join(&issuer, &routes, &host_id, &next, fresh.path()).await;
        assert!(asked(&back), "{back:?}");
        if turned_off {
            require_approval(&mut client, false).await;
        }
        let again = if turned_off { shown } else { next };
        hub.say(hello(&computer, Some(again)));
        sleep(Duration::from_millis(200)).await;
        let state = access(&mut client).await;
        assert!(state.joined_hosts.is_empty(), "{:?}", state.joined_hosts);
        server.stop().await;
    }
}

/// Two computers wake at once. Each comes to trust the other and learns what it removed while the
/// other slept, though neither has an app open.
#[tokio::test]
async fn two_computers_that_wake_together_trust_each_other_and_catch_up() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let dirs = [temp_dir(), temp_dir()];
    let [phone, tablet] = [(); 2].map(|()| DpopKey::generate().thumbprint());
    let mut ids = Vec::new();
    // Each is set up and removes or limits a device while the relay is out of reach.
    for (dir, removed, read_only) in [
        (&dirs[0], vec![phone.clone()], vec![]),
        (&dirs[1], vec![], vec![tablet.clone()]),
    ] {
        let (server, mut client, _, id) = host(dir.path(), &issuer).await;
        let state = client
            .call::<AccessProve>(proof(&issuer, USER, None, Some(&id)))
            .await
            .unwrap();
        assert_eq!(state.proven, Some(true));
        client
            .call::<AccessMerge>(AccessMergeParams {
                removed_clients: removed,
                read_only_clients: read_only,
                require_approval: Some(false),
                ..AccessMergeParams::default()
            })
            .await
            .unwrap();
        ids.push(id);
        server.stop().await;
    }
    let mut running = Vec::new();
    for dir in &dirs {
        let mut config = config(dir.path(), &issuer, &hub.url, free_port());
        config.join_settle = Duration::from_millis(500);
        let server = InProcess::start(config);
        let client = Client::ready(&server.socket).await;
        running.push((server, client));
    }
    for ((_, client), other) in running.iter_mut().zip([&ids[1], &ids[0]]) {
        let caught_up = |state: &AccessState| {
            state.removed_clients == [phone.clone()] && state.read_only_clients == [tablet.clone()]
        };
        let state = until(client, caught_up).await;
        assert!(caught_up(&state), "{state:?}");
        assert_eq!(state.joined_hosts, std::slice::from_ref(other));
    }
    for (server, _) in running {
        server.stop().await;
    }
}

/// A computer asleep as a laptop was removed wakes to find it at the door, under its old keys and a
/// new one, before it has heard. It asks the others first. One that trusts none of them yet can't
/// tell whose word counts, so it takes nobody's, and asks the user.
#[tokio::test]
async fn a_computer_that_was_off_hears_of_a_removal_before_anything_joins() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (awake, laptop) = (temp_dir(), temp_dir());
    let (first, mut client, _, id) =
        host_at(config(awake.path(), &issuer, &hub.url, free_port())).await;
    client
        .call::<AccessProve>(proof(&issuer, USER, None, Some(&id)))
        .await
        .unwrap();
    let old_key = thumbprint(laptop.path());
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: old_key.clone(),
        })
        .await
        .unwrap();
    let [stolen, new] = [(); 2].map(|()| DpopKey::generate());
    client
        .call::<AccessForgetHost>(AccessForgetHostParams {
            host_id: stolen.thumbprint(),
        })
        .await
        .unwrap();

    for trusts in [true, false] {
        let asleep = temp_dir();
        let mut config = config(asleep.path(), &issuer, &hub.url, free_port());
        config.join_settle = Duration::from_secs(1);
        let (second, mut waking, route, host_id) = host_at(config).await;
        // The laptop's computer was added with Allow alone here too.
        waking
            .call::<AccessMerge>(AccessMergeParams {
                approved_hosts: vec![if trusts {
                    id.clone()
                } else {
                    stolen.thumbprint()
                }],
                allowed_hosts: vec![stolen.thumbprint()],
                ..AccessMergeParams::default()
            })
            .await
            .unwrap();
        for computer in [&stolen, &new] {
            let own = proof(&issuer, USER, None, Some(&computer.thumbprint()));
            hub.say(hello(computer, Some(own)));
        }
        // It asks, as on each connection to the relay.
        waking
            .call::<AccessProve>(proof(&issuer, USER, None, Some(&host_id)))
            .await
            .unwrap();
        let (routes, fresh) = ([route], temp_dir());
        let back = join_as_itself(&issuer, &routes, &host_id, fresh.path()).await;
        assert!(asked(&back), "{back:?}");
        sleep(Duration::from_millis(200)).await;
        let state = access(&mut waking).await;
        assert_eq!(state.require_approval, Some(true));
        assert!(state.joined_hosts.is_empty(), "{:?}", state.joined_hosts);
        let heard = if trusts {
            vec![old_key.clone()]
        } else {
            vec![]
        };
        assert_eq!(state.removed_clients, heard);
        second.stop().await;
    }
    first.stop().await;
}

/// A browser starts read-only, which is no reason to ask about devices, here or on the account's
/// other computers. A device the user made read-only is, unless they turned that off there.
#[tokio::test]
async fn only_a_limit_the_user_chose_turns_require_approval_on_elsewhere() {
    let issuer = clerk().await;
    let key = DpopKey::generate().thumbprint();
    let keys = vec![key.clone()];
    let device = Report {
        made_read_only: keys.clone(),
        approval: true,
        ..empty()
    };
    let unknown = Report {
        read_only: keys.clone(),
        approval: true,
        ..empty()
    };
    let off = Report {
        approval: false,
        ..device.clone()
    };
    let browser = Report {
        browsers: keys.clone(),
        approval: true,
        ..empty()
    };
    let cases = [
        (browser, false),
        (off, false),
        (unknown, true),
        (device, true),
    ];
    for (said, on) in cases {
        let hub = Hub::start().await;
        let dir = temp_dir();
        let (server, mut client, _, _) = host_on(&hub, dir.path(), &issuer).await;
        let other = DpopKey::generate();
        let own = proof(&issuer, USER, None, Some(&other.thumbprint()));
        hub.say(hello(&other, Some(own)));
        until(&mut client, |state| !state.joined_hosts.is_empty()).await;
        hub.say(remote::signed_report(&other, USER, &said));
        let state = until(&mut client, |state| !state.read_only_clients.is_empty()).await;
        assert_eq!(state.read_only_clients, keys);
        assert_eq!(state.browser_clients, said.browsers);
        assert_eq!(state.require_approval, Some(on));
        server.stop().await;
    }
}

/// An app from before browsers' keys were told apart copied one here, so it looks like a device the
/// user made read-only.
#[tokio::test]
async fn approval_goes_off_once_an_app_says_a_read_only_key_is_a_browsers() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let dir = temp_dir();
    let (server, mut client, _, _) = host_on(&hub, dir.path(), &issuer).await;
    let browser = vec![DpopKey::generate().thumbprint()];
    let copied = |browsers: &[String]| AccessMergeParams {
        read_only_clients: browser.clone(),
        browser_clients: browsers.to_vec(),
        ..AccessMergeParams::default()
    };
    let state = client.call::<AccessMerge>(copied(&[])).await.unwrap();
    assert_eq!(state.require_approval, Some(true));
    // A computer it kept out joins then, by a proof it's asked for again.
    let mac = Arc::new(DpopKey::generate());
    let own = proof(&issuer, USER, None, Some(&mac.thumbprint()));
    let shown = Report {
        proof: Some(own),
        ..empty()
    };
    hub.answers(&mac, shown.clone());
    hub.say(remote::signed_report(&mac, USER, &shown));
    sleep(Duration::from_millis(200)).await;
    assert!(access(&mut client).await.joined_hosts.is_empty());
    let state = client.call::<AccessMerge>(copied(&browser)).await.unwrap();
    assert_eq!(state.require_approval, Some(false));
    assert_eq!(state.read_only_clients, browser);
    let state = until(&mut client, |state| !state.joined_hosts.is_empty()).await;
    assert_eq!(state.joined_hosts, [mac.thumbprint()]);
    server.stop().await;
}

/// What a computer says counts only as it signed it, and only while it's fresh.
#[tokio::test]
async fn a_report_changed_or_kept_on_the_way_counts_for_nothing() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let dir = temp_dir();
    let (server, mut client, _, _) = host_on(&hub, dir.path(), &issuer).await;
    let [server_key, other] = [(); 2].map(|()| DpopKey::generate());
    // Signed once, since another one a second later isn't the same.
    let own = proof(&issuer, USER, None, Some(&server_key.thumbprint()));
    let at = now_ms();
    let report = |at, proof| Report {
        at,
        proof,
        ..empty()
    };
    let good = remote::signed_report(&server_key, USER, &report(at, Some(own.clone())));
    let changed = |from: &str, to: &str| {
        assert!(good.contains(from), "{from} isn't in {good}");
        good.replace(from, to)
    };
    // As it is in a statement, which has the report as a string.
    let text = |proof: &AccountProof| {
        let quoted = json!(serde_json::to_string(proof).unwrap()).to_string();
        quoted.trim_matches('"').to_owned()
    };
    let device = DpopKey::generate().thumbprint();
    let swapped = proof(&issuer, USER, Some(&device), Some(&server_key.thumbprint()));
    let unproven = remote::signed_report(&server_key, USER, &report(at, None));
    let mut beside: serde_json::Value = serde_json::from_str(&unproven).unwrap();
    beside["proof"] = json!(own);
    let others: serde_json::Value = serde_json::from_str(&hello(&other, None)).unwrap();
    let mut relabeled: serde_json::Value = serde_json::from_str(&good).unwrap();
    (relabeled["x"], relabeled["y"]) = (others["x"].clone(), others["y"].clone());
    let signed_at = |at| remote::signed_report(&server_key, USER, &report(at, Some(own.clone())));
    for bad in [
        changed(&text(&own), &text(&swapped)),
        changed(&at.to_string(), &(at + 1).to_string()),
        relabeled.to_string(),
        beside.to_string(),
        remote::signed_report(&server_key, "user_2", &report(at, Some(own.clone()))),
        signed_at(at - 11 * 60_000),
        signed_at(at + 11 * 60_000),
        signed_at(0),
    ] {
        hub.say(bad);
    }
    sleep(Duration::from_millis(500)).await;
    assert!(access(&mut client).await.joined_hosts.is_empty());
    hub.say(good);
    let state = until(&mut client, |state| !state.joined_hosts.is_empty()).await;
    assert_eq!(state.joined_hosts, [server_key.thumbprint()]);
    server.stop().await;
}

/// A computer that joined names its app's key, which is no way around `requireApproval`.
#[tokio::test]
async fn no_computer_brings_a_new_device_in_where_approval_is_required() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    let mac = DpopKey::generate();
    let both = proof(
        &issuer,
        USER,
        Some(&thumbprint(phone.path())),
        Some(&mac.thumbprint()),
    );
    hub.say(hello(&mac, Some(both.clone())));
    until(&mut client, |state| !state.joined_hosts.is_empty()).await;
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: DpopKey::generate().thumbprint(),
        })
        .await
        .unwrap();
    let back = join(&issuer, &routes, &host_id, &both, phone.path()).await;
    assert!(asked(&back), "{back:?}");
    server.stop().await;
}

/// A silent computer may have removed something, so it's never taken for one that didn't.
#[tokio::test]
async fn nothing_joins_while_another_computer_online_is_silent() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    let [silent, mac] = [(); 2].map(|()| DpopKey::generate());
    hub.lists(&silent.thumbprint(), "Old Mac");
    let shown = proof(&issuer, USER, None, Some(&mac.thumbprint()));
    hub.say(hello(&mac, Some(shown)));
    let back = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(asked(&back), "{back:?}");
    let state = access(&mut client).await;
    assert_eq!(state.unanswered, ["Old Mac"]);
    assert_eq!(state.require_approval, Some(false));
    assert!(state.pending.is_some() && state.joined_hosts.is_empty());

    // An answer to somebody else, or to an earlier connection, isn't one.
    let elsewhere = Report {
        answers: vec!["another question's id".to_owned()],
        ..empty()
    };
    hub.say(remote::signed_report(&silent, USER, &elsewhere));
    let back = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(asked(&back), "{back:?}");

    hub.drops(&silent.thumbprint());
    let joined = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(let_in(&joined), "{joined:?}");
    let state = access(&mut client).await;
    assert!(state.unanswered.is_empty() && state.pending.is_none());

    // Once it answers, nothing waits for it. It's asked again within seconds.
    let silent = Arc::new(silent);
    hub.answers(&silent, empty());
    let (tablet, laptop) = (temp_dir(), temp_dir());
    let mut joined = join_as_itself(&issuer, &routes, &host_id, tablet.path()).await;
    for _ in 0..3 {
        if asked(&joined) {
            joined = join_as_itself(&issuer, &routes, &host_id, tablet.path()).await;
        }
    }
    assert!(let_in(&joined), "{joined:?}");

    // One that came online just now counts too.
    hub.lists(&DpopKey::generate().thumbprint(), "Old Mini");
    let waits = join_as_itself(&issuer, &routes, &host_id, laptop.path()).await;
    assert!(asked(&waits), "{waits:?}");
    server.stop().await;
}

/// It may be a fake one, so nothing is removed on its word. But it may be a server signed in over
/// SSH, where the user removed something, so new devices ask from then on.
#[tokio::test]
async fn a_removal_on_a_computer_that_isnt_trusted_requires_approval_and_removes_nothing() {
    let issuer = clerk().await;
    let gone = DpopKey::generate().thumbprint();
    let keys = std::slice::from_ref(&gone);
    let report = Report {
        removed: keys.to_vec(),
        approval: true,
        ..empty()
    };
    for told in [false, true] {
        let hub = Hub::start().await;
        let (dir, phone) = (temp_dir(), temp_dir());
        let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
        // Nor does it matter what an app once copied here.
        client
            .call::<AccessMerge>(AccessMergeParams {
                approved_clients: vec![gone.clone()],
                require_approval: Some(false),
                ..AccessMergeParams::default()
            })
            .await
            .unwrap();
        let nas = Arc::new(DpopKey::generate());
        if told {
            hub.say(remote::signed_removal(&nas, USER, keys));
            let on = |state: &AccessState| state.require_approval == Some(true);
            assert!(on(&until(&mut client, on).await));
        } else {
            // It was removed while this computer was off, so it only says so when asked.
            hub.answers(&nas, report.clone());
        }
        let back = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
        assert!(asked(&back), "{back:?}");
        let state = access(&mut client).await;
        assert_eq!(state.require_approval, Some(true));
        assert!(state.removed_clients.is_empty());
        assert_eq!(state.approved_clients, keys);

        // It says so again on each connection, which the user has dealt with once they turn it off.
        require_approval(&mut client, false).await;
        hub.say(remote::signed_removal(&nas, USER, keys));
        let joined = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
        assert!(let_in(&joined), "{joined:?}");
        server.stop().await;
    }
}

/// Everything is checked again as a device joins, since it may have waited for the others.
#[tokio::test]
async fn a_removal_that_comes_while_a_device_waits_keeps_it_out() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    let mac = Arc::new(DpopKey::generate());
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_hosts: vec![mac.thumbprint()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    // Silent for a second, so the device waits on it, and then it removes something and answers.
    hub.lists(&mac.thumbprint(), "Mac");
    let removal = async {
        sleep(Duration::from_secs(1)).await;
        let gone = DpopKey::generate().thumbprint();
        hub.say(remote::signed_removal(&mac, USER, &[gone]));
        hub.answers(&mac, empty());
    };
    let waiting = join_as_itself(&issuer, &routes, &host_id, phone.path());
    let (back, ()) = tokio::join!(waiting, removal);
    assert!(asked(&back), "{back:?}");
    let state = access(&mut client).await;
    assert_eq!(state.removed_clients.len(), 1);
    assert!(state.unanswered.is_empty() && state.joined_clients.is_empty());
    server.stop().await;
}

/// The wait for the others may be long enough for this computer to change accounts.
#[tokio::test]
async fn what_waits_to_join_as_the_computer_changes_accounts_stays_out() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    let [silent, mac] = [(); 2].map(|()| DpopKey::generate());
    hub.lists(&silent.thumbprint(), "Mac");
    let own = proof(&issuer, USER, None, Some(&mac.thumbprint()));
    hub.say(hello(&mac, Some(own)));
    let changes = async {
        sleep(Duration::from_secs(1)).await;
        let signed = client.call::<RelaySign>(RelaySignParams {
            token_hash: "hash".to_owned(),
            user_id: Some("user_2".to_owned()),
            issuer: Some(issuer.clone()),
        });
        signed.await.unwrap();
        hub.drops(&silent.thumbprint());
    };
    let waiting = join_as_itself(&issuer, &routes, &host_id, phone.path());
    let (back, ()) = tokio::join!(waiting, changes);
    assert!(matches!(back, Err(remote::Error::Refused)), "{back:?}");
    sleep(Duration::from_millis(500)).await;
    let state = access(&mut client).await;
    assert!(state.joined_clients.is_empty() && state.joined_hosts.is_empty());
    assert!(state.pending.is_none(), "nor does it ask");
    server.stop().await;
}

/// A device's word for its computer is checked again as it's written, too.
#[tokio::test]
async fn a_device_vouches_for_its_computer_only_on_the_account_its_proof_is_for() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, _, _) = host(dir.path(), &issuer).await;
    let mut app = Client::ready(&server.socket).await;
    let [device, mac] = [(); 2].map(|()| DpopKey::generate().thumbprint());
    let word = AccessMergeParams {
        approved_clients: vec![device.clone()],
        proof: Some(proof(&issuer, USER, Some(&device), Some(&mac))),
        ..AccessMergeParams::default()
    };
    let other = RelaySignParams {
        token_hash: "hash".to_owned(),
        user_id: Some("user_2".to_owned()),
        issuer: Some(issuer.clone()),
    };
    // While nothing can be written, the account's change waits, and then the device's word behind it.
    let db = rusqlite::Connection::open(dir.path().join("plxd.sqlite3")).unwrap();
    db.execute_batch("BEGIN IMMEDIATE").unwrap();
    let vouching = async {
        sleep(Duration::from_millis(500)).await;
        app.call::<AccessMerge>(word).await
    };
    let written = async {
        sleep(Duration::from_millis(1500)).await;
        db.execute_batch("COMMIT").unwrap();
    };
    let (changed, vouched, ()) = tokio::join!(client.call::<RelaySign>(other), vouching, written);
    changed.unwrap();
    let state = vouched.unwrap();
    assert_eq!(state.account.as_deref(), Some("user_2"));
    assert_eq!(state.approved_clients, [device]);
    assert!(state.joined_hosts.is_empty());
    server.stop().await;
}

/// The relay takes only so many requests a minute, for everything the user does.
#[tokio::test]
async fn a_list_the_relay_doesnt_give_is_asked_for_about_once_a_second() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, _client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    let before = {
        let mut account = hub.account.lock().unwrap();
        account.fails = true;
        account.asked
    };
    let back = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(asked(&back), "{back:?}");
    let times = hub.account.lock().unwrap().asked - before;
    assert!((2..=5).contains(&times), "{times}");
    server.stop().await;
}

/// A computer removed at the relay is offline, so it can't say what it removed. The relay's list of
/// those that left is enough to ask the user.
#[tokio::test]
async fn a_known_computer_that_left_the_account_requires_approval() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    let [known, unknown] = [(); 2].map(|()| DpopKey::generate().thumbprint());
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_hosts: vec![known.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    hub.account.lock().unwrap().removed = vec![unknown, known];
    let back = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(asked(&back), "{back:?}");
    assert_eq!(access(&mut client).await.require_approval, Some(true));
    require_approval(&mut client, false).await;
    let joined = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(let_in(&joined), "{joined:?}");
    server.stop().await;
}

/// The relay takes 30 statements a minute from each computer and drops the rest, so a computer that
/// answered every question would have none left for a removal.
#[tokio::test]
async fn a_computer_asked_all_the_time_still_tells_of_a_removal_at_once() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, other_dir) = (temp_dir(), temp_dir());
    let (server, mut client, _, id) = host_on(&hub, dir.path(), &issuer).await;
    let (other, mut told, _, _) = host_on(&hub, other_dir.path(), &issuer).await;
    told.call::<AccessMerge>(AccessMergeParams {
        approved_hosts: vec![id.clone()],
        ..AccessMergeParams::default()
    })
    .await
    .unwrap();
    let stranger = DpopKey::generate();
    for n in 0..100 {
        let ask = Some(remote::Ask {
            id: format!("question number {n}"),
            to: None,
        });
        let report = Report { ask, ..empty() };
        hub.say(remote::signed_report(&stranger, USER, &report));
    }
    sleep(Duration::from_secs(1)).await;
    let gone = DpopKey::generate().thumbprint();
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: gone.clone(),
        })
        .await
        .unwrap();
    let state = until(&mut told, |state| !state.removed_clients.is_empty()).await;
    assert_eq!(state.removed_clients, [gone]);
    let sent = hub.account.lock().unwrap().sent[&id];
    assert!(sent < 10, "{sent} statements for 100 questions");
    other.stop().await;
    server.stop().await;
}

/// What joined did so by being on the account this computer was on. What the user approved by hand
/// is about the device, so it stays.
#[tokio::test]
async fn a_computer_that_changes_accounts_keeps_only_what_the_user_approved() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone, tablet) = (temp_dir(), temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    client
        .call::<HostSettingsSet>(HostSettingsSetParams {
            agent_work: Some(true),
            ..HostSettingsSetParams::default()
        })
        .await
        .unwrap();
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![thumbprint(tablet.path())],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    for device in [&phone, &tablet] {
        let joined = join_as_itself(&issuer, &routes, &host_id, device.path()).await;
        assert!(let_in(&joined), "{joined:?}");
    }
    let mac = DpopKey::generate();
    let own = proof(&issuer, USER, None, Some(&mac.thumbprint()));
    hub.say(hello(&mac, Some(own)));
    until(&mut client, |state| !state.joined_hosts.is_empty()).await;
    let port = routes[0].rsplit(':').next().unwrap().parse().unwrap();
    assert_eq!(ask(port, &mac).await.0, 200);
    let mut app = open_account(&routes, &host_id, phone.path()).await.unwrap();
    app.initialize().await;

    let on = async |client: &mut Client, user: &str| {
        let signed = client.call::<RelaySign>(RelaySignParams {
            token_hash: "hash".to_owned(),
            user_id: Some(user.to_owned()),
            issuer: Some(issuer.clone()),
        });
        signed.await.unwrap();
    };
    on(&mut client, USER).await;
    assert_eq!(access(&mut client).await.joined_hosts.len(), 1, "the same");
    on(&mut client, "user_2").await;
    assert!(app.closes().await);
    let state = access(&mut client).await;
    assert!(state.joined_clients.is_empty() && state.joined_hosts.is_empty());
    assert_eq!(state.approved_clients, [thumbprint(tablet.path())]);
    let again = open_account(&routes, &host_id, phone.path()).await;
    assert!(matches!(again, Err(remote::Error::Refused)));
    assert_eq!(ask(port, &mac).await.0, 403);
    assert!(open_account(&routes, &host_id, tablet.path()).await.is_ok());
    let sessions = client.call::<RemoteSessions>(RemoteSessionsParams {}).await;
    let sessions = sessions.unwrap().sessions;
    assert_eq!(sessions.len(), 1, "only the approved one's: {sessions:?}");
    server.stop().await;
}

/// Nor is there a `requireApproval` to switch until then.
#[tokio::test]
async fn once_signed_out_a_computer_takes_no_proof_until_someone_signs_in_there() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let (dir, phone, tablet) = (temp_dir(), temp_dir(), temp_dir());
    let (server, mut client, routes, host_id) = host_on(&hub, dir.path(), &issuer).await;
    client
        .call::<AccessProve>(proof(&issuer, USER, None, Some(&host_id)))
        .await
        .unwrap();
    let joined = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
    assert!(let_in(&joined), "{joined:?}");

    let setting = async |client: &mut Client| {
        let settings = client.call::<HostSettingsGet>(HostSettingsGetParams {});
        settings.await.unwrap().require_approval
    };
    assert_eq!(setting(&mut client).await, Some(false));
    let signed_out = client.call::<AccessSignOut>(AccessSignOutParams {}).await;
    assert_eq!(signed_out.unwrap().proven, Some(false));
    assert_eq!(setting(&mut client).await, None);
    let set = client.call::<HostSettingsSet>(HostSettingsSetParams {
        require_approval: Some(false),
        ..HostSettingsSetParams::default()
    });
    assert_eq!(set.await.unwrap().require_approval, None);
    let mac = DpopKey::generate();
    let shown = proof(&issuer, USER, None, Some(&mac.thumbprint()));
    hub.say(hello(&mac, Some(shown.clone())));
    // Another computer's app that registers this one again doesn't sign it in.
    let registered = client.call::<RelaySign>(RelaySignParams {
        token_hash: "hash".to_owned(),
        user_id: Some(USER.to_owned()),
        issuer: Some(issuer.clone()),
    });
    registered.await.unwrap();
    let new = join_as_itself(&issuer, &routes, &host_id, tablet.path()).await;
    assert!(asked(&new), "{new:?}");
    let named = |device: &Path| {
        let device = thumbprint(device);
        proof(&issuer, USER, Some(&device), Some(&mac.thumbprint()))
    };
    // What's in stays in, but brings no computer along.
    let back = join(
        &issuer,
        &routes,
        &host_id,
        &named(phone.path()),
        phone.path(),
    )
    .await;
    assert!(let_in(&back), "{back:?}");
    // Nor does a device the user approved.
    let approved = DpopKey::generate().thumbprint();
    let vouches = client.call::<AccessMerge>(AccessMergeParams {
        approved_clients: vec![approved.clone()],
        proof: Some(proof(
            &issuer,
            USER,
            Some(&approved),
            Some(&mac.thumbprint()),
        )),
        ..AccessMergeParams::default()
    });
    vouches.await.unwrap();
    sleep(Duration::from_millis(300)).await;
    let state = access(&mut client).await;
    assert!(state.joined_hosts.is_empty());
    assert_eq!(state.joined_clients.len(), 1);
    assert_eq!(state.require_approval, Some(false));

    let sign_in = async |client: &mut Client, user: &str| {
        let registered = client.call::<RelayRegister>(RelayRegisterParams {
            token: token(&issuer, user),
            signed: None,
        });
        registered.await.unwrap();
    };
    sign_in(&mut client, USER).await;
    assert_eq!(setting(&mut client).await, Some(false));
    let joined = join_as_itself(&issuer, &routes, &host_id, tablet.path()).await;
    assert!(let_in(&joined), "{joined:?}");
    hub.say(hello(&mac, Some(shown)));
    let state = until(&mut client, |state| !state.joined_hosts.is_empty()).await;
    assert_eq!(state.joined_hosts, [mac.thumbprint()]);

    // Out again, and in to another account, whose own proofs count and no others.
    let signed_out = client.call::<AccessSignOut>(AccessSignOutParams {}).await;
    signed_out.unwrap();
    sign_in(&mut client, "user_2").await;
    let state = access(&mut client).await;
    assert!(state.joined_clients.is_empty() && state.joined_hosts.is_empty());
    let key = thumbprint(tablet.path());
    for (user, joins) in [(USER, false), ("user_2", true)] {
        let proof = proof(&issuer, user, Some(&key), None);
        let token = token(&issuer, "user_2");
        let shown = remote::join(&routes, &host_id, &token, "pad", &proof, tablet.path()).await;
        let shown = shown.map(|(_, signed_in)| signed_in);
        assert_eq!((let_in(&shown), asked(&shown)), (joins, !joins), "{user}");
    }
    server.stop().await;
}

/// While accounts move from Clerk's development instance to production, both are trusted here. Only
/// production's proofs let anything in.
#[tokio::test]
async fn a_proof_from_the_instance_accounts_moved_from_lets_nobody_in() {
    let (home, development) = (clerk().await, clerk().await);
    let hub = Hub::start().await;
    let (dir, phone) = (temp_dir(), temp_dir());
    let mut settings = config(dir.path(), &home, &hub.url, free_port());
    settings.join_settle = Duration::ZERO;
    settings.clerk_legacy = Some(plxd::clerk::Config {
        issuer: development.clone(),
        ..settings.clerk.clone()
    });
    let (server, mut client, route, host_id) = host_as(settings, Some(development.clone())).await;
    let back = join_as_itself(&development, &[route], &host_id, phone.path()).await;
    assert!(asked(&back), "it still signs in to ask: {back:?}");
    let mac = DpopKey::generate();
    let own = proof(&development, USER, None, Some(&mac.thumbprint()));
    hub.say(hello(&mac, Some(own)));
    sleep(Duration::from_millis(300)).await;
    let state = access(&mut client).await;
    assert!(state.joined_clients.is_empty() && state.joined_hosts.is_empty());
    server.stop().await;
}

/// With no relay connection there's nobody to ask what was removed, so a new device asks the user.
/// With one, and no other computer online, it joins.
#[tokio::test]
async fn a_new_computer_joins_devices_only_once_the_relay_connection_settled() {
    let issuer = clerk().await;
    let phone = temp_dir();
    for (relay, welcome) in [(NO_RELAY.to_owned(), false), (Hub::start().await.url, true)] {
        let dir = temp_dir();
        let mut config = config(dir.path(), &issuer, &relay, free_port());
        config.join_settle = Duration::from_millis(300);
        let (server, _, route, host_id) = host_at(config).await;
        let routes = [route];
        let signed_in = join_as_itself(&issuer, &routes, &host_id, phone.path()).await;
        assert_eq!(let_in(&signed_in), welcome, "{signed_in:?}");
        server.stop().await;
    }
}

/// A computer takes only its own proof from an app, and shows it only on the account it's for.
#[tokio::test]
async fn a_computer_keeps_only_its_own_proof() {
    let issuer = clerk().await;
    let hub = Hub::start().await;
    let heard = Arc::new(Mutex::new(Vec::new()));
    let (mut all, kept) = (hub.all.subscribe(), Arc::clone(&heard));
    tokio::spawn(async move {
        while let Ok((_, statement)) = all.recv().await {
            kept.lock().unwrap().push(statement);
        }
    });
    let dir = temp_dir();
    let (server, mut client, _, id) =
        host_at(config(dir.path(), &issuer, &hub.url, free_port())).await;
    assert_eq!(access(&mut client).await.proven, Some(false));
    let other = DpopKey::generate().thumbprint();
    for wrong in [
        proof(&issuer, USER, None, Some(&other)),
        proof(&issuer, "user_2", None, Some(&id)),
        proof(&issuer, USER, Some(&id), None),
    ] {
        assert!(client.call::<AccessProve>(wrong).await.is_err());
    }
    // The app's own key and its computer's, named by one sign-in.
    let both = proof(&issuer, USER, Some(&other), Some(&id));
    let state = client.call::<AccessProve>(both.clone()).await.unwrap();
    assert_eq!(state.proven, Some(true));
    let deadline = Instant::now() + Duration::from_secs(5);
    let shown = loop {
        let said = heard.lock().unwrap().clone();
        let reports = said
            .iter()
            .filter_map(|s| remote::open_report(s, USER, now_ms()).ok());
        let shown = { reports }.find_map(|(by, report)| report.proof.map(|proof| (by, proof)));
        if shown.is_some() || Instant::now() > deadline {
            break shown;
        }
        sleep(Duration::from_millis(20)).await;
    };
    assert_eq!(shown, Some((id, both)));
    server.stop().await;
}
