//! Account sign-in on the remote listener (0091): a client of this host's account is pinned by
//! the host id, gets a session only once its key is approved, a removed key never again, and a
//! setup code approves the device that types it, within its run limit.

use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;

use futures_util::{SinkExt as _, StreamExt as _};
use parallax_protocol::methods::{
    AccessApprove, AccessDeny, AccessForgetHost, AccessGet, AccessMerge, AccessRemove,
    AccessSetupCode, HostSettingsSet, RelayId, RelayMove, RelayPushKey, RelayRegister, RelaySign,
    RemoteRevoke, RemoteSessions,
};
use parallax_protocol::{
    AccessApproveParams, AccessForgetHostParams, AccessGetParams, AccessMergeParams,
    AccessRemoveParams, AccessRequestParams, AccessSetupCodeParams, AccessState, ErrorKind,
    HostSettingsSetParams, RelayIdParams, RelayMoveParams, RelayPushKeyParams, RelayRegisterParams,
    RelaySignParams, RemoteRevokeParams, RemoteSessionsParams,
};
use plxd::remote::{self, SignIn};
use ring::rand::SystemRandom;
use ring::rsa::{KeyPair, PublicKeyComponents};
use rustls::pki_types::PrivatePkcs8KeyDer;
use serde_json::json;
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpListener;
use tokio::sync::mpsc;
use tokio::time::{Instant, sleep, timeout};
use tokio_tungstenite::tungstenite::Message;

use crate::connect::free_port;
use crate::remote::{
    LOOPBACK, Logged, https, listening, open_account, refusal, set_remote, try_listening,
};
use crate::support::{Client, InProcess, kind, temp_dir};

pub(crate) const USER: &str = "user_1";

fn clerk_key() -> KeyPair {
    KeyPair::from_der(include_bytes!("../fixtures/clerk-test-key.der")).unwrap()
}

/// Serves the test key as a Clerk instance's JWKS on loopback, and answers with its issuer.
pub(crate) async fn clerk() -> String {
    clerk_signing_as("k1").await
}

/// [`clerk`], which calls its signing key `kid`.
pub(crate) async fn clerk_signing_as(kid: &str) -> String {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
    let issuer = format!("http://{}", listener.local_addr().unwrap());
    let public: PublicKeyComponents<Vec<u8>> = clerk_key().public().into();
    let jwks = json!({ "keys": [{
        "kty": "RSA", "kid": kid, "n": remote::base64url(&public.n), "e": remote::base64url(&public.e),
    }] })
    .to_string();
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = [0; 4096];
            let _ = stream.read(&mut request).await;
            let answer = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{jwks}",
                jwks.len()
            );
            let _ = stream.write_all(answer.as_bytes()).await;
        }
    });
    issuer
}

/// A fresh session token of `user` from the Clerk instance at `issuer`.
pub(crate) fn token(issuer: &str, user: &str) -> String {
    token_at(issuer, user, remote::now_seconds())
}

/// A session token of `user` from the Clerk instance at `issuer`, issued at `now`.
fn token_at(issuer: &str, user: &str, now: i64) -> String {
    signed(&json!({ "iss": issuer, "sub": user, "sid": "sess", "iat": now, "exp": now + 600 }))
}

/// A fresh OAuth access token of `user` from the Clerk instance at `issuer`, for the application
/// `client_id`.
pub(crate) fn oauth_token(issuer: &str, user: &str, client_id: &str) -> String {
    let now = remote::now_seconds();
    signed(&json!({
        "iss": issuer, "sub": user, "client_id": client_id, "iat": now, "exp": now + 600,
    }))
}

/// `claims` as a JWT the test Clerk instance signed.
pub(crate) fn signed(claims: &serde_json::Value) -> String {
    signed_as("k1", claims)
}

/// `claims` as a JWT the test Clerk instance signed with the key it calls `kid`.
pub(crate) fn signed_as(kid: &str, claims: &serde_json::Value) -> String {
    let header = json!({ "alg": "RS256", "kid": kid });
    let input = format!(
        "{}.{}",
        remote::base64url(header.to_string().as_bytes()),
        remote::base64url(claims.to_string().as_bytes())
    );
    let key = clerk_key();
    let mut signature = vec![0; key.public().modulus_len()];
    key.sign(
        &ring::signature::RSA_PKCS1_SHA256,
        &SystemRandom::new(),
        input.as_bytes(),
        &mut signature,
    )
    .unwrap();
    format!("{input}.{}", remote::base64url(&signature))
}

/// A host's config: its listener on loopback `port`, the relay at `relay`, trusting `issuer`.
pub(crate) fn config(dir: &Path, issuer: &str, relay: &str, port: u16) -> plxd::server::Config {
    let mut config = InProcess::config(dir);
    config.remote_address = Some(LOOPBACK);
    config.remote_port = port;
    relay.clone_into(&mut config.relay_url);
    config.clerk = plxd::clerk::Config {
        issuer: issuer.to_owned(),
        client_ids: Vec::new(),
        hosted_client_ids: Vec::new(),
        device_client_ids: vec!["devices".to_owned()],
        authorized_parties: Vec::new(),
    };
    config
}

/// A host with `relay` and `remote` on, signed in to [`USER`]'s account, trusting `issuer`: the
/// server, a client on its socket, its route, and its host id.
async fn host(dir: &Path, issuer: &str) -> (InProcess, Client, String, String) {
    // Nothing answers here, so no relay is reached.
    host_at(config(dir, issuer, "http://127.0.0.1:9", free_port())).await
}

/// A port another listener took before plxd bound it, as another test's can: plxd says it can't
/// listen, and the host starts again on a new port, rather than going on with the other listener
/// answering at its route (PLX-1643).
#[tokio::test]
async fn a_host_whose_port_was_taken_starts_again_on_another() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let port = free_port();
    let _taken = std::net::TcpListener::bind((LOOPBACK, port)).unwrap();
    let (server, _, route, _) =
        host_at(config(dir.path(), &issuer, "http://127.0.0.1:9", port)).await;
    assert_ne!(route, format!("127.0.0.1:{port}"));
    server.stop().await;
}

/// [`host`], from `config`.
pub(crate) async fn host_at(config: plxd::server::Config) -> (InProcess, Client, String, String) {
    let issuer = config.clerk.issuer.clone();
    host_as(config, Some(issuer)).await
}

/// [`host_at`], with [`USER`] on the instance `issuer`, which absent is the development one, as an
/// app from before PLX-1465 names none. A host that can't bind its port, which another listener
/// took, starts again on a new one, up to three times (PLX-1643).
pub(crate) async fn host_as(
    mut config: plxd::server::Config,
    issuer: Option<String>,
) -> (InProcess, Client, String, String) {
    for _ in 0..3 {
        let port = config.remote_port;
        let server = InProcess::start(config.clone());
        let mut client = Client::ready(&server.socket).await;
        // The signing computer's app names the account; the relay never does.
        let signed = client
            .call::<RelaySign>(RelaySignParams {
                token_hash: "hash".to_owned(),
                user_id: Some(USER.to_owned()),
                issuer: issuer.clone(),
            })
            .await
            .unwrap();
        let id = client
            .call::<RelayId>(RelayIdParams::default())
            .await
            .unwrap();
        assert_eq!(id.host_id, signed.host_id);
        set_remote(&mut client, true).await;
        // Only a port another socket holds starts again. Any other bind error is a real failure.
        match try_listening(&mut client, port).await {
            Ok(()) => return (server, client, format!("127.0.0.1:{port}"), id.host_id),
            Err(problem)
                if problem.contains("is in use by another program")
                    || problem.contains("another listener answers") =>
            {
                eprintln!("plxd couldn't listen on {port}, starting again: {problem}");
            }
            Err(problem) => panic!("plxd couldn't listen on {port}: {problem}"),
        }
        drop(client);
        server.stop().await;
        config.remote_port = free_port();
    }
    panic!("plxd couldn't listen on three ports");
}

async fn set_relay(client: &mut Client, on: bool) {
    client
        .call::<HostSettingsSet>(HostSettingsSetParams {
            relay: Some(on),
            ..HostSettingsSetParams::default()
        })
        .await
        .unwrap();
}

pub(crate) async fn access(client: &mut Client) -> parallax_protocol::AccessState {
    client
        .call::<AccessGet>(AccessGetParams::default())
        .await
        .unwrap()
}

pub(crate) fn thumbprint(dir: &Path) -> String {
    remote::device_key(dir).unwrap().thumbprint()
}

/// Signs in to `host_id` with a fresh token of `user`, as `name`, from the computer whose data
/// folder is `dir`.
async fn sign_in(
    issuer: &str,
    routes: &[String],
    host_id: &str,
    user: &str,
    name: &str,
    dir: &Path,
) -> Result<(String, SignIn), remote::Error> {
    remote::sign_in(routes, host_id, &token(issuer, user), name, false, dir).await
}

