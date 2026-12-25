//! One host-selected loopback preview. No HTTP listener, browser credentials or client-chosen
//! authority. Each GET uses the selected native session's encrypted Connect stream.

use std::net::Ipv4Addr;
use std::sync::{Arc, Mutex};
use std::time::Duration;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    PreviewFetchParams, PreviewFetchResult, PreviewShareParams, PreviewShareResult, SharedPreview,
};
use tokio::io::{AsyncReadExt as _, AsyncWriteExt as _};
use tokio::net::TcpStream;
use tokio::sync::Semaphore;
use tokio::time::{self, Instant};
use tokio_util::sync::CancellationToken;

use super::lock;
use crate::methods::Context;

const LIFETIME: Duration = Duration::from_mins(15);
const MAX_BODY: usize = 4 * 1024 * 1024;
const MAX_HEADER: usize = 16 * 1024;
const UNAVAILABLE: &str = "preview unavailable";

#[derive(Debug, Default)]
pub(crate) struct Tunnel(Mutex<Option<Arc<Grant>>>);

#[derive(Debug)]
struct Grant {
    session_id: String,
    id: String,
    port: u16,
    expires: Instant,
    stopped: CancellationToken,
    reads: Semaphore,
}

impl Tunnel {
    pub(crate) fn stop(&self) {
        if let Some(old) = lock(&self.0).take() {
            old.stopped.cancel();
        }
    }

    pub(super) fn revoke(&self, session: &str) {
        if let Some(old) = lock(&self.0).take_if(|g| g.session_id == session) {
            old.stopped.cancel();
        }
    }

    fn start(&self, port: u16, session_id: String) {
        let grant = Arc::new(Grant {
            session_id,
            id: uuid::Uuid::new_v4().to_string(),
            port,
            expires: Instant::now() + LIFETIME,
            stopped: CancellationToken::new(),
            reads: Semaphore::new(8),
        });
        if let Some(old) = lock(&self.0).replace(grant) {
            old.stopped.cancel();
        }
    }

    fn active(&self) -> Option<Arc<Grant>> {
        lock(&self.0).clone().filter(|g| g.expires > Instant::now())
    }

    pub(crate) async fn share(
        &self,
        context: &Context,
        params: PreviewShareParams,
    ) -> Result<PreviewShareResult, ErrorObject> {
        if (context.over_remote || context.over_connect)
            && !(params == PreviewShareParams::Status && context.verified_session.is_some())
        {
            return Err(ErrorObject::invalid_params(UNAVAILABLE));
        }
        match params {
            PreviewShareParams::Start { port, session_id } => {
                if port < 1024 || port == context.daemon.remote.port {
                    return Err(ErrorObject::invalid_params("invalid preview port"));
                }
                // Serialize grant creation with writes turning Connect off.
                let daemon = Arc::clone(&context.daemon);
                context
                    .daemon
                    .store
                    .run(&context.cancel, move |db| {
                        let remote = db.remote().map_err(|e| super::store_error(&e))?;
                        let relay = db.relay().map_err(|e| super::store_error(&e))?;
                        if !remote || !relay {
                            return Err(ErrorObject::invalid_params(UNAVAILABLE));
                        }
                        let lists = super::access::read_lists(db)?;
                        let eligible = super::read_sessions(db)?.iter().any(|s| {
                            s.id == session_id && s.level(&lists).verified_session.is_some()
                        });
                        if !eligible {
                            return Err(ErrorObject::invalid_params(UNAVAILABLE));
                        }
                        daemon.remote.preview.start(port, session_id);
                        Ok(())
                    })
                    .await?;
            }
            PreviewShareParams::Stop => self.stop(),
            PreviewShareParams::Status => {}
        }
        Ok(PreviewShareResult {
            preview: self
                .active()
                .filter(|grant| {
                    context
                        .verified_session
                        .as_deref()
                        .is_none_or(|id| id == grant.session_id)
                })
                .map(|grant| SharedPreview {
                    session_id: grant.session_id.clone(),
                    id: grant.id.clone(),
                    port: grant.port,
                    remaining_ms: grant
                        .expires
                        .saturating_duration_since(Instant::now())
                        .as_millis()
                        .try_into()
                        .unwrap_or_default(),
                }),
        })
    }