/// [`sign_in`] with a new computer's code to compare, as its Allow dialog does: the request's id
/// and code.
async fn compare(
    issuer: &str,
    routes: &[String],
    host_id: &str,
    name: &str,
    dir: &Path,
) -> Result<(String, String, String), remote::Error> {
    let token = token(issuer, USER);
    let (route, signed_in) = remote::sign_in(routes, host_id, &token, name, true, dir).await?;
    let SignIn::Pending { request, code, .. } = signed_in else {
        panic!("{signed_in:?}");
    };
    Ok((route, request, code))
}

/// `POST /api/auth/account` at `route` with `token`, from a new key: its status and why.
async fn post_account(route: &str, token: &str) -> (u16, String) {
    let port: u16 = route.rsplit(':').next().unwrap().parse().unwrap();
    let key = remote::DpopKey::generate();
    let path = "/api/auth/account";
    let proof = key.proof("POST", &format!("https://{route}{path}"), Some(token));
    let body = json!({ "token": token, "clientLabel": "x" }).to_string();
    let (status, _, answer) = https(port, "POST", path, &[("DPoP", &proof)], &body).await;
    let answer: serde_json::Value = serde_json::from_slice(&answer).unwrap();
    let why = answer["error_description"].as_str().unwrap_or_default();
    (status, why.to_owned())
}

/// A relay on loopback that answers every request with `answer`.
async fn fake_relay(answer: String) -> String {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    tokio::spawn(async move {
        while let Ok((mut stream, _)) = listener.accept().await {
            let mut request = [0; 8192];
            let _ = stream.read(&mut request).await;
            let _ = stream.write_all(answer.as_bytes()).await;
        }
    });
    url
}

#[tokio::test]
async fn forgetting_a_computer_drops_its_approval_and_this_computers_session_for_it() {
    const OTHER: &str = "kZ3Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA";
    let issuer = clerk().await;
    let dir = temp_dir();
    let (_server, mut client, _, _) = host(dir.path(), &issuer).await;
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_hosts: vec![OTHER.to_owned()],
            allowed_hosts: vec![OTHER.to_owned()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    assert_eq!(access(&mut client).await.allowed_hosts, [OTHER]);
    let saved = dir.path().join("remote-hosts");
    std::fs::create_dir_all(&saved).unwrap();
    std::fs::write(saved.join(OTHER), "{}").unwrap();
    std::fs::write(saved.join(format!("{OTHER}.request")), "{}").unwrap();
    std::fs::write(saved.join(format!("{OTHER}.requests")), "[]").unwrap();

    let state = client
        .call::<AccessForgetHost>(AccessForgetHostParams {
            host_id: OTHER.to_owned(),
        })
        .await
        .unwrap();
    assert!(state.approved_hosts.is_empty());
    assert!(state.allowed_hosts.is_empty());
    assert_eq!(state.host_removals, removals(OTHER, 1));
    assert_eq!(std::fs::read_dir(&saved).unwrap().count(), 0);

    // The lists of a computer that was off, or of an older plxd, don't bring it back.
    let merge = |hosts: &[&str], host_removals| AccessMergeParams {
        approved_hosts: hosts.iter().map(|id| (*id).to_owned()).collect(),
        host_removals,
        ..AccessMergeParams::default()
    };
    let state = client
        .call::<AccessMerge>(merge(&[OTHER], BTreeMap::new()))
        .await
        .unwrap();
    assert!(state.approved_hosts.is_empty());

    // Doing it again, as a second computer's Remove would, leaves it removed.
    let state = client
        .call::<AccessForgetHost>(AccessForgetHostParams {
            host_id: OTHER.to_owned(),
        })
        .await
        .unwrap();
    assert_eq!(state.host_removals, removals(OTHER, 3));

    // Setting it up again brings it back.
    let state = client
        .call::<AccessMerge>(merge(&[OTHER], removals(OTHER, 4)))
        .await
        .unwrap();
    assert_eq!(state.approved_hosts, [OTHER]);

    // Another computer's removal, merged here, drops the saved session here as well.
    std::fs::write(saved.join(OTHER), "{}").unwrap();
    let state = client
        .call::<AccessMerge>(merge(&[], removals(OTHER, 5)))
        .await
        .unwrap();
    assert!(state.approved_hosts.is_empty());
    assert_eq!(std::fs::read_dir(&saved).unwrap().count(), 0);

    let refused = client
        .call::<AccessMerge>(merge(&[], removals("not an id", 1)))
        .await;
    assert!(refused.is_err());
}

fn removals(host: &str, count: u32) -> BTreeMap<String, u32> {
    BTreeMap::from([(host.to_owned(), count)])
}

/// Waits up to 5 seconds for `host`'s count of removals to be `count`.
async fn until_removed(client: &mut Client, host: &str, count: u32) -> AccessState {
    let deadline = Instant::now() + Duration::from_secs(5);
    loop {
        let state = access(client).await;
        if state.host_removals.get(host) == Some(&count) || Instant::now() > deadline {
            return state;
        }
        sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn a_computer_removed_on_another_one_is_removed_here_through_the_relay() {
    let issuer = clerk().await;
    let (relay, frames, mut announcements) = fake_control_relay().await;
    let dir = temp_dir();
    let port = free_port();
    let (server, mut client, _, host_id) = host_at(config(dir.path(), &issuer, &relay, port)).await;
    let [approved, clicked, stranger] = [(); 3].map(|()| remote::DpopKey::generate());
    let [lost, kept, gone] = [(); 3].map(|()| remote::DpopKey::generate().thumbprint());
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_hosts: vec![
                approved.thumbprint(),
                clicked.thumbprint(),
                lost.clone(),
                kept.clone(),
                gone.clone(),
            ],
            allowed_hosts: vec![clicked.thumbprint()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let tell = |statement: String| {
        let frame = json!({ "t": "removed", "statement": statement }).to_string();
        let frames = frames.clone();
        async move { frames.send(frame).await.unwrap() }
    };

    // Not from a computer this one trusts, not for this account, changed on the way, and a return,
    // which only the user's own apps bring.
    let keep = removals(&kept, 1);
    tell(remote::signed_host_removal(&stranger, USER, &keep)).await;
    tell(remote::signed_host_removal(&clicked, USER, &keep)).await;
    tell(remote::signed_host_removal(&approved, "user_2", &keep)).await;
    let real = remote::signed_host_removal(&approved, USER, &removals(&lost, 1));
    tell(real.replace(&lost, &kept)).await;
    let back = removals(&kept, 2);
    tell(remote::signed_host_removal(&approved, USER, &back)).await;
    // The real one, last.
    tell(real.clone()).await;
    let state = until_removed(&mut client, &lost, 1).await;
    assert_eq!(state.host_removals, removals(&lost, 1));
    assert!(state.approved_hosts.contains(&kept));
    assert!(!state.approved_hosts.contains(&lost));

    // Added back since, so the same statement again changes nothing.
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_hosts: vec![lost.clone()],
            host_removals: removals(&lost, 2),
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let version = access(&mut client).await.version;
    tell(real).await;
    sleep(Duration::from_millis(200)).await;
    let state = access(&mut client).await;
    assert_eq!(state.version, version);
    assert!(state.approved_hosts.contains(&lost));

    // A removal here goes out signed by this host, in a form an older plxd ignores. The ones it
    // took from the relay weren't passed on.
    client
        .call::<AccessForgetHost>(AccessForgetHostParams {
            host_id: gone.clone(),
        })
        .await
        .unwrap();
    let frame = timeout(Duration::from_secs(5), announcements.recv())
        .await
        .unwrap()
        .unwrap();
    let statement = frame["statement"].as_str().unwrap();
    assert_eq!(
        remote::open_host_removal(statement, USER),
        Ok((host_id, removals(&gone, 1)))
    );
    assert!(remote::open_removal(statement, USER).is_err());
    server.stop().await;
}

#[tokio::test]
async fn the_push_key_is_32_bytes_under_the_hosts_relay_id() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (_server, mut client, _, host_id) = host(dir.path(), &issuer).await;
    let first = client
        .call::<RelayPushKey>(RelayPushKeyParams {})
        .await
        .unwrap();
    assert_eq!(first.host_id, host_id);
    assert_eq!(remote::base64url_decode(&first.key).unwrap().len(), 32);
    let again = client
        .call::<RelayPushKey>(RelayPushKeyParams {})
        .await
        .unwrap();
    assert_eq!(again.key, first.key);
}

#[tokio::test]
async fn relay_id_reports_the_routes_the_descriptor_does() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let id = client
        .call::<RelayId>(RelayIdParams::default())
        .await
        .unwrap();
    assert_eq!(id.host_id, host_id);
    assert_eq!(id.routes, std::slice::from_ref(&route));
    let port = route.rsplit_once(':').unwrap().1.parse().unwrap();
    let (status, _, body) = https(port, "GET", "/.well-known/parallax", &[], "").await;
    assert_eq!(status, 200);
    let descriptor: serde_json::Value = serde_json::from_slice(&body).unwrap();
    assert_eq!(descriptor["routes"], json!(id.routes));
    server.stop().await;
}

/// A TLS server with a key of its own at `name`, as a stale or hostile address the user added
/// would be, which closes its first `closing` connections before TLS: its route, and how many
/// bytes any client sent it once TLS was up.
async fn wrong_key_server(name: &str, closing: usize) -> (String, Arc<AtomicUsize>) {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
    let route = format!("{name}:{}", listener.local_addr().unwrap().port());
    let made = rcgen::generate_simple_self_signed(["parallax".to_owned()]).unwrap();
    let key = PrivatePkcs8KeyDer::from(made.signing_key.serialize_der());
    let provider = Arc::new(rustls::crypto::ring::default_provider());
    let config = rustls::ServerConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .unwrap()
        .with_no_client_auth()
        .with_single_cert(vec![made.cert.der().clone()], key.into())
        .unwrap();
    let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
    let received = Arc::new(AtomicUsize::new(0));
    let counted = Arc::clone(&received);
    tokio::spawn(async move {
        let mut closing = closing;
        while let Ok((stream, _)) = listener.accept().await {
            if closing > 0 {
                closing -= 1;
                continue;
            }
            let acceptor = acceptor.clone();
            let counted = Arc::clone(&counted);
            tokio::spawn(async move {
                let Ok(mut tls) = acceptor.accept(stream).await else {
                    return;
                };
                let mut read = [0; 1024];
                while let Ok(n @ 1..) = tls.read(&mut read).await {
                    counted.fetch_add(n, Ordering::SeqCst);
                }
            });
        }
    });
    (route, received)
}

#[tokio::test]
async fn a_user_added_route_with_the_wrong_key_gets_nothing_and_blocks_nothing() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    // A DNS name, as a user would add one, tried first.
    let (wrong, received) = wrong_key_server("localhost", 0).await;
    let pin = remote::Pin::HostId(host_id.clone());
    let routes = [wrong.clone(), route.clone()];
    let phone = temp_dir();

    // Alone, it's the wrong host for every step that could send a credential.
    let alone = std::slice::from_ref(&wrong);
    assert!(matches!(
        remote::probe(alone, false, &pin).await,
        Err(remote::Error::WrongHost)
    ));
    let signing_in = sign_in(&issuer, alone, &host_id, USER, "phone", phone.path()).await;
    assert!(matches!(signing_in, Err(remote::Error::WrongHost)));
    assert!(matches!(
        remote::pair_account(alone, &host_id, "000000", "phone", phone.path()).await,
        Err(remote::Error::WrongHost)
    ));

    // With the real route after it, each goes on to that: a setup code, a sign-in, a probe, a dial.
    let setup = client
        .call::<AccessSetupCode>(AccessSetupCodeParams::default())
        .await
        .unwrap();
    remote::pair_account(&routes, &host_id, &setup.code, "phone", phone.path())
        .await
        .unwrap();
    let (over, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    assert_eq!(over, route);
    assert!(matches!(signed_in, SignIn::Approved { .. }));
    for in_order in [false, true] {
        assert_eq!(remote::probe(&routes, in_order, &pin).await.unwrap(), route);
        let dialed = remote::dial_account(&routes, in_order, &host_id, phone.path()).await;
        assert_eq!(dialed.unwrap().route, route);
    }

    assert_eq!(received.load(Ordering::SeqCst), 0, "nothing reached it");
    server.stop().await;
}

#[tokio::test]
async fn a_route_that_drops_a_connection_then_shows_the_wrong_key_blocks_nothing() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let phone = temp_dir();

    let (wrong, received) = wrong_key_server("localhost", 1).await;
    let routes = [wrong, route.clone()];
    let setup = client
        .call::<AccessSetupCode>(AccessSetupCodeParams::default())
        .await
        .unwrap();
    remote::pair_account(&routes, &host_id, &setup.code, "phone", phone.path())
        .await
        .unwrap();
    assert_eq!(
        received.load(Ordering::SeqCst),
        0,
        "pairing sent it nothing"
    );

    let (wrong, received) = wrong_key_server("localhost", 1).await;
    let routes = [wrong, route.clone()];
    let (over, _) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    assert_eq!(over, route);
    assert_eq!(
        received.load(Ordering::SeqCst),
        0,
        "signing in sent it nothing"
    );
    server.stop().await;
}

#[tokio::test]
async fn a_signed_in_device_is_approved_once_and_a_removed_one_never_again() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route.clone()];
    let phone = temp_dir();
    let tablet = temp_dir();
    assert_eq!(access(&mut client).await.account.as_deref(), Some(USER));

    // Another key answering for this id is refused before anything is sent.
    let other_id = "A".repeat(43);
    let pinned = sign_in(&issuer, &routes, &other_id, USER, "phone", phone.path()).await;
    assert!(matches!(pinned, Err(remote::Error::WrongHost)), "pinned");
    assert!(matches!(
        remote::dial_account(&routes, false, &other_id, phone.path()).await,
        Err(remote::Error::Refused | remote::Error::WrongHost)
    ));

    // Another account's token, a stale one, and any token while `relay` is off, get nothing.
    let stranger = sign_in(&issuer, &routes, &host_id, "user_2", "x", phone.path()).await;
    assert!(matches!(stranger, Err(remote::Error::Refused)));
    let stranger = post_account(&route, &token(&issuer, "user_2")).await;
    assert_eq!(stranger, (401, "a token for another account".to_owned()));
    let old = token_at(&issuer, USER, remote::now_seconds() - 400);
    let old = post_account(&route, &old).await;
    assert_eq!(old, (401, "a token issued too long ago".to_owned()));
    set_relay(&mut client, false).await;
    let unlinked = sign_in(&issuer, &routes, &host_id, USER, "x", phone.path()).await;
    assert!(matches!(unlinked, Err(remote::Error::Refused)));
    let unlinked = post_account(&route, &token(&issuer, USER)).await;
    let off = "Reach from anywhere is off on this computer".to_owned();
    assert_eq!(unlinked, (403, off));
    set_relay(&mut client, true).await;

    // A new key gets a request, not a session, and both ends show its code.
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, code, .. } = signed_in else {
        panic!("a new device waits: {signed_in:?}");
    };
    let pending = access(&mut client).await.pending.expect("a request");
    assert_eq!(
        (pending.name.as_str(), pending.code.as_deref()),
        ("phone", Some(code.as_str()))
    );
    assert!(matches!(
        remote::dial_account(&routes, false, &host_id, phone.path()).await,
        Err(remote::Error::Refused)
    ));
    // It holds the only place: another device can't push it out.
    let second = sign_in(&issuer, &routes, &host_id, USER, "tablet", tablet.path()).await;
    assert!(matches!(second, Err(remote::Error::Refused)));

    // Approved on one of the user's devices, the phone gets its session.
    let waiting = {
        let (route, request, dir) = (route.clone(), request.clone(), phone.path().to_owned());
        let host_id = host_id.clone();
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    let approved = client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    assert_eq!(approved.approved_clients, [thumbprint(phone.path())]);
    assert!(matches!(
        waiting.await.unwrap(),
        Ok(SignIn::Approved { .. })
    ));
    let mut app = crate::remote::open_account(&routes, &host_id, phone.path())
        .await
        .unwrap();
    assert!(app.initialize().await["result"].is_object());
    // An approved key signs in again with no step.
    let again = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path()).await;
    assert!(matches!(again, Ok((_, SignIn::Approved { .. }))));

    // Removed, its sessions end, and no merge approves it again.
    let phone_key = thumbprint(phone.path());
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: phone_key.clone(),
        })
        .await
        .unwrap();
    assert!(app.closes().await, "its socket closed");
    assert!(matches!(
        remote::dial_account(&routes, false, &host_id, phone.path()).await,
        Err(remote::Error::Refused)
    ));
    let state = client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![phone_key.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    assert!(state.approved_clients.is_empty(), "{state:?}");
    assert_eq!(state.removed_clients, [phone_key]);
    let refused = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path()).await;
    assert!(matches!(refused, Err(remote::Error::Removed)));

    // The used-up request freed its place.
    let tablet_in = sign_in(&issuer, &routes, &host_id, USER, "tablet", tablet.path()).await;
    assert!(matches!(tablet_in, Ok((_, SignIn::Pending { .. }))));
    server.stop().await;
}

/// A route to `to` through loopback that counts the connections made through it, and the
/// connections it carries, which a test can cut.
type Carried = Arc<std::sync::Mutex<Vec<tokio::task::AbortHandle>>>;
async fn counting_route(to: String) -> (String, Arc<AtomicUsize>, Carried) {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
    let route = listener.local_addr().unwrap().to_string();
    let count = Arc::new(AtomicUsize::new(0));
    let carried = Carried::default();
    let (counted, carrying) = (Arc::clone(&count), Arc::clone(&carried));
    tokio::spawn(async move {
        while let Ok((mut inbound, _)) = listener.accept().await {
            counted.fetch_add(1, Ordering::Relaxed);
            let mut outbound = tokio::net::TcpStream::connect(&to).await.unwrap();
            let copy = tokio::spawn(async move {
                let _ = tokio::io::copy_bidirectional(&mut inbound, &mut outbound).await;
            });
            carrying.lock().unwrap().push(copy.abort_handle());
        }
    });
    (route, count, carried)
}