    pub(crate) async fn fetch(
        &self,
        context: &Context,
        params: PreviewFetchParams,
    ) -> Result<PreviewFetchResult, ErrorObject> {
        let Some(session) = context.verified_session.as_deref() else {
            return Err(ErrorObject::invalid_params(UNAVAILABLE));
        };
        let unavailable = || ErrorObject::invalid_params(UNAVAILABLE);
        tokio::select! {
            biased;
            () = context.cancel.cancelled() => Err(unavailable()),
            () = context.stopped_reading.cancelled() => Err(unavailable()),
            response = self.resource(session, &params) => response.ok_or_else(unavailable),
        }
    }

    async fn resource(
        &self,
        session: &str,
        params: &PreviewFetchParams,
    ) -> Option<PreviewFetchResult> {
        let grant = self
            .active()
            .filter(|g| g.id == params.id && g.session_id == session)?;
        let until = grant.expires.min(Instant::now() + Duration::from_secs(8));
        tokio::select! {
            biased;
            () = grant.stopped.cancelled() => None,
            () = time::sleep_until(until) => None,
            response = async {
                let _permit = grant.reads.acquire().await.ok()?;
                get(grant.port, &params.path).await
            } => response,
        }
    }
}

fn valid_path(path: &str) -> bool {
    path.len() <= 8192
        && path.starts_with('/')
        && !path.starts_with("//")
        && path
            .bytes()
            .all(|b| b.is_ascii_graphic() && !matches!(b, b'#' | b'\\'))
}

/// Keep the text encoding so a preview decodes the same way as its local page.
fn media_type(raw: &str) -> Option<String> {
    let mut parts = raw.split(';');
    let kind = parts.next()?.trim();
    let (top, subtype) = kind.split_once('/')?;
    let token = |s: &str| {
        !s.is_empty()
            && s.bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-+._".contains(&b))
    };
    if !token(top) || !token(subtype) {
        return None;
    }
    for part in parts {
        if let Some((key, value)) = part.split_once('=')
            && key.trim().eq_ignore_ascii_case("charset")
        {
            let value = value.trim();
            let charset = value
                .strip_prefix('"')
                .and_then(|s| s.strip_suffix('"'))
                .unwrap_or(value);
            return token(charset).then(|| format!("{kind}; charset={charset}"));
        }
    }
    Some(kind.to_owned())
}

async fn get(port: u16, path: &str) -> Option<PreviewFetchResult> {
    if !valid_path(path) {
        return None;
    }
    let mut stream = TcpStream::connect((Ipv4Addr::LOCALHOST, port)).await.ok()?;
    let request = format!(
        "GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(request.as_bytes()).await.ok()?;
    let mut bytes = Vec::with_capacity(4096);
    let mut buf = [0; 4096];
    let (size, media_type, chunked, length) = loop {
        let n = stream.read(&mut buf).await.ok()?;
        if n == 0 {
            return None;
        }
        bytes.extend_from_slice(&buf[..n]);
        let mut headers = [httparse::EMPTY_HEADER; 64];
        let mut response = httparse::Response::new(&mut headers);
        match response.parse(&bytes).ok()? {
            httparse::Status::Partial if bytes.len() < MAX_HEADER => {}
            httparse::Status::Complete(size)
                if response.code == Some(200) && size <= MAX_HEADER =>
            {
                let header = |name: &str| {
                    response
                        .headers
                        .iter()
                        .find(|h| h.name.eq_ignore_ascii_case(name))
                        .map(|h| h.value)
                };
                if header("content-encoding").is_some() {
                    return None;
                }
                let kind = media_type(std::str::from_utf8(header("content-type")?).ok()?)?;
                let chunked =
                    header("transfer-encoding").is_some_and(|v| v.eq_ignore_ascii_case(b"chunked"));
                let length = header("content-length")
                    .and_then(|n| std::str::from_utf8(n).ok()?.parse().ok());
                break (size, kind, chunked, length);
            }
            _ => return None,
        }
    };
    let mut body = bytes.split_off(size);
    let body = if chunked {
        super::read_chunked(&mut stream, body, MAX_BODY)
            .await
            .ok()??
    } else if let Some(n) = length {
        super::read_sized(&mut stream, body, n, MAX_BODY)
            .await
            .ok()??
    } else {
        stream
            .take((MAX_BODY + 1) as u64)
            .read_to_end(&mut body)
            .await
            .ok()?;
        if body.len() > MAX_BODY {
            return None;
        }
        body
    };
    Some(PreviewFetchResult {
        media_type,
        data: data_encoding::BASE64.encode(&body),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::net::TcpListener;

    #[tokio::test]
    async fn a_grant_is_managed_locally_and_only_visible_to_the_chosen_session() {
        let dir = tempfile::tempdir().unwrap();
        let daemon = crate::server::Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let mut context = Context {
            daemon,
            cancel: CancellationToken::new(),
            stopped_reading: CancellationToken::new(),
            command_id: None,
            replies: tokio::sync::mpsc::channel(1).0,
            over_connect: false,
            read_only: false,
            over_relay: false,
            over_remote: false,
            verified_session: None,
            guest: None,
        };
        let tunnel = &context.daemon.remote.preview;
        let start = PreviewShareParams::Start {
            port: 5173,
            session_id: "chosen".into(),
        };
        assert!(
            tunnel.share(&context, start.clone()).await.is_err(),
            "Connect is off"
        );
        context
            .daemon
            .store
            .run(&context.cancel, |db| {
                db.set_remote(true).unwrap();
                db.set_relay(true).unwrap();
                Ok(())
            })
            .await
            .unwrap();
        for port in [0, 80, 443, 1023, context.daemon.remote.port] {
            assert!(
                tunnel
                    .share(
                        &context,
                        PreviewShareParams::Start {
                            port,
                            session_id: "chosen".into()
                        }
                    )
                    .await
                    .is_err()
            );
        }
        assert!(
            tunnel.share(&context, start.clone()).await.is_err(),
            "unknown recipient"
        );
        tunnel.start(5173, "chosen".into());
        let status = PreviewShareParams::Status;
        let local = tunnel.share(&context, status.clone()).await.unwrap();
        let active = local.preview.unwrap();
        assert!(active.remaining_ms <= 900_000);
        let params = PreviewFetchParams {
            id: active.id,
            path: "/".to_owned(),
        };
        assert!(tunnel.fetch(&context, params.clone()).await.is_err());
        context.over_connect = true;
        assert!(tunnel.share(&context, status.clone()).await.is_err());
        context.over_connect = false;
        context.over_relay = true;
        context.over_remote = true;
        assert!(tunnel.share(&context, status.clone()).await.is_err());
        assert!(tunnel.fetch(&context, params).await.is_err());
        context.verified_session = Some("other".into());
        assert!(
            tunnel
                .share(&context, status.clone())
                .await
                .unwrap()
                .preview
                .is_none()
        );
        context.verified_session = Some("chosen".into());
        assert!(tunnel.share(&context, start).await.is_err());
        assert!(
            tunnel
                .share(&context, PreviewShareParams::Stop)
                .await
                .is_err()
        );
        let selected = tunnel.share(&context, status).await.unwrap();
        assert_eq!(selected.preview.unwrap().port, 5173);
        Arc::get_mut(lock(&tunnel.0).as_mut().unwrap())
            .unwrap()
            .expires = Instant::now();
        assert!(tunnel.active().is_none());
    }

    #[tokio::test]
    async fn dropping_the_request_before_the_store_replies_cannot_keep_a_grant_alive() {
        use super::super::{StoredSession, access, read_sessions, revoke, write_sessions};
        use parallax_protocol::AccessMergeParams;

        const KEY: &str = "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";
        let dir = tempfile::tempdir().unwrap();
        let daemon = crate::server::Daemon::for_tests(dir.path(), 10, Duration::from_secs(90));
        let cancel = CancellationToken::new();
        let tunnel = &daemon.remote.preview;
        for target in [Some("chosen"), Some("sibling"), None] {
            daemon
                .store
                .run(&cancel, |db| {
                    let session = StoredSession {
                        id: "chosen".into(),
                        thumbprint: KEY.into(),
                        name: "device".into(),
                        token_hash: String::new(),
                        created_at: String::new(),
                        browser: false,
                        hosted: false,
                        peer: false,
                    };
                    let mut lists = access::read_lists(db)?;
                    lists.approved_clients.insert(KEY.into());
                    db.set_account_access(&serde_json::to_string(&lists).unwrap())
                        .unwrap();
                    let sibling = StoredSession {
                        id: "sibling".into(),
                        ..session.clone()
                    };
                    write_sessions(db, &[session, sibling])
                })
                .await
                .unwrap();
            tunnel.start(5173, "chosen".into());
            let grant = tunnel.active().unwrap();

            // Hold the writer so the request can be dropped after enqueue, before commit.
            let (release, wait) = std::sync::mpsc::channel();
            let gate = daemon.store.run(&cancel, move |_| {
                wait.recv_timeout(Duration::from_secs(5)).unwrap();
                Ok(())
            });
            tokio::pin!(gate);
            assert!(futures_util::poll!(&mut gate).is_pending());
            if let Some(id) = target {
                let remove = revoke(&daemon, &cancel, id.into());
                tokio::pin!(remove);
                assert!(futures_util::poll!(&mut remove).is_pending());
            } else {
                let merge = access::merge(
                    &daemon,
                    &cancel,
                    AccessMergeParams {
                        read_only_clients: vec![KEY.into()],
                        ..AccessMergeParams::default()
                    },
                );
                tokio::pin!(merge);
                assert!(futures_util::poll!(&mut merge).is_pending());
            }
            release.send(()).unwrap();
            gate.await.unwrap();
            daemon
                .store
                .run(&cancel, move |db| {
                    if let Some(id) = target {
                        let sessions = read_sessions(db)?;
                        assert_eq!(sessions.len(), 1);
                        assert_ne!(sessions[0].id, id);
                    } else {
                        assert!(access::read_lists(db)?.read_only_clients.contains(KEY));
                    }
                    Ok(())
                })
                .await
                .unwrap();
            assert!(grant.stopped.is_cancelled());
            assert!(tunnel.active().is_none());
        }
    }

    #[test]
    fn only_the_validated_charset_is_passed_on() {
        assert_eq!(
            media_type(r#"text/plain; abc=x; Charset="UTF-8""#).as_deref(),
            Some("text/plain; charset=UTF-8")
        );
        assert_eq!(
            media_type("image/svg+xml").as_deref(),
            Some("image/svg+xml")
        );
        assert!(media_type("text/html; charset=utf-8, text/css").is_none());
        assert!(media_type("text/html; charset=x\r\nSet-Cookie: a=x").is_none());
    }

    #[test]
    fn only_origin_form_paths() {
        for path in [
            "",
            "https://example.org/",
            "//host/",
            "/a\\b",
            "/a#b",
            "/a b",
            "/\r\nHost: x",
        ] {
            assert!(!valid_path(path));
        }
        assert!(valid_path("/asset.js?v=1&x=%20"));
        assert!(
            serde_json::from_str::<PreviewFetchParams>(r#"{"id":"x","path":"/","port":9999}"#)
                .is_err()
        );
    }

    #[tokio::test]
    async fn local_get_blocks_redirects_and_cancels_in_flight_reads() {
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let tunnel = Arc::new(Tunnel::default());
        tunnel.start(port, "chosen".into());
        let params = PreviewFetchParams {
            id: tunnel.active().unwrap().id.clone(),
            path: "/index.html?x=1".into(),
        };
        let fetch = || {
            let t = tunnel.clone();
            let p = params.clone();
            tokio::spawn(async move { t.resource("chosen", &p).await })
        };
        assert!(tunnel.resource("other", &params).await.is_none());
        let read = fetch();
        let (mut stream, _) = listener.accept().await.unwrap();
        let expected = format!(
            "GET /index.html?x=1 HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
        );
        let mut bytes = vec![0; expected.len()];
        stream.read_exact(&mut bytes).await.unwrap();
        assert_eq!(bytes, expected.as_bytes());
        stream.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nSet-Cookie: a=b\r\nTransfer-Encoding: chunked\r\n\r\n2\r\nHi\r\n0\r\n\r\n").await.unwrap();
        assert_eq!(
            read.await.unwrap().unwrap(),
            PreviewFetchResult {
                media_type: "text/html; charset=utf-8".to_owned(),
                data: "SGk=".to_owned()
            }
        );
        for reply in [
            "HTTP/1.1 302 Found\r\nLocation: http://127.0.0.1:9000/\r\n\r\n",
            "HTTP/1.1 200 OK\r\nContent-Type: text/html\r\nContent-Length: 99999999\r\n\r\n",
        ] {
            let read = fetch();
            let (mut stream, _) = listener.accept().await.unwrap();
            stream.write_all(reply.as_bytes()).await.unwrap();
            assert!(read.await.unwrap().is_none());
        }
        let stalled = fetch();
        let (_stream, _) = listener.accept().await.unwrap();
        tunnel.stop();
        assert!(
            time::timeout(Duration::from_secs(1), stalled)
                .await
                .unwrap()
                .unwrap()
                .is_none()
        );
        tunnel.start(port, "chosen".into());
        assert!(tunnel.resource("chosen", &params).await.is_none());
    }
}