/// Through the relay each connection is a stream, so a new device's sign-in, its request's value,
/// and its wait for approval take one (PLX-1462).
#[tokio::test]
async fn a_sign_in_takes_one_connection_from_its_request_to_its_approval() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    set_relay(&mut client, true).await;
    let (route, connections, _) = counting_route(route).await;
    let phone = temp_dir();

    let (route, signed_in) = sign_in(&issuer, &[route], &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("a new device waits: {signed_in:?}");
    };
    let waiting = {
        let (request, dir, host_id) = (request.clone(), phone.path().to_owned(), host_id.clone());
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    sleep(Duration::from_millis(200)).await;
    client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    let approved = waiting.await.unwrap();
    assert!(
        matches!(approved, Ok(SignIn::Approved { .. })),
        "{approved:?}"
    );
    assert_eq!(connections.load(Ordering::Relaxed), 1);
    server.stop().await;
}

/// A kept connection the host closed before the next step gets no answer, so the step goes again
/// on a new connection, as it would have before connections were kept.
#[tokio::test]
async fn a_step_on_a_kept_connection_the_host_closed_goes_again_on_a_new_one() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    set_relay(&mut client, true).await;
    let (route, connections, carried) = counting_route(route).await;
    let phone = temp_dir();

    let (route, signed_in) = sign_in(&issuer, &[route], &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("a new device waits: {signed_in:?}");
    };
    for copy in carried.lock().unwrap().drain(..) {
        copy.abort();
    }
    let waiting = {
        let (request, dir, host_id) = (request.clone(), phone.path().to_owned(), host_id.clone());
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    sleep(Duration::from_millis(200)).await;
    client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    let approved = waiting.await.unwrap();
    assert!(
        matches!(approved, Ok(SignIn::Approved { .. })),
        "{approved:?}"
    );
    assert_eq!(connections.load(Ordering::Relaxed), 2);
    server.stop().await;
}

/// Only a sign-in step's 202 keeps its connection: a refusal closes it, so a bad token can't hold
/// connections open.
#[tokio::test]
async fn a_refused_sign_in_closes_its_connection_and_a_waiting_one_stays() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, _) = host(dir.path(), &issuer).await;
    set_relay(&mut client, true).await;
    let port: u16 = route.rsplit(':').next().unwrap().parse().unwrap();
    let ask = async |token: &str| {
        let key = remote::DpopKey::generate();
        let path = "/api/auth/account";
        let proof = key.proof("POST", &format!("https://{route}{path}"), Some(token));
        let body = json!({ "token": token, "clientLabel": "x" }).to_string();
        let headers = [("DPoP", proof.as_str()), ("Connection", "keep-alive")];
        let (status, headers, _) = https(port, "POST", path, &headers, &body).await;
        (status, headers["connection"].clone())
    };
    let refused = ask(&token(&issuer, "user_2")).await;
    assert_eq!(refused, (401, "close".to_owned()));
    let waiting = ask(&token(&issuer, USER)).await;
    assert_eq!(waiting, (202, "keep-alive".to_owned()));
    server.stop().await;
}

/// A sign-in is part of the try that led to it, so its requests carry that try's id (PLX-1996).
#[tokio::test]
async fn a_sign_ins_requests_carry_its_trys_id() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    set_relay(&mut client, true).await;
    let phone = temp_dir();
    let logged = Logged::default();
    let logging = logged.start();
    let attempt = plxd::attempt::Attempt::new(Some("0123456789abcdef"), None, true);
    let routes = [route];
    let refused = sign_in(&issuer, &routes, &host_id, "user_2", "phone", phone.path());
    let refused = Box::pin(attempt.run(refused)).await;
    assert!(matches!(refused, Err(remote::Error::Refused)));
    drop(logging);
    let said = logged.take();
    let line = said.lines().find(|line| line.contains("/api/auth/account"));
    let line = line.unwrap_or_else(|| panic!("{said}"));
    assert!(line.contains("trace=0123456789abcdef"), "{line}");
    server.stop().await;
}

#[tokio::test]
async fn the_device_a_setup_command_names_needs_only_its_allow_and_a_caught_token_gets_nothing() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route];
    let (laptop, attacker) = (temp_dir(), temp_dir());
    client
        .call::<AccessSetupCode>(AccessSetupCodeParams {
            device: Some(thumbprint(laptop.path())),
        })
        .await
        .unwrap();

    // A valid token from any other key can't start a request, so it can't hold the slot either.
    let caught = compare(&issuer, &routes, &host_id, "laptop", attacker.path()).await;
    assert!(matches!(caught, Err(remote::Error::Refused)));
    assert!(access(&mut client).await.pending.is_none());

    // Both screens show one code, and the named key's Allow gets its session.
    let (at, request, code) = compare(&issuer, &routes, &host_id, "laptop", laptop.path())
        .await
        .unwrap();
    assert_eq!(access(&mut client).await.pending.unwrap().code, Some(code));
    let allowed = remote::allow(&at, &host_id, &request, laptop.path())
        .await
        .unwrap();
    assert!(matches!(allowed, SignIn::Approved { .. }), "{allowed:?}");
    let state = access(&mut client).await;
    assert_eq!(state.setup_approved.as_deref(), Some("laptop"));
    assert_eq!(state.approved_clients, [thumbprint(laptop.path())]);
    let mut app = crate::remote::open_account(&routes, &host_id, laptop.path())
        .await
        .unwrap();
    assert!(app.initialize().await["result"].is_object());
    server.stop().await;
}

#[tokio::test]
async fn with_a_bare_setup_command_allow_alone_gets_no_session_until_this_computer_confirms() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route];
    let (laptop, attacker) = (temp_dir(), temp_dir());
    client
        .call::<AccessSetupCode>(AccessSetupCodeParams::default())
        .await
        .unwrap();

    // An attacker that races the laptop can say Allow all it likes. The terminal shows its request.
    let (at, request, code) = compare(&issuer, &routes, &host_id, "laptop", attacker.path())
        .await
        .unwrap();
    let said = remote::allow(&at, &host_id, &request, attacker.path())
        .await
        .unwrap();
    assert_eq!(said, SignIn::Confirm);
    let state = access(&mut client).await;
    assert!(state.approved_clients.is_empty());
    assert_eq!(state.pending.unwrap().code, Some(code));
    let raced = compare(&issuer, &routes, &host_id, "laptop", laptop.path()).await;
    assert!(
        matches!(raced, Err(remote::Error::Refused)),
        "one at a time"
    );

    // The user sees a request they didn't make and denies it, which ends it for the attacker.
    client
        .call::<AccessDeny>(AccessRequestParams {
            request: request.clone(),
        })
        .await
        .unwrap();
    let denied = remote::await_approval(&at, &host_id, &request, attacker.path()).await;
    assert!(matches!(denied, Err(remote::Error::Refused)));

    // The laptop's own request: Allow there, then Enter here.
    let (at, request, _) = compare(&issuer, &routes, &host_id, "laptop", laptop.path())
        .await
        .unwrap();
    let said = remote::allow(&at, &host_id, &request, laptop.path())
        .await
        .unwrap();
    assert_eq!(said, SignIn::Confirm);
    client
        .call::<AccessApprove>(AccessApproveParams {
            request: request.clone(),
            read_only: None,
        })
        .await
        .unwrap();
    let approved = remote::await_approval(&at, &host_id, &request, laptop.path())
        .await
        .unwrap();
    assert!(matches!(approved, SignIn::Approved { .. }), "{approved:?}");

    // A key already approved shows no code to compare, so comparing keeps no session from it.
    remote::forget_host(laptop.path(), &host_id).unwrap();
    let again = compare(&issuer, &routes, &host_id, "laptop", laptop.path()).await;
    assert!(matches!(again, Err(remote::Error::Refused)));
    let saved = crate::remote::open_account(&routes, &host_id, laptop.path()).await;
    assert!(saved.is_err(), "no session was kept");

    // A client's Deny drops its own request, so the slot doesn't wait out its 10 minutes.
    let (at, request, _) = compare(&issuer, &routes, &host_id, "x", attacker.path())
        .await
        .unwrap();
    remote::withdraw(&at, &host_id, &request, attacker.path()).await;
    assert!(access(&mut client).await.pending.is_none());
    server.stop().await;
}

#[tokio::test]
#[expect(clippy::too_many_lines, reason = "one device told step by step")]
async fn read_only_stays_with_the_key_and_no_merge_lifts_it() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route.clone()];
    let phone = temp_dir();
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("a new device waits: {signed_in:?}");
    };
    let waiting = {
        let (route, request, dir) = (route.clone(), request.clone(), phone.path().to_owned());
        let host_id = host_id.clone();
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    assert!(matches!(
        waiting.await.unwrap(),
        Ok(SignIn::Approved { .. })
    ));
    let mut app = open_account(&routes, &host_id, phone.path()).await.unwrap();
    app.initialize().await;

    // Another host's mark reaches this one in a merge, and closes the connection it has.
    let key = thumbprint(phone.path());
    let merged = client
        .call::<AccessMerge>(AccessMergeParams {
            read_only_clients: vec![key.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    assert!(merged.read_only_clients.contains(&key));
    assert!(app.closes().await, "the mark closes its connection");

    // Signing in again makes a new session, which is read-only too.
    let again = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path()).await;
    assert!(matches!(again, Ok((_, SignIn::Approved { .. }))));
    let sessions = client
        .call::<RemoteSessions>(RemoteSessionsParams {})
        .await
        .unwrap()
        .sessions;
    assert_eq!(sessions.len(), 2);
    assert!(sessions.iter().all(|s| s.read_only));
    let mut app = open_account(&routes, &host_id, phone.path()).await.unwrap();
    app.initialize().await;
    let write = r#"{"autoResume":false}"#;
    assert_eq!(
        refusal(&mut app, 2, "host/settings/set", write).await,
        Some("readOnly".to_owned())
    );

    // It reads who may sign in, with no request's code to answer.
    let tablet = temp_dir();
    let (_, tablet_in) = sign_in(&issuer, &routes, &host_id, USER, "tablet", tablet.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = tablet_in else {
        panic!("a new device waits: {tablet_in:?}");
    };
    assert!(access(&mut client).await.pending.is_some());
    app.send(r#"{"jsonrpc":"2.0","id":3,"method":"access/get","params":{}}"#)
        .await;
    let state: serde_json::Value = serde_json::from_str(&app.next().await).unwrap();
    assert!(state["result"]["version"].is_number(), "{state}");
    assert!(state["result"].get("pending").is_none(), "{state}");

    // A merge from a host or client that doesn't know the mark, or wants it gone, lists the key
    // as approved at most. The mark stays, and so does its connection.
    let merged = client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![key.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    assert!(merged.read_only_clients.contains(&key));
    assert_eq!(refusal(&mut app, 4, "thread/list", "{}").await, None);
    assert_eq!(
        refusal(&mut app, 5, "host/settings/set", write).await,
        Some("readOnly".to_owned())
    );

    // Removed, the key gets nothing again, and stays marked. Another key, once approved, has full
    // access.
    let removed = client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: key.clone(),
        })
        .await
        .unwrap();
    assert!(removed.removed_clients.contains(&key));
    assert!(removed.read_only_clients.contains(&key));
    assert!(app.closes().await, "its socket closed");
    let refused = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path()).await;
    assert!(matches!(refused, Err(remote::Error::Removed)));
    let waiting = {
        let (route, request, dir) = (route.clone(), request.clone(), tablet.path().to_owned());
        let host_id = host_id.clone();
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    assert!(matches!(
        waiting.await.unwrap(),
        Ok(SignIn::Approved { .. })
    ));
    let mut app = open_account(&routes, &host_id, tablet.path())
        .await
        .unwrap();
    app.initialize().await;
    assert_eq!(refusal(&mut app, 2, "host/settings/set", write).await, None);
    server.stop().await;
}

#[tokio::test]
async fn a_setup_code_approves_the_device_that_types_it_within_five_runs_an_hour() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route];
    let laptop = temp_dir();
    let new_code = async |client: &mut Client| {
        let setup = client
            .call::<AccessSetupCode>(AccessSetupCodeParams::default())
            .await
            .unwrap();
        assert_eq!(setup.code.len(), remote::DIGITS, "{}", setup.code);
        setup.code
    };
    let wrong = |code: &str| if code == "000000" { "000001" } else { "000000" }.to_owned();

    // The right code approves the key that typed it, and the terminal learns its name.
    let code = new_code(&mut client).await;
    remote::pair_account(&routes, &host_id, &code, "laptop", laptop.path())
        .await
        .unwrap();
    let state = access(&mut client).await;
    assert_eq!(state.setup_approved.as_deref(), Some("laptop"));
    assert_eq!(state.approved_clients, [thumbprint(laptop.path())]);
    let mut app = crate::remote::open_account(&routes, &host_id, laptop.path())
        .await
        .unwrap();
    assert!(app.initialize().await["result"].is_object());

    // Each run is one guess, and five runs an hour is all, whatever the code.
    let code = new_code(&mut client).await;
    for _ in 0..3 {
        let guess =
            remote::pair_account(&routes, &host_id, &wrong(&code), "x", laptop.path()).await;
        assert!(matches!(guess, Err(remote::Error::Refused)));
    }
    let code = new_code(&mut client).await;
    let guess = remote::pair_account(&routes, &host_id, &wrong(&code), "x", laptop.path()).await;
    assert!(matches!(guess, Err(remote::Error::Refused)));
    let right = remote::pair_account(&routes, &host_id, &code, "x", laptop.path());
    assert!(
        matches!(right.await, Err(remote::Error::Refused)),
        "the sixth run this hour"
    );
    server.stop().await;
}

#[tokio::test]
async fn a_removal_beats_an_approval_not_yet_used_and_revoking_a_session_removes_its_key() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route.clone()];
    let phone = temp_dir();

    // Approved, then removed before the phone's next step: no session.
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("{signed_in:?}");
    };
    client
        .call::<AccessApprove>(AccessApproveParams {
            request: request.clone(),
            read_only: None,
        })
        .await
        .unwrap();
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: thumbprint(phone.path()),
        })
        .await
        .unwrap();
    let late = remote::await_approval(&route, &host_id, &request, phone.path()).await;
    assert!(matches!(late, Err(remote::Error::Refused)), "{late:?}");
    assert!(access(&mut client).await.pending.is_none());

    // Revoking an approved device's session removes its key, so it can't sign straight back in.
    let tablet = temp_dir();
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "tablet", tablet.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("{signed_in:?}");
    };
    let waiting = {
        let (route, request, dir) = (route.clone(), request.clone(), tablet.path().to_owned());
        let host_id = host_id.clone();
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    assert!(matches!(
        waiting.await.unwrap(),
        Ok(SignIn::Approved { .. })
    ));
    let sessions = client
        .call::<RemoteSessions>(RemoteSessionsParams {})
        .await
        .unwrap()
        .sessions;
    let session = sessions.iter().find(|s| s.name == "tablet").unwrap();
    client
        .call::<RemoteRevoke>(RemoteRevokeParams {
            id: session.id.clone(),
        })
        .await
        .unwrap();
    let state = access(&mut client).await;
    assert!(state.removed_clients.contains(&thumbprint(tablet.path())));
    assert!(state.approved_clients.is_empty(), "{state:?}");
    let again = sign_in(&issuer, &routes, &host_id, USER, "tablet", tablet.path()).await;
    assert!(matches!(again, Err(remote::Error::Removed)), "{again:?}");
    server.stop().await;
}

/// Signs in from `dir` until `client`, as another of the user's devices, allows it: a session.
async fn allow_new_device(
    issuer: &str,
    route: &str,
    host_id: &str,
    client: &mut Client,
    dir: &Path,
) {
    let routes = [route.to_owned()];
    let (_, signed_in) = sign_in(issuer, &routes, host_id, USER, "phone", dir)
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("a new device waits: {signed_in:?}");
    };
    let waiting = {
        let (route, request, dir) = (route.to_owned(), request.clone(), dir.to_owned());
        let host_id = host_id.to_owned();
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    assert!(matches!(
        waiting.await.unwrap(),
        Ok(SignIn::Approved { .. })
    ));
}

#[tokio::test]
async fn a_removed_device_starts_over_with_a_new_key_that_gets_nothing_until_allowed() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route.clone()];
    let phone = temp_dir();
    allow_new_device(&issuer, &route, &host_id, &mut client, phone.path()).await;
    let old = thumbprint(phone.path());
    // What someone who copied the old key would hold.
    let copy = temp_dir();
    std::fs::copy(
        phone.path().join("remote-device-key"),
        copy.path().join("remote-device-key"),
    )
    .unwrap();

    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: old.clone(),
        })
        .await
        .unwrap();
    let refused = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path()).await;
    assert!(matches!(refused, Err(remote::Error::Removed)));

    let new = remote::new_device_key(phone.path()).unwrap().thumbprint();
    assert_ne!(new, old);
    assert_eq!(thumbprint(phone.path()), new);

    // The new key has no session, and signing in only asks.
    let saved = remote::dial_account(&routes, false, &host_id, phone.path()).await;
    assert!(matches!(saved, Err(remote::Error::Refused)));
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, code, .. } = signed_in else {
        panic!("a new key waits: {signed_in:?}");
    };
    let unapproved = remote::dial_account(&routes, false, &host_id, phone.path()).await;
    assert!(matches!(unapproved, Err(remote::Error::Refused)));
    let state = access(&mut client).await;
    assert!(state.approved_clients.is_empty(), "{state:?}");
    let pending = state.pending.expect("a request");
    assert_eq!(pending.thumbprint, new);
    assert_eq!(pending.code.as_deref(), Some(code.as_str()));
    // It holds the one waiting place, and another key can't take it.
    let tablet = temp_dir();
    let second = sign_in(&issuer, &routes, &host_id, USER, "tablet", tablet.path()).await;
    assert!(matches!(second, Err(remote::Error::Refused)));

    // Another device's Allow lets it in, and the old key stays out, even from a merge.
    let waiting = {
        let (route, request, dir) = (route.clone(), request.clone(), phone.path().to_owned());
        let host_id = host_id.clone();
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    client
        .call::<AccessApprove>(AccessApproveParams {
            request,
            read_only: None,
        })
        .await
        .unwrap();
    assert!(matches!(
        waiting.await.unwrap(),
        Ok(SignIn::Approved { .. })
    ));
    let mut app = open_account(&routes, &host_id, phone.path()).await.unwrap();
    app.initialize().await;
    let write = r#"{"autoResume":false}"#;
    assert_eq!(refusal(&mut app, 2, "host/settings/set", write).await, None);
    let state = client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![old.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    assert_eq!(state.removed_clients, [old]);
    assert_eq!(state.approved_clients, [new]);
    let returned = sign_in(&issuer, &routes, &host_id, USER, "phone", copy.path()).await;
    assert!(matches!(returned, Err(remote::Error::Removed)));
    server.stop().await;
}

#[tokio::test]
async fn a_read_only_device_that_starts_over_asks_again_within_the_limits() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route.clone()];
    let phone = temp_dir();
    allow_new_device(&issuer, &route, &host_id, &mut client, phone.path()).await;
    let old = thumbprint(phone.path());
    client
        .call::<AccessMerge>(AccessMergeParams {
            read_only_clients: vec![old.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();

    // The mark is the old key's, so the new one has no access at all until it's allowed.
    let new = remote::new_device_key(phone.path()).unwrap().thumbprint();
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("a new key waits: {signed_in:?}");
    };
    let state = access(&mut client).await;
    assert_eq!(state.read_only_clients, [old.as_str()]);
    assert_eq!(state.approved_clients, [old.as_str()]);
    let unapproved = remote::dial_account(&routes, false, &host_id, phone.path()).await;
    assert!(matches!(unapproved, Err(remote::Error::Refused)));

    // Starting over again and again gets one request each, up to the host's 5 an hour.
    client
        .call::<AccessDeny>(AccessRequestParams { request })
        .await
        .unwrap();
    for _ in 0..2 {
        remote::new_device_key(phone.path()).unwrap();
        let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
            .await
            .unwrap();
        let SignIn::Pending { request, .. } = signed_in else {
            panic!("a new key waits: {signed_in:?}");
        };
        client
            .call::<AccessDeny>(AccessRequestParams { request })
            .await
            .unwrap();
    }
    let new_again = remote::new_device_key(phone.path()).unwrap().thumbprint();
    assert_ne!(new_again, new);
    allow_new_device(&issuer, &route, &host_id, &mut client, phone.path()).await;
    let mut app = open_account(&routes, &host_id, phone.path()).await.unwrap();
    app.initialize().await;
    let write = r#"{"autoResume":false}"#;
    assert_eq!(refusal(&mut app, 2, "host/settings/set", write).await, None);
    let sixth = post_account(&route, &token(&issuer, USER)).await;
    assert_eq!(
        sixth,
        (429, "too many new devices asked this hour".to_owned())
    );

    // The app's copy of the old key's removal ends its session. The mark stays with the old key.
    let state = client
        .call::<AccessMerge>(AccessMergeParams {
            removed_clients: vec![old.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    assert_eq!(state.removed_clients, [old.as_str()]);
    assert_eq!(state.read_only_clients, [old.as_str()]);
    let sessions = client
        .call::<RemoteSessions>(RemoteSessionsParams {})
        .await
        .unwrap()
        .sessions;
    assert_eq!(sessions.len(), 1, "only the new key's");
    server.stop().await;
}

#[tokio::test]
async fn an_allow_copied_from_another_computer_ends_the_request_waiting_here() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route.clone()];
    let phone = temp_dir();
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("a new device waits: {signed_in:?}");
    };
    let waiting = {
        let (route, dir) = (route.clone(), phone.path().to_owned());
        let host_id = host_id.clone();
        tokio::spawn(async move { remote::await_approval(&route, &host_id, &request, &dir).await })
    };
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![thumbprint(phone.path())],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    assert!(matches!(
        waiting.await.unwrap(),
        Ok(SignIn::Approved { .. })
    ));
    assert!(access(&mut client).await.pending.is_none());
    server.stop().await;
}

/// A relay on loopback that takes one plxd's control socket: frames sent on the first answer go to
/// plxd, and the removals plxd sends come out of the second.
pub(crate) async fn fake_control_relay() -> (
    String,
    mpsc::Sender<String>,
    mpsc::Receiver<serde_json::Value>,
) {
    let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (to_plxd, mut frames) = mpsc::channel::<String>(16);
    let (removal, from_plxd) = mpsc::channel(16);
    tokio::spawn(async move {
        let (tcp, _) = listener.accept().await.unwrap();
        let mut socket = tokio_tungstenite::accept_async(tcp).await.unwrap();
        socket
            .send(Message::text(r#"{"t":"ready"}"#))
            .await
            .unwrap();
        loop {
            tokio::select! {
                Some(frame) = frames.recv() => socket.send(Message::text(frame)).await.unwrap(),
                read = socket.next() => {
                    let Some(Ok(Message::Text(text))) = read else { return };
                    let frame: serde_json::Value = serde_json::from_str(&text).unwrap_or_default();
                    let statement = frame["statement"].as_str().unwrap_or_default();
                    let now = remote::now_seconds() * 1000;
                    let report = remote::open_report(statement, USER, now).is_ok();
                    if frame["t"] == "removed" && !report {
                        removal.send(frame).await.unwrap();
                    }
                }
            }
        }
    });
    (url, to_plxd, from_plxd)
}

/// The key the removal frame `frame` names, once `signer` is checked as what signed it for [`USER`].
fn announced(frame: &serde_json::Value, signer: &str) -> Vec<String> {
    let statement = frame["statement"].as_str().unwrap();
    let (signed_by, removed) = remote::open_removal(statement, USER).unwrap();
    assert_eq!(signed_by, signer);
    removed
}

#[tokio::test]
#[expect(
    clippy::too_many_lines,
    reason = "what a relay could send, told case by case"
)]
async fn a_removal_from_the_relay_counts_only_when_an_approved_computer_signed_it() {
    let issuer = clerk().await;
    let (relay, frames, mut announcements) = fake_control_relay().await;
    let dir = temp_dir();
    let port = free_port();
    let (server, mut client, route, host_id) =
        host_at(config(dir.path(), &issuer, &relay, port)).await;
    let routes = [route.clone()];
    let approved = remote::DpopKey::generate();
    let stranger = remote::DpopKey::generate();
    // Added with Allow alone: one kept only as restricted, and one a merge left in both lists.
    let restricted = remote::DpopKey::generate();
    let in_both = remote::DpopKey::generate();
    let (phone, tablet) = (temp_dir(), temp_dir());
    let phone_key = thumbprint(phone.path());
    let tablet_key = thumbprint(tablet.path());
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![phone_key.clone(), tablet_key.clone()],
            removed_clients: Vec::new(),
            approved_hosts: vec![approved.thumbprint(), in_both.thumbprint()],
            allowed_hosts: vec![restricted.thumbprint(), in_both.thumbprint()],
            read_only_clients: vec![tablet_key.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let lists = access(&mut client).await;
    assert!(lists.approved_hosts.contains(&in_both.thumbprint()));
    assert!(lists.allowed_hosts.contains(&in_both.thumbprint()));
    for (dir, name) in [(&phone, "phone"), (&tablet, "tablet")] {
        let signed_in = sign_in(&issuer, &routes, &host_id, USER, name, dir.path()).await;
        assert!(matches!(signed_in, Ok((_, SignIn::Approved { .. }))));
    }
    let mut phone_app = open_account(&routes, &host_id, phone.path()).await.unwrap();
    assert!(phone_app.initialize().await["result"].is_object());
    let tell = |statement: String| {
        let frame = json!({ "t": "removed", "statement": statement }).to_string();
        let frames = frames.clone();
        async move { frames.send(frame).await.unwrap() }
    };
    let one = |key: &str| vec![key.to_owned()];

    // What a relay could make: signed by a host of its own, by a fake computer the user allowed, by
    // an approved computer for another account, an approved computer's with another key swapped
    // in, too long, and not one at all.
    tell(remote::signed_removal(&stranger, USER, &one(&phone_key))).await;
    tell(remote::signed_removal(&restricted, USER, &one(&phone_key))).await;
    tell(remote::signed_removal(&in_both, USER, &one(&phone_key))).await;
    tell(remote::signed_removal(
        &approved,
        "user_2",
        &one(&phone_key),
    ))
    .await;
    let real = remote::signed_removal(&approved, USER, &one(&tablet_key));
    tell(real.replace(&tablet_key, &phone_key)).await;
    tell(remote::signed_removal(
        &approved,
        USER,
        &vec![phone_key.clone(); 200],
    ))
    .await;
    tell("not a statement".to_owned()).await;

    // The real one, last, ends the tablet's sessions.
    tell(real.clone()).await;
    let mut state = access(&mut client).await;
    let deadline = Instant::now() + Duration::from_secs(5);
    while state.removed_clients.is_empty() && Instant::now() < deadline {
        sleep(Duration::from_millis(20)).await;
        state = access(&mut client).await;
    }
    sleep(Duration::from_millis(200)).await;
    let state_after = access(&mut client).await;
    assert_eq!(state_after.removed_clients, one(&tablet_key));
    assert_eq!(state_after.approved_clients, one(&phone_key));
    assert_eq!(
        state_after.read_only_clients,
        one(&tablet_key),
        "still marked"
    );
    let tablet_again = open_account(&routes, &host_id, tablet.path()).await;
    assert!(matches!(tablet_again, Err(remote::Error::Refused)));
    phone_app
        .send(r#"{"jsonrpc":"2.0","id":2,"method":"host/health","params":{}}"#)
        .await;
    assert!(
        phone_app.next().await.contains(r#""result""#),
        "still connected"
    );

    // Replaying it changes nothing, and what comes from the relay isn't passed on.
    let version = access(&mut client).await.version;
    tell(real).await;
    sleep(Duration::from_millis(200)).await;
    assert_eq!(access(&mut client).await.version, version);

    // A removal made here goes to the relay signed by this host, once. The phone's live session
    // ends here, and a real statement can't bring it back.
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: phone_key.clone(),
        })
        .await
        .unwrap();
    assert!(phone_app.closes().await);
    let frame = timeout(Duration::from_secs(5), announcements.recv())
        .await
        .unwrap();
    assert_eq!(announced(&frame.unwrap(), &host_id), one(&phone_key));
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: phone_key,
        })
        .await
        .unwrap();
    let other = remote::DpopKey::generate().thumbprint();
    client
        .call::<AccessRemove>(AccessRemoveParams {
            thumbprint: other.clone(),
        })
        .await
        .unwrap();
    let frame = timeout(Duration::from_secs(5), announcements.recv())
        .await
        .unwrap();
    assert_eq!(announced(&frame.unwrap(), &host_id), one(&other));
    server.stop().await;
}

#[tokio::test]
async fn unlinking_drops_a_waiting_request_and_a_browser_cant_pair_with_a_setup_code() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let (server, mut client, route, host_id) = host(dir.path(), &issuer).await;
    let routes = [route.clone()];
    let phone = temp_dir();
    let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    let SignIn::Pending { request, .. } = signed_in else {
        panic!("{signed_in:?}");
    };
    set_relay(&mut client, false).await;
    let approval = remote::await_approval(&route, &host_id, &request, phone.path()).await;
    assert!(
        matches!(approval, Err(remote::Error::Refused)),
        "{approval:?}"
    );
    assert!(access(&mut client).await.pending.is_none(), "dropped");

    // A setup code is for SPAKE2 only, so a browser typing it gets nothing.
    client
        .call::<HostSettingsSet>(HostSettingsSetParams {
            remote_web: Some(true),
            ..HostSettingsSetParams::default()
        })
        .await
        .unwrap();
    let code = client
        .call::<AccessSetupCode>(AccessSetupCodeParams::default())
        .await
        .unwrap()
        .code;
    let port: u16 = route.rsplit(':').next().unwrap().parse().unwrap();
    let key = remote::DpopKey::generate();
    let path = "/api/pair/browser";
    let proof = key.proof("POST", &format!("https://{route}{path}"), None);
    let body = json!({ "code": code, "clientLabel": "browser" }).to_string();
    let (status, _, answer) = https(port, "POST", path, &[("DPoP", &proof)], &body).await;
    let answer: serde_json::Value = serde_json::from_slice(&answer).unwrap();
    assert_eq!(
        (status, answer["error_description"].as_str()),
        (401, Some("no pairing code is waiting"))
    );
    server.stop().await;
}

#[tokio::test]
async fn a_clock_the_relay_says_is_off_refuses_sign_ins_and_registering_records_the_account() {
    let issuer = clerk().await;
    // A relay whose clock is 10 minutes ahead of this computer's.
    let ahead = (remote::now_seconds() + 600) * 1000;
    let relay = fake_relay(format!(
        "HTTP/1.1 401 Unauthorized\r\nx-parallax-relay-time: {ahead}\r\nContent-Length: 0\r\n\r\n"
    ))
    .await;
    let dir = temp_dir();
    let (server, _client, route, _) =
        host_at(config(dir.path(), &issuer, &relay, free_port())).await;
    let deadline = tokio::time::Instant::now() + crate::support::PATIENCE;
    loop {
        let (status, why) = post_account(&route, &token(&issuer, USER)).await;
        if why.contains("clock") {
            assert_eq!(status, 401);
            break;
        }
        assert!(tokio::time::Instant::now() < deadline, "{status} {why}");
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    server.stop().await;

    // This host's own registration records the token's user as its account.
    let relay = fake_relay(
        "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: 2\r\n\r\n{}"
            .to_owned(),
    )
    .await;
    let dir = temp_dir();
    let server = InProcess::start(config(dir.path(), &issuer, &relay, free_port()));
    let mut client = Client::ready(&server.socket).await;
    assert_eq!(access(&mut client).await.account, None);
    client
        .call::<RelayRegister>(RelayRegisterParams {
            token: token(&issuer, "user_registered"),
            signed: None,
        })
        .await
        .unwrap();
    assert_eq!(
        access(&mut client).await.account.as_deref(),
        Some("user_registered")
    );
    server.stop().await;

    // Trusting another Clerk instance, as after the move to production (PLX-1049), this host has
    // no account: it can't check that one's tokens, so it's set up again.
    let other = "https://clerk.other.test";
    let server = InProcess::start(config(dir.path(), other, &relay, free_port()));
    let mut client = Client::ready(&server.socket).await;
    assert_eq!(access(&mut client).await.account, None);
    server.stop().await;
}

#[tokio::test]
async fn request_and_setup_limits_and_a_waiting_request_survive_a_restart() {
    let issuer = clerk().await;
    let dir = temp_dir();
    let port = free_port();
    let start = || host_at(config(dir.path(), &issuer, "http://127.0.0.1:9", port));
    let (server, mut client, route, host_id) = start().await;
    let routes = [route.clone()];
    // Four requests started and denied, and a fifth waiting.
    for i in 0..4 {
        let device = temp_dir();
        let (_, signed_in) = sign_in(&issuer, &routes, &host_id, USER, "x", device.path())
            .await
            .unwrap();
        let SignIn::Pending { request, .. } = signed_in else {
            panic!("{i}: {signed_in:?}");
        };
        client
            .call::<AccessDeny>(AccessRequestParams { request })
            .await
            .unwrap();
    }
    let phone = temp_dir();
    let (_, waiting) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    // And five setup runs.
    let code = client
        .call::<AccessSetupCode>(AccessSetupCodeParams::default())
        .await
        .unwrap()
        .code;
    let wrong = if code == "000000" { "000001" } else { "000000" };
    for _ in 0..5 {
        let laptop = temp_dir();
        let guess = remote::pair_account(&routes, &host_id, wrong, "x", laptop.path()).await;
        assert!(matches!(guess, Err(remote::Error::Refused)));
    }
    let before = access(&mut client).await.pending.unwrap();
    server.stop().await;

    let (server, mut client, _, _) = start().await;
    let after = access(&mut client).await.pending.expect("still waiting");
    assert_eq!((after.id, after.code), (before.id, before.code));
    // The same phone finds its request, with the same code.
    let (_, again) = sign_in(&issuer, &routes, &host_id, USER, "phone", phone.path())
        .await
        .unwrap();
    assert_eq!(again, waiting);
    let SignIn::Pending { request, .. } = waiting else {
        panic!("{waiting:?}");
    };
    client
        .call::<AccessDeny>(AccessRequestParams { request })
        .await
        .unwrap();
    let sixth = post_account(&route, &token(&issuer, USER)).await;
    assert_eq!(
        sixth,
        (429, "too many new devices asked this hour".to_owned())
    );
    let code = client
        .call::<AccessSetupCode>(AccessSetupCodeParams::default())
        .await
        .unwrap()
        .code;
    let laptop = temp_dir();
    let right = remote::pair_account(&routes, &host_id, &code, "x", laptop.path()).await;
    assert!(
        matches!(right, Err(remote::Error::Refused)),
        "the sixth run"
    );
    server.stop().await;
}

/// Whether a device whose data folder is `dir`, approved here, signs in with a fresh token of
/// `user` from `issuer`.
async fn approved(issuer: &str, routes: &[String], host_id: &str, user: &str, dir: &Path) -> bool {
    let signed_in = sign_in(issuer, routes, host_id, user, "phone", dir).await;
    matches!(signed_in, Ok((_, SignIn::Approved { .. })))
}

/// A relay on loopback that answers every request with `status` and the JSON `body`.
async fn relay_answering(status: &str, body: &str) -> String {
    let length = body.len();
    let head = format!("HTTP/1.1 {status}\r\nContent-Type: application/json\r\n");
    fake_relay(format!("{head}Content-Length: {length}\r\n\r\n{body}")).await
}

/// The move to production (PLX-1465): a computer on the development account trusts the production
/// account once plxd checks a production token itself, keeps trusting the development one and its
/// approvals, and is production's once the relay moves it.
#[tokio::test]
async fn a_move_trusts_the_production_account_beside_the_development_one() {
    const MOVED: &str = "user_prod";
    let (production, development) = (clerk().await, clerk().await);
    let dir = temp_dir();
    let port = free_port();
    let start = |relay: &str| {
        let mut config = config(dir.path(), &production, relay, port);
        config.clerk_legacy = Some(plxd::clerk::Config {
            issuer: development.clone(),
            client_ids: Vec::new(),
            hosted_client_ids: Vec::new(),
            device_client_ids: vec!["devices".to_owned()],
            authorized_parties: Vec::new(),
        });
        config
    };
    // A relay from before PLX-1465, which has no move.
    let old_relay = relay_answering("404 Not Found", r#"{"error":"not_found"}"#).await;
    // The development app set it up, and approved the phone.
    let (server, mut client, route, host_id) = host_as(start(&old_relay), None).await;
    let phone = temp_dir();
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![thumbprint(phone.path())],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let routes = [route];
    let signs_in = |issuer: &str, user: &str| {
        let (issuer, user, routes, id) = (
            issuer.to_owned(),
            user.to_owned(),
            routes.clone(),
            host_id.clone(),
        );
        let phone = phone.path().to_owned();
        async move { approved(&issuer, &routes, &id, &user, &phone).await }
    };
    assert!(signs_in(&development, USER).await);
    assert!(!signs_in(&production, MOVED).await);

    let moving = |token: String| RelayMoveParams {
        token,
        from: crate::account::token(&development, USER),
    };
    // Only a production token plxd checks itself counts.
    let refused = client
        .call::<RelayMove>(moving(token(&development, USER)))
        .await;
    assert!(
        refused
            .unwrap_err()
            .message
            .contains("isn't a production account's")
    );
    let refused = client
        .call::<RelayMove>(moving("not.a.token".to_owned()))
        .await;
    assert!(refused.unwrap_err().message.contains("didn't accept"));
    assert!(!signs_in(&production, MOVED).await);

    // A relay that can't move it yet leaves it on development, trusting production too.
    let waiting = client
        .call::<RelayMove>(moving(token(&production, MOVED)))
        .await;
    assert_eq!(kind(&waiting.unwrap_err()), ErrorKind::RelayUnreachable);
    assert_eq!(access(&mut client).await.account.as_deref(), Some(USER));
    assert!(signs_in(&production, MOVED).await);
    assert!(signs_in(&development, USER).await);
    server.stop().await;

    // Once the relay moves it, production is its account. Development's devices still sign in.
    let relay = relay_answering("200 OK", "{}").await;
    let server = InProcess::start(start(&relay));
    let mut client = Client::ready(&server.socket).await;
    listening(&mut client, port).await;
    client
        .call::<RelayMove>(moving(token(&production, MOVED)))
        .await
        .unwrap();
    let state = access(&mut client).await;
    assert_eq!(state.account.as_deref(), Some(MOVED));
    assert_eq!(state.approved_clients, [thumbprint(phone.path())]);
    assert!(signs_in(&production, MOVED).await);
    assert!(signs_in(&development, USER).await);
    assert!(!signs_in(&production, "user_other").await);
    // Asked again, it's done.
    client
        .call::<RelayMove>(moving(token(&production, MOVED)))
        .await
        .unwrap();
    server.stop().await;
}

/// While a computer moves to production (PLX-1465), a removal statement from an approved computer
/// counts when it's signed for either account this one trusts, and not for any other account.
#[tokio::test]
async fn a_removal_counts_when_signed_for_either_account_of_a_move() {
    const MOVED: &str = "user_prod";
    let (production, development) = (clerk().await, clerk().await);
    let dir = temp_dir();
    let port = free_port();
    let start = |relay: &str| {
        let mut config = config(dir.path(), &production, relay, port);
        config.clerk_legacy = Some(plxd::clerk::Config {
            issuer: development.clone(),
            client_ids: Vec::new(),
            hosted_client_ids: Vec::new(),
            device_client_ids: vec!["devices".to_owned()],
            authorized_parties: Vec::new(),
        });
        config
    };
    // On the development account, trusting production too after a move the relay couldn't make.
    let old_relay = relay_answering("404 Not Found", r#"{"error":"not_found"}"#).await;
    let (server, mut client, _, _) = host_as(start(&old_relay), None).await;
    let moving = RelayMoveParams {
        token: token(&production, MOVED),
        from: token(&development, USER),
    };
    assert!(client.call::<RelayMove>(moving).await.is_err());
    server.stop().await;

    let (relay, frames, _announcements) = fake_control_relay().await;
    let server = InProcess::start(start(&relay));
    let mut client = Client::ready(&server.socket).await;
    let approved = remote::DpopKey::generate();
    client
        .call::<AccessMerge>(AccessMergeParams {
            approved_hosts: vec![approved.thumbprint()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let [phone, tablet, laptop] = [(); 3].map(|()| remote::DpopKey::generate().thumbprint());
    for (account, key) in [(USER, &phone), (MOVED, &tablet), ("user_other", &laptop)] {
        let statement = remote::signed_removal(&approved, account, std::slice::from_ref(key));
        let frame = json!({ "t": "removed", "statement": statement }).to_string();
        frames.send(frame).await.unwrap();
    }
    let mut expected = vec![phone, tablet];
    expected.sort();
    let deadline = Instant::now() + Duration::from_secs(5);
    let mut removed = access(&mut client).await.removed_clients;
    while removed.len() < 2 && Instant::now() < deadline {
        sleep(Duration::from_millis(20)).await;
        removed = access(&mut client).await.removed_clients;
    }
    sleep(Duration::from_millis(200)).await;
    let mut removed = access(&mut client).await.removed_clients;
    removed.sort();
    assert_eq!(removed, expected, "not the one for another account");
    server.stop().await;
}

/// Once a computer is production's (PLX-1465), an app still signed in to development can't take
/// it back: plxd refuses to record a development account, by `relay/sign` or its own
/// registration, and posts nothing to the relay. A production registration still works.
#[tokio::test]
async fn a_computer_on_production_refuses_to_go_back_to_development() {
    let (production, development) = (clerk().await, clerk().await);
    let relay = relay_answering("200 OK", "{}").await;
    let dir = temp_dir();
    let mut config = config(dir.path(), &production, &relay, free_port());
    config.clerk_legacy = Some(plxd::clerk::Config {
        issuer: development.clone(),
        client_ids: Vec::new(),
        hosted_client_ids: Vec::new(),
        device_client_ids: vec!["devices".to_owned()],
        authorized_parties: Vec::new(),
    });
    // The production app set it up.
    let (server, mut client, _, _) = host_at(config).await;
    assert_eq!(access(&mut client).await.account.as_deref(), Some(USER));

    let moved = |error: parallax_protocol::jsonrpc::ErrorObject| {
        assert!(
            error.message.contains("moved to your new Parallax account"),
            "{error:?}"
        );
    };
    for issuer in [None, Some(development.clone())] {
        let signed = client
            .call::<RelaySign>(RelaySignParams {
                token_hash: "hash".to_owned(),
                user_id: Some("user_dev".to_owned()),
                issuer,
            })
            .await;
        moved(signed.unwrap_err());
    }
    let registered = client
        .call::<RelayRegister>(RelayRegisterParams {
            token: token(&development, "user_dev"),
            signed: None,
        })
        .await;
    moved(registered.unwrap_err());
    assert_eq!(access(&mut client).await.account.as_deref(), Some(USER));

    client
        .call::<RelayRegister>(RelayRegisterParams {
            token: token(&production, USER),
            signed: None,
        })
        .await
        .unwrap();
    server.stop().await;
}
