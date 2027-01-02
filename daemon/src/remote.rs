//! Remote access on the LAN (PLX-641, decision 0065): what plxd's HTTPS listener and its clients
//! share, and the client side `plxd dial` runs.
//!
//! - Each plxd has one self-signed ECDSA P-256 certificate, its [`HostKey`]. A paired client
//!   pins its SHA-256 fingerprint and sends nothing to a host that presents another one.
//! - Pairing needs no fingerprint on screen. The host shows a short one-time code and, while it
//!   waits, advertises itself over mDNS by name only ([`discover`]). The client runs SPAKE2 with
//!   the code, over TLS to whatever certificate the host presents, with that certificate's
//!   fingerprint as the host's identity in the exchange. Each side then proves it holds the
//!   shared key ([`confirmation`]), so a client that knows the code learns the right
//!   fingerprint, and a machine in the middle gets one guess per try and no fingerprint. The
//!   host locks the code after a few wrong tries.
//! - Pairing ends with a session token bound to the client's [`DpopKey`], as T3 Code's `DPoP`
//!   sessions are, so a stolen token is useless without the key.
//! - A paired client opens `/ws`, which carries 0007's JSON-RPC, one message per frame, with the
//!   token and a `DPoP` proof on the upgrade itself (0091). A host from before 0091 refuses that,
//!   and the client then gets a 30 s ticket at `/api/auth/websocket-ticket` and opens `/ws` with it.
//!   When the TLS handshake picks [`EARLY_WS`], the lines already waiting on `plxd dial`'s input
//!   go as frames behind the upgrade request, a round trip sooner (PLX-1483).
//!
//! - An `account:` host (0091) is pinned by its relay id, the JWK thumbprint of its certificate's
//!   key ([`Pin::HostId`]). This computer signs in to it with a Clerk token ([`sign_in`]) and one
//!   [`device_key`] for every such host, which the host approves once ([`await_approval`]), or
//!   pairs with its setup code ([`pair_account`]).
//!
//! [`dial`] races a host's routes ([`race`], 0091): the direct ones (LAN, Tailscale, any the user
//! added) at once and the relay [`RELAY_HEAD_START`] later, or at once when none of them is on
//! this computer's networks ([`may_answer`]), or each in the user's order, and only
//! the first to present the pinned certificate gets the credential. [`bridge`] joins the WebSocket
//! to `plxd dial`'s stdio. Its credential stays in its data folder, readable only by this user.

use std::collections::{BTreeMap, HashMap, VecDeque};
use std::fmt::Write as _;
use std::fs::{self, OpenOptions};
use std::io::{self, Write as _};
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, LazyLock, Mutex, PoisonError};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use data_encoding::BASE64URL_NOPAD;
use futures_util::{Sink, SinkExt as _, Stream, StreamExt as _};
use parallax_pin::thumbprint;
use parallax_protocol::{AccountProof, SignedChallenge};
// The pin check, shared with the browser's TLS (0108).
pub use parallax_pin::{Pin, fingerprint, key_id};
use ring::rand::SystemRandom;
use ring::signature::{self, EcdsaKeyPair, KeyPair as _};
use rustls::client::danger::{HandshakeSignatureValid, ServerCertVerified, ServerCertVerifier};
use rustls::crypto::{CryptoProvider, WebPkiSupportedAlgorithms};
use rustls::pki_types::{CertificateDer, PrivateKeyDer, PrivatePkcs8KeyDer, ServerName, UnixTime};
use rustls::{CertificateError, DigitallySignedStruct, SignatureScheme};
use serde::{Deserialize, Serialize};
use serde_json::json;
use sha2::{Digest as _, Sha256};
use tokio::io::{
    AsyncBufReadExt as _, AsyncRead, AsyncReadExt as _, AsyncWrite, AsyncWriteExt as _,
};
use tokio::net::TcpStream;
use tokio_rustls::client::TlsStream;
use tokio_tungstenite::WebSocketStream;
use tokio_tungstenite::tungstenite::protocol::WebSocketConfig;
use tokio_tungstenite::tungstenite::{self, Message};

mod tickets;

pub use tickets::LIFETIME as TICKET_LIFETIME;

/// The TCP port plxd listens on while `remote` is on (decision 0065).
pub const PORT: u16 = 7341;

/// How long one route may take to answer, and the server one request.
pub const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

/// `plxd dial` exits with this when the host refused it: the code was wrong, used, locked, or
/// expired, or this computer's session was revoked. Retrying won't help.
pub const EXIT_REFUSED: i32 = 5;

/// `plxd dial --sign-in` exits with this when the host says this computer's key was removed (0091):
/// only [`new_device_key`] gets it back in, and then only once approved.
pub const EXIT_REMOVED: i32 = 6;

/// Why a host refuses a removed key's sign-in, which clients read to offer a new key (0091). Hosts
/// have said just this since 0091, so no version check is needed. It's the host's word, inside the
/// pinned connection, and all it can lead to is the user asking for approval again.
pub const DEVICE_REMOVED: &str = "this device was removed";

/// A pairing code's alphabet: no 0, 1, I, or O, as T3 Code's.
const CODE_ALPHABET: &[u8; 32] = b"23456789ABCDEFGHJKLMNPQRSTUVWXYZ";

/// How many characters a pairing code has: 30 bits, which the host's lockout after
/// [`MAX_WRONG_CODES`] tries keeps out of reach online, and SPAKE2 keeps out of reach offline.
pub const CODE_LENGTH: usize = 6;

/// How many wrong codes lock a pairing code for good.
pub const MAX_WRONG_CODES: u32 = 5;

/// A route through Parallax Relay starts with this, then the host's relay id (PLX-652).
pub const RELAY_ROUTE: &str = "relay:";

/// The mDNS service a host advertises while it waits for a pairing.
pub const SERVICE_TYPE: &str = "_parallax._tcp.local.";

/// The client's identity in SPAKE2. The host's is its certificate fingerprint.
const PAKE_CLIENT: &[u8] = b"parallax pairing client";

/// How far a `DPoP` proof's `iat` may be from now, as T3's.
pub const PROOF_WINDOW_SECONDS: i64 = 300;

/// The ALPN protocol of a listener that keeps what a client sends behind a `/ws` upgrade request
/// and gives it to the WebSocket once it accepted the upgrade (PLX-1483). In everything else it
/// is the listener's HTTP/1.1. The host lists it and a client offers it, so the handshake a client
/// makes anyway says what the plxd answering it does: a host from before this picks nothing, and
/// a client then sends nothing before the 101. Nothing is saved, so a host rolled back is never
/// sent what it would drop.
pub const EARLY_WS: &[u8] = b"plxd-early-ws";

/// What the listener lists and `plxd dial` offers, most wanted first. `http/1.1` keeps a
/// handshake working for a client that offers a list without [`EARLY_WS`], such as a browser.
fn alpn_protocols() -> Vec<Vec<u8>> {
    vec![EARLY_WS.to_vec(), b"http/1.1".to_vec()]
}

/// How many bytes of frames go behind an upgrade request. With the request's head, that stays
/// under the 16 KiB of one TLS record, so a host that refuses the upgrade has read all of it and
/// closes cleanly, and the client still reads the refusal.
const MAX_EARLY_FRAMES: usize = 8 * 1024;

/// How much early data the listener takes from a resumed client: an upgrade request with its
/// proof, and [`MAX_EARLY_FRAMES`] of frames behind it, with room (PLX-1585).
const MAX_EARLY_DATA: u32 = 16 * 1024;

/// The largest JSON-RPC message a WebSocket carries: 0007's frame limit.
#[must_use]
pub fn websocket_config() -> WebSocketConfig {
    let max = parallax_protocol::framing::MAX_FRAME_BYTES;
    WebSocketConfig::default()
        .max_message_size(Some(max))
        .max_frame_size(Some(max))
}

pub(crate) fn provider() -> Arc<CryptoProvider> {
    Arc::new(rustls::crypto::ring::default_provider())
}

/// `bytes` in base64url without padding, as JWTs and `DPoP` use.
#[must_use]
pub fn base64url(bytes: &[u8]) -> String {
    BASE64URL_NOPAD.encode(bytes)
}

/// The bytes of base64url `text`, without padding, if it is that.
#[must_use]
pub fn base64url_decode(text: &str) -> Option<Vec<u8>> {
    BASE64URL_NOPAD.decode(text.as_bytes()).ok()
}

/// `bytes` in lowercase hex.
#[must_use]
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().fold(String::new(), |mut text, b| {
        let _ = write!(text, "{b:02x}");
        text
    })
}

/// SHA-256 of `bytes`.
#[must_use]
pub fn sha256(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// `length` random bytes in base64url, for tokens and tickets.
///
/// # Panics
///
/// If the OS has no random numbers.
#[must_use]
pub fn random_token(length: usize) -> String {
    let mut bytes = vec![0; length];
    getrandom::fill(&mut bytes).expect("the OS's random numbers");
    base64url(&bytes)
}

/// A new pairing code: [`CODE_LENGTH`] characters of [`CODE_ALPHABET`].
///
/// # Panics
///
/// If the OS has no random numbers.
#[must_use]
pub fn new_code() -> String {
    let mut bytes = [0_u8; CODE_LENGTH];
    getrandom::fill(&mut bytes).expect("the OS's random numbers");
    // 256 is a multiple of 32, so every character is equally likely.
    bytes
        .iter()
        .map(|b| char::from(CODE_ALPHABET[usize::from(b % 32)]))
        .collect()
}

/// How many digits a new computer's setup code and a new device's approval code have (0091).
pub const DIGITS: usize = 6;

/// `DIGITS` decimal digits from the first 8 bytes of `bytes`. A u64 modulo a million is uniform
/// to within one part in 10^13.
fn digits(bytes: &[u8]) -> String {
    let mut first = [0; 8];
    first.copy_from_slice(&bytes[..8]);
    format!("{:06}", u64::from_be_bytes(first) % 1_000_000)
}

/// A new computer's setup code (0091): [`DIGITS`] random digits, which a signed-in client types to
/// run SPAKE2 pairing with it.
///
/// # Panics
///
/// If the OS has no random numbers.
#[must_use]
pub fn new_setup_code() -> String {
    let mut bytes = [0_u8; 8];
    getrandom::fill(&mut bytes).expect("the OS's random numbers");
    digits(&bytes)
}

/// How many random bytes each side of a new device's request contributes to its code.
pub const APPROVAL_VALUE_BYTES: usize = 32;

/// A new device's request starts with the host committing to its random value: this hash of it,
/// in base64url. The host reveals the value only after the client sent its own, so neither side
/// picks its value after seeing the other's (0091).
#[must_use]
pub fn approval_commitment(host_value: &[u8]) -> String {
    base64url(&sha256(
        &[b"parallax-approval-commit\0".as_slice(), host_value].concat(),
    ))
}

/// The 6 digits both ends of a new device's request show: a hash of both random values, the host's
/// relay id, and the client's `DPoP` key thumbprint. The values have a fixed length, so the parts
/// can't run into each other.
#[must_use]
pub fn approval_code(
    host_value: &[u8],
    client_value: &[u8],
    host_id: &str,
    thumbprint: &str,
) -> String {
    let hash = sha256(
        &[
            b"parallax-approval-code\0".as_slice(),
            host_value,
            client_value,
            host_id.as_bytes(),
            b"\0",
            thumbprint.as_bytes(),
        ]
        .concat(),
    );
    digits(&hash)
}

/// The `nonce` of a browser sign-in that names a device's key, a computer's, or both, each by its
/// thumbprint (0116). Clerk signs it into the ID token, which so names those keys and no others.
/// The desktop app, the mobile app, and the `plx` package make the same hash.
#[must_use]
pub fn proof_nonce(device: Option<&str>, computer: Option<&str>) -> String {
    let named = format!(
        "parallax-account-keys\ndevice:{}\ncomputer:{}",
        device.unwrap_or_default(),
        computer.unwrap_or_default()
    );
    base64url(&sha256(named.as_bytes()))
}

/// Whether `text` looks like a host's relay id: a JWK thumbprint, 43 characters of base64url.
#[must_use]
pub fn is_host_id(text: &str) -> bool {
    text.len() == 43
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
}

/// A code as typed, without spaces or dashes, in capitals: `7kq-4m2` is `7KQ4M2`.
#[must_use]
pub fn normalize_code(typed: &str) -> String {
    typed
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .map(|c| c.to_ascii_uppercase())
        .collect()
}

/// A code as people read it: `7KQ-4M2`.
#[must_use]
pub fn format_code(code: &str) -> String {
    let (first, second) = code.split_at(code.len() / 2);
    format!("{first}-{second}")
}

type Spake = spake2::Spake2<spake2::Ed25519Group>;

/// Starts the client's side of SPAKE2 with `code`, for the host whose certificate has
/// `fingerprint`: its state and first message.
#[must_use]
pub fn pake_client(code: &str, fingerprint: &str) -> (Spake, Vec<u8>) {
    Spake::start_a(
        &spake2::Password::new(normalize_code(code).as_bytes()),
        &spake2::Identity::new(PAKE_CLIENT),
        &spake2::Identity::new(fingerprint.as_bytes()),
    )
}

/// The host's side of SPAKE2 with `code` and its own `fingerprint`, given the client's
/// message: its answer and the shared key.
///
/// # Errors
///
/// When the client's message isn't SPAKE2.
pub fn pake_host(
    code: &str,
    fingerprint: &str,
    client: &[u8],
) -> Result<(Vec<u8>, Vec<u8>), Error> {
    let (state, answer) = Spake::start_b(
        &spake2::Password::new(code.as_bytes()),
        &spake2::Identity::new(PAKE_CLIENT),
        &spake2::Identity::new(fingerprint.as_bytes()),
    );
    let key = state
        .finish(client)
        .map_err(|e| Error::Protocol(format!("a bad SPAKE2 message: {e:?}")))?;
    Ok((answer, key))
}

fn confirmation_message(role: &[u8], fingerprint: &str, thumbprint: &str) -> Vec<u8> {
    [
        role,
        b"\0",
        fingerprint.as_bytes(),
        b"\0",
        thumbprint.as_bytes(),
    ]
    .concat()
}

/// Proof that `role` (`b"client"` or `b"host"`) holds the SPAKE2 `key`, over the certificate
/// `fingerprint` it saw and the client's `DPoP` key `thumbprint`: an HMAC-SHA256.
#[must_use]
pub fn confirmation(key: &[u8], role: &[u8], fingerprint: &str, thumbprint: &str) -> Vec<u8> {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, key);
    let message = confirmation_message(role, fingerprint, thumbprint);
    ring::hmac::sign(&key, &message).as_ref().to_vec()
}

/// Whether `mac` is [`confirmation`]'s, compared in constant time.
#[must_use]
pub fn confirms(key: &[u8], role: &[u8], fingerprint: &str, thumbprint: &str, mac: &[u8]) -> bool {
    let key = ring::hmac::Key::new(ring::hmac::HMAC_SHA256, key);
    let message = confirmation_message(role, fingerprint, thumbprint);
    ring::hmac::verify(&key, &message, mac).is_ok()
}

/// Writes `bytes` to `path` readable only by this user, unless the file exists: then the one
/// there wins, so two processes creating it at once keep the same. Answers with the file's
/// bytes.
fn create_once(path: &Path, bytes: &[u8]) -> io::Result<Vec<u8>> {
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    // Unique per call, since two threads of one plxd may create the key at once (PLX-652).
    let unique = format!("tmp-{}-{}", std::process::id(), random_token(6));
    let temporary = path.with_extension(unique);
    let mut options = OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    std::os::unix::fs::OpenOptionsExt::mode(&mut options, 0o600);
    let mut file = options.open(&temporary)?;
    let written = file.write_all(bytes).and_then(|()| file.sync_all());
    drop(file);
    // A link fails when the file exists, so the first one written is the one both keep.
    let linked = written.and_then(|()| fs::hard_link(&temporary, path));
    let _ = fs::remove_file(&temporary);
    match linked {
        Ok(()) => Ok(bytes.to_vec()),
        Err(error) if error.kind() == io::ErrorKind::AlreadyExists => fs::read(path),
        Err(error) => Err(error),
    }
}

/// A plxd's self-signed certificate and its key, made when `remote` is first turned on.
pub struct HostKey {
    /// The certificate, in DER.
    pub certificate: CertificateDer<'static>,
    key: PrivatePkcs8KeyDer<'static>,
    /// The certificate's fingerprint, which a paired client pins and which names the host.
    pub fingerprint: String,
}

impl std::fmt::Debug for HostKey {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("HostKey")
            .field("fingerprint", &self.fingerprint)
            .finish_non_exhaustive()
    }
}

impl HostKey {
    /// The key at `path`: a 4-byte big-endian certificate length, the certificate, then the
    /// PKCS #8 key. Made when there's none.
    ///
    /// # Errors
    ///
    /// If the file can't be read or written, or isn't a key.
    pub fn load_or_create(path: &Path) -> io::Result<Self> {
        let bytes = match fs::read(path) {
            Ok(bytes) => bytes,
            Err(error) if error.kind() == io::ErrorKind::NotFound => {
                let made = rcgen::generate_simple_self_signed(["parallax".to_owned()])
                    .map_err(io::Error::other)?;
                let certificate = made.cert.der();
                let mut bytes = u32::try_from(certificate.len())
                    .map_err(io::Error::other)?
                    .to_be_bytes()
                    .to_vec();
                bytes.extend_from_slice(certificate);
                bytes.extend_from_slice(&made.signing_key.serialize_der());
                create_once(path, &bytes)?
            }
            Err(error) => return Err(error),
        };
        let bad = || io::Error::new(io::ErrorKind::InvalidData, "the remote key file is damaged");
        let (length, rest) = bytes.split_first_chunk::<4>().ok_or_else(bad)?;
        let length = usize::try_from(u32::from_be_bytes(*length)).map_err(|_| bad())?;
        if rest.len() <= length {
            return Err(bad());
        }
        let (certificate, key) = rest.split_at(length);
        Ok(Self {
            fingerprint: fingerprint(certificate),
            certificate: CertificateDer::from(certificate.to_vec()),
            key: PrivatePkcs8KeyDer::from(key.to_vec()),
        })
    }

    /// The certificate's key as a signer, which is this host's identity on Parallax Relay
    /// (PLX-652). `None` if it isn't a P-256 key, which every plxd makes.
    #[must_use]
    pub fn signer(&self) -> Option<DpopKey> {
        DpopKey::from_pkcs8(self.key.secret_pkcs8_der())
    }

    /// This host's relay id: its key's JWK thumbprint, which an `account:` client pins (0091).
    /// Empty if it isn't a P-256 key.
    #[must_use]
    pub fn host_id(&self) -> String {
        self.signer()
            .map(|key| key.thumbprint())
            .unwrap_or_default()
    }

    /// The TLS server's configuration: this certificate, TLS 1.3 (the only version built), no
    /// client certificates, [`EARLY_WS`] for a client that offers it, and 0-RTT for a client that
    /// resumes with a ticket it issued ([`tickets`]).
    ///
    /// # Errors
    ///
    /// If rustls refuses the key.
    pub fn server_config(&self) -> io::Result<Arc<rustls::ServerConfig>> {
        let mut config = rustls::ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .and_then(|builder| {
                builder.with_no_client_auth().with_single_cert(
                    vec![self.certificate.clone()],
                    PrivateKeyDer::Pkcs8(self.key.clone_key()),
                )
            })
            .map_err(io::Error::other)?;
        // One single-use ticket per handshake, kept in memory, for a dial's 0-RTT (PLX-1585).
        // The listener writes it with the 101, not just before it (PLX-1512).
        config.session_storage = Arc::new(tickets::Issued::default());
        config.send_tls13_tickets = 1;
        config.max_early_data_size = MAX_EARLY_DATA;
        // The 101 to an upgrade that came with early data goes before the client's Finished.
        config.send_half_rtt_data = true;
        config.alpn_protocols = alpn_protocols();
        Ok(Arc::new(config))
    }
}

/// Accepts only the certificate its [`Pin`] names, and keeps the fingerprint of the one presented
/// in `seen`, for SPAKE2 to vouch for while pairing.
#[derive(Debug)]
struct Pinned {
    pin: Pin,
    seen: Arc<Mutex<Option<String>>>,
    algorithms: WebPkiSupportedAlgorithms,
}

impl ServerCertVerifier for Pinned {
    fn verify_server_cert(
        &self,
        end_entity: &CertificateDer<'_>,
        _: &[CertificateDer<'_>],
        _: &ServerName<'_>,
        _: &[u8],
        _: UnixTime,
    ) -> Result<ServerCertVerified, rustls::Error> {
        let presented = fingerprint(end_entity);
        if !self.pin.accepts(end_entity) {
            return Err(rustls::Error::InvalidCertificate(
                CertificateError::UnknownIssuer,
            ));
        }
        *self.seen.lock().unwrap_or_else(PoisonError::into_inner) = Some(presented);
        Ok(ServerCertVerified::assertion())
    }

    fn verify_tls12_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls12_signature(message, cert, dss, &self.algorithms)
    }

    fn verify_tls13_signature(
        &self,
        message: &[u8],
        cert: &CertificateDer<'_>,
        dss: &DigitallySignedStruct,
    ) -> Result<HandshakeSignatureValid, rustls::Error> {
        rustls::crypto::verify_tls13_signature(message, cert, dss, &self.algorithms)
    }

    fn supported_verify_schemes(&self) -> Vec<SignatureScheme> {
        self.algorithms.supported_schemes()
    }
}

/// A client's ES256 key for `DPoP` proofs (RFC 9449).
pub struct DpopKey {
    pair: EcdsaKeyPair,
    pkcs8: Vec<u8>,
}

impl DpopKey {
    /// A new random key.
    ///
    /// # Panics
    ///
    /// If the OS has no random numbers.
    #[must_use]
    pub fn generate() -> Self {
        let algorithm = &signature::ECDSA_P256_SHA256_FIXED_SIGNING;
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(algorithm, &SystemRandom::new())
            .expect("the OS's random numbers");
        Self::from_pkcs8(pkcs8.as_ref()).expect("a key ring made")
    }

    /// The key in PKCS #8 `pkcs8`.
    #[must_use]
    pub fn from_pkcs8(pkcs8: &[u8]) -> Option<Self> {
        let algorithm = &signature::ECDSA_P256_SHA256_FIXED_SIGNING;
        let pair = EcdsaKeyPair::from_pkcs8(algorithm, pkcs8, &SystemRandom::new()).ok()?;
        Some(Self {
            pair,
            pkcs8: pkcs8.to_vec(),
        })
    }

    /// The public key's `x` and `y`, in base64url.
    pub(crate) fn coordinates(&self) -> (String, String) {
        // An uncompressed point: 0x04, then 32 bytes of x and 32 of y.
        let point = self.pair.public_key().as_ref();
        (base64url(&point[1..33]), base64url(&point[33..]))
    }

    /// An ES256 signature of `message`: `r` then `s`, 32 bytes each.
    ///
    /// # Panics
    ///
    /// If signing fails, which ring does only without random numbers.
    #[must_use]
    pub fn sign(&self, message: &[u8]) -> Vec<u8> {
        self.pair
            .sign(&SystemRandom::new(), message)
            .expect("signing with the OS's random numbers")
            .as_ref()
            .to_vec()
    }

    /// The public key's JWK thumbprint (RFC 7638), which a session is bound to.
    #[must_use]
    pub fn thumbprint(&self) -> String {
        let (x, y) = self.coordinates();
        thumbprint(&x, &y)
    }

    /// A proof for a `method` request to `url`, carrying the hash of `access_token` when given.
    ///
    /// # Panics
    ///
    /// If signing fails, which ring does only without random numbers.
    #[must_use]
    pub fn proof(&self, method: &str, url: &str, access_token: Option<&str>) -> String {
        let (x, y) = self.coordinates();
        let header = json!({
            "typ": "dpop+jwt",
            "alg": "ES256",
            "jwk": { "kty": "EC", "crv": "P-256", "x": x, "y": y },
        });
        let mut claims = json!({
            "htm": method,
            "htu": url,
            "jti": random_token(16),
            "iat": now_seconds(),
        });
        if let Some(token) = access_token {
            claims["ath"] = base64url(&sha256(token.as_bytes())).into();
        }
        let input = format!(
            "{}.{}",
            base64url(header.to_string().as_bytes()),
            base64url(claims.to_string().as_bytes())
        );
        format!("{input}.{}", base64url(&self.sign(input.as_bytes())))
    }
}

/// Seconds since the Unix epoch.
#[must_use]
pub fn now_seconds() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| i64::try_from(d.as_secs()).unwrap_or(i64::MAX))
}

/// The largest removal statement plxd sends or reads, as the relay caps it (0091).
pub const MAX_REMOVAL_BYTES: usize = 8192;

/// A statement of removed keys, as one host signs it for the account's other hosts (0091). The
/// relay passes it on as an opaque string. Its signer is whoever holds the key in it, so a receiver
/// asks whether it approved that host.
#[derive(Serialize, Deserialize)]
struct RemovalStatement {
    x: String,
    y: String,
    removed: Vec<String>,
    signature: String,
}

/// What a host signs: the keys `removed` are removed on `account`. Tagged so no other signature of
/// the host key reads as one, and with no time, since a removed key stays removed and a replay
/// changes nothing.
fn removal_message(account: &str, removed: &[String]) -> String {
    format!("parallax-access-removed\n{account}\n{}", removed.join("\n"))
}

/// A statement that `key`'s holder removed the keys `removed` on `account`.
#[must_use]
pub fn signed_removal(key: &DpopKey, account: &str, removed: &[String]) -> String {
    let (x, y) = key.coordinates();
    let signature = key.sign(removal_message(account, removed).as_bytes());
    serde_json::to_string(&RemovalStatement {
        x,
        y,
        removed: removed.to_vec(),
        signature: base64url(&signature),
    })
    .unwrap_or_default()
}

/// The host id that signed `statement` for `account`, and the keys it says are removed.
///
/// # Errors
///
/// Why it doesn't check out, for the log.
pub fn open_removal(statement: &str, account: &str) -> Result<(String, Vec<String>), &'static str> {
    if statement.len() > MAX_REMOVAL_BYTES {
        return Err("too long");
    }
    let statement: RemovalStatement =
        serde_json::from_str(statement).map_err(|_| "not a removal statement")?;
    if !statement.removed.iter().all(|key| is_host_id(key)) {
        return Err("not key thumbprints");
    }
    let signer = signer_of(
        &statement.x,
        &statement.y,
        &statement.signature,
        &removal_message(account, &statement.removed),
    )?;
    Ok((signer, statement.removed))
}

/// What a computer tells the account's others about itself (0116): everything it removed or made
/// read-only, what shows it's on the account, and its question to them or its answer to theirs. All
/// of it is signed, as one string ([`signed_report`]).
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Report {
    /// When it was signed, in milliseconds since the epoch. The same in each of its parts.
    pub at: i64,
    /// Which part of it this is, from 1.
    pub part: u32,
    /// How many parts it has.
    pub of: u32,
    /// What shows the signer is on the account, if it has that. In the first part.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub proof: Option<AccountProof>,
    /// The signer wants to hear the others' reports. In the first part.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ask: Option<Ask>,
    /// The asks this answers, by id.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub answers: Vec<String>,
    /// Whether the signer requires approval for new devices, and so should whoever hears of these.
    pub approval: bool,
    /// The keys it removed.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub removed: Vec<String>,
    /// The keys that are read-only there, though it doesn't know whether they're browsers'.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub read_only: Vec<String>,
    /// The keys the user made read-only.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub made_read_only: Vec<String>,
    /// The browsers' keys that are (0108).
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub browsers: Vec<String>,
    /// The computers it removed, each with its count of removals and returns (0115).
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    pub hosts: BTreeMap<String, u32>,
}

/// A computer's question to the others: what did you remove?
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ask {
    /// A random id, new for each connection to the relay, so no older answer passes for one to it.
    pub id: String,
    /// The computers it asks, by relay id, or all of them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<Vec<String>>,
}

/// How far a report's time may be from this computer's: two clocks, each as far off as a sign-in
/// allows. One further off says nothing.
pub const REPORT_AGE: Duration = Duration::from_mins(10);

/// How many entries one part of a report has, and its first, which has the proof too. Both keep it
/// under [`MAX_REMOVAL_BYTES`].
const PART_ENTRIES: usize = 75;
const FIRST_ENTRIES: usize = 30;

/// How many parts plxd reads of a report, and how many asks one answers.
const MAX_PARTS: u32 = 64;
const MAX_IDS: usize = 64;

impl Report {
    /// This report as the parts that are signed and sent.
    #[must_use]
    pub fn into_parts(mut self) -> Vec<Self> {
        let removed = std::mem::take(&mut self.removed);
        let read_only = std::mem::take(&mut self.read_only);
        let made_read_only = std::mem::take(&mut self.made_read_only);
        let browsers = std::mem::take(&mut self.browsers);
        let hosts = std::mem::take(&mut self.hosts);
        let next = Self {
            proof: None,
            ask: None,
            ..self.clone()
        };
        let mut parts = vec![self];
        let mut room = FIRST_ENTRIES;
        let mut add = |put: &mut dyn FnMut(&mut Self)| {
            if room == 0 {
                parts.push(next.clone());
                room = PART_ENTRIES;
            }
            room -= 1;
            if let Some(part) = parts.last_mut() {
                put(part);
            }
        };
        for key in removed {
            add(&mut |part| part.removed.push(key.clone()));
        }
        for key in read_only {
            add(&mut |part| part.read_only.push(key.clone()));
        }
        for key in made_read_only {
            add(&mut |part| part.made_read_only.push(key.clone()));
        }
        for key in browsers {
            add(&mut |part| part.browsers.push(key.clone()));
        }
        for (id, removals) in hosts {
            add(&mut |part| {
                part.hosts.insert(id.clone(), removals);
            });
        }
        let of = u32::try_from(parts.len()).unwrap_or(u32::MAX);
        for (part, number) in parts.iter_mut().zip(1..) {
            (part.part, part.of) = (number, of);
        }
        parts
    }

    /// Whether everything in it is what it says, as far as this computer can tell.
    fn is_well_formed(&self) -> bool {
        let keys = [
            &self.removed,
            &self.read_only,
            &self.made_read_only,
            &self.browsers,
        ];
        let to = self.ask.iter().flat_map(|ask| ask.to.iter().flatten());
        let mut ids = self.ask.iter().map(|ask| &ask.id).chain(&self.answers);
        keys.into_iter()
            .flatten()
            .chain(to)
            .all(|id| is_host_id(id))
            && self
                .hosts
                .iter()
                .all(|(id, removals)| is_host_id(id) && is_removed(*removals))
            && self.answers.len() <= MAX_IDS
            && ids.all(|id| (16..=64).contains(&id.len()))
            && (1..=self.of).contains(&self.part)
            && self.of <= MAX_PARTS
    }
}

/// A [`Report`] with its signature. The signed text goes as it is, so one with parts a newer plxd
/// added still checks out. A plxd from before it finds no `removed` in it and ignores it.
#[derive(Serialize, Deserialize)]
struct ReportStatement {
    x: String,
    y: String,
    report: String,
    signature: String,
}

/// What a host signs to make `report` its own on `account`, under a tag of its own.
fn report_message(account: &str, report: &str) -> String {
    format!("parallax-access-report\n{account}\n{report}")
}

/// One part of a report of `key`'s holder to the other computers of `account`. A proof that would
/// make it too long for the relay is left out.
#[must_use]
pub fn signed_report(key: &DpopKey, account: &str, report: &Report) -> String {
    let (x, y) = key.coordinates();
    let sign = |report: &Report| {
        let report = serde_json::to_string(report).unwrap_or_default();
        let signature = base64url(&key.sign(report_message(account, &report).as_bytes()));
        let (x, y) = (x.clone(), y.clone());
        serde_json::to_string(&ReportStatement {
            x,
            y,
            report,
            signature,
        })
        .unwrap_or_default()
    };
    let signed = sign(report);
    if signed.len() <= MAX_REMOVAL_BYTES {
        return signed;
    }
    sign(&Report {
        proof: None,
        ..report.clone()
    })
}

/// The host id that signed `statement` for `account`, and its report, if it was signed within
/// [`REPORT_AGE`] of `now`, in milliseconds since the epoch.
///
/// # Errors
///
/// Why it doesn't check out, for the log.
pub fn open_report(
    statement: &str,
    account: &str,
    now: i64,
) -> Result<(String, Report), &'static str> {
    if statement.len() > MAX_REMOVAL_BYTES {
        return Err("too long");
    }
    let statement: ReportStatement = serde_json::from_str(statement).map_err(|_| "not a report")?;
    let signer = signer_of(
        &statement.x,
        &statement.y,
        &statement.signature,
        &report_message(account, &statement.report),
    )?;
    let report: Report = serde_json::from_str(&statement.report).map_err(|_| "not a report")?;
    if u128::from(report.at.abs_diff(now)) > REPORT_AGE.as_millis() {
        return Err("an old report, or one from a computer whose clock is off");
    }
    if !report.is_well_formed() {
        return Err("a report with something else in it");
    }
    Ok((signer, report))
}

/// What a host signs to show a client that it holds the key its relay id names, under a tag of its
/// own: the client's `challenge`.
fn relay_id_message(challenge: &str) -> String {
    format!("parallax-relay-id\n{challenge}")
}

/// `key`'s signature of a client's `challenge`.
#[must_use]
pub fn sign_challenge(key: &DpopKey, challenge: &str) -> SignedChallenge {
    let (x, y) = key.coordinates();
    let signature = base64url(&key.sign(relay_id_message(challenge).as_bytes()));
    SignedChallenge { x, y, signature }
}

/// The host id of the key `x`, `y`, if `signature` is its signature of `message`.
fn signer_of(x: &str, y: &str, signature: &str, message: &str) -> Result<String, &'static str> {
    let (Some(x_bytes), Some(y_bytes), Some(signature)) = (
        base64url_decode(x),
        base64url_decode(y),
        base64url_decode(signature),
    ) else {
        return Err("bad base64url");
    };
    if x_bytes.len() != 32 || y_bytes.len() != 32 {
        return Err("a bad public key");
    }
    let point = [&[4][..], &x_bytes, &y_bytes].concat();
    signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, point)
        .verify(message.as_bytes(), &signature)
        .map_err(|_| "a bad signature")?;
    Ok(thumbprint(x, y))
}

/// Whether `removals`, a host's count of removals and returns (0115), says it's removed now.
#[must_use]
pub fn is_removed(removals: u32) -> bool {
    removals % 2 == 1
}

/// A statement of removed computers (0115), signed and passed on as a [`RemovalStatement`] is. A
/// plxd from before it finds no `removed` in it and ignores it.
#[derive(Serialize, Deserialize)]
struct HostRemovalStatement {
    x: String,
    y: String,
    /// Each computer's relay id, and its count of removals and returns.
    hosts: BTreeMap<String, u32>,
    signature: String,
}

/// What a host signs to say `hosts` are removed on `account`, under a tag of its own. The count in
/// it is what makes a replay harmless: once the computer is added back, its count is higher.
fn host_removal_message(account: &str, hosts: &BTreeMap<String, u32>) -> String {
    let mut message = format!("parallax-access-removed-hosts\n{account}");
    for (host, removals) in hosts {
        let _ = write!(message, "\n{host} {removals}");
    }
    message
}

/// A statement that `key`'s holder removed the computers `hosts` from `account`.
#[must_use]
pub fn signed_host_removal(key: &DpopKey, account: &str, hosts: &BTreeMap<String, u32>) -> String {
    let (x, y) = key.coordinates();
    let signature = key.sign(host_removal_message(account, hosts).as_bytes());
    serde_json::to_string(&HostRemovalStatement {
        x,
        y,
        hosts: hosts.clone(),
        signature: base64url(&signature),
    })
    .unwrap_or_default()
}

/// The host id that signed `statement` for `account`, and the computers it says are removed, each
/// with its count.
///
/// # Errors
///
/// Why it doesn't check out, for the log.
pub fn open_host_removal(
    statement: &str,
    account: &str,
) -> Result<(String, BTreeMap<String, u32>), &'static str> {
    if statement.len() > MAX_REMOVAL_BYTES {
        return Err("too long");
    }
    let statement: HostRemovalStatement =
        serde_json::from_str(statement).map_err(|_| "not a removal statement")?;
    let removals = |(host, count): (&String, &u32)| is_host_id(host) && is_removed(*count);
    if !statement.hosts.iter().all(removals) {
        return Err("not removed computers");
    }
    let signer = signer_of(
        &statement.x,
        &statement.y,
        &statement.signature,
        &host_removal_message(account, &statement.hosts),
    )?;
    Ok((signer, statement.hosts))
}

/// A `DPoP` proof that checked out: its key's thumbprint and its `jti`, for replay checks.
#[derive(Debug, PartialEq, Eq)]
pub struct Proven {
    /// The JWK thumbprint of the proof's key.
    pub thumbprint: String,
    /// The proof's unique id.
    pub jti: String,
}

/// Checks a `DPoP` proof for a `method` request to `url` at `now` (RFC 9449, as T3's
/// `verifyDpopProof`): an ES256 JWT of type `dpop+jwt` signed by the P-256 key in its header,
/// for this method and URL, issued within [`PROOF_WINDOW_SECONDS`], and with `access_token`'s
/// hash when one is given. Replays are the caller's to catch, by `jti`.
///
/// # Errors
///
/// Why it doesn't check out, for the log.
pub fn verify_proof(
    proof: &str,
    method: &str,
    url: &str,
    now: i64,
    access_token: Option<&str>,
) -> Result<Proven, &'static str> {
    #[derive(Deserialize)]
    struct Header {
        typ: String,
        alg: String,
        jwk: Jwk,
    }
    #[derive(Deserialize)]
    struct Jwk {
        kty: String,
        crv: String,
        x: String,
        y: String,
        d: Option<serde_json::Value>,
    }
    #[derive(Deserialize)]
    struct Claims {
        htm: String,
        htu: String,
        jti: String,
        iat: i64,
        ath: Option<String>,
    }
    let decode = |part: &str| BASE64URL_NOPAD.decode(part.as_bytes()).ok();
    let mut parts = proof.split('.');
    let (Some(header), Some(claims), Some(signature), None) =
        (parts.next(), parts.next(), parts.next(), parts.next())
    else {
        return Err("not a compact JWT");
    };
    let parsed: Header = decode(header)
        .and_then(|h| serde_json::from_slice(&h).ok())
        .ok_or("a bad JWT header")?;
    let claimed: Claims = decode(claims)
        .and_then(|c| serde_json::from_slice(&c).ok())
        .ok_or("bad JWT claims")?;
    let jwk = &parsed.jwk;
    if parsed.typ != "dpop+jwt" || parsed.alg != "ES256" || jwk.kty != "EC" || jwk.crv != "P-256" {
        return Err("not an ES256 DPoP proof");
    }
    if jwk.d.is_some() {
        return Err("a private key in the header");
    }
    if !claimed.htm.eq_ignore_ascii_case(method) || claimed.htu != url {
        return Err("a proof for another request");
    }
    if (claimed.iat - now).abs() > PROOF_WINDOW_SECONDS {
        return Err("a proof outside its time window");
    }
    let expected_ath = access_token.map(|token| base64url(&sha256(token.as_bytes())));
    if claimed.ath != expected_ath {
        return Err("a proof for another access token");
    }
    let (Some(x), Some(y)) = (decode(&jwk.x), decode(&jwk.y)) else {
        return Err("a bad public key");
    };
    if x.len() != 32 || y.len() != 32 || claimed.jti.is_empty() {
        return Err("a bad public key");
    }
    let point = [&[4][..], &x, &y].concat();
    let signature = decode(signature).ok_or("a bad signature")?;
    let input = &proof[..header.len() + 1 + claims.len()];
    signature::UnparsedPublicKey::new(&signature::ECDSA_P256_SHA256_FIXED, point)
        .verify(input.as_bytes(), &signature)
        .map_err(|_| "a bad signature")?;
    Ok(Proven {
        thumbprint: thumbprint(&jwk.x, &jwk.y),
        jti: claimed.jti,
    })
}

/// Whether `text` is a route: an IP or host name, with a port or not, or `relay:<hostId>`
/// (PLX-652), that no command line can read as an option.
#[must_use]
pub fn is_route(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 253
        && !text.starts_with('-')
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"-_.:[]%".contains(&b))
}

/// A route as `connect` takes it: an address or host name with a port, [`PORT`] unless one is
/// given.
#[must_use]
pub fn with_port(route: &str) -> String {
    // A relay route's TLS and HTTP run inside the relay's stream, where this name is only what
    // the `Host` header and `DPoP` proofs carry. It connects to nothing.
    if let Some(host_id) = route.strip_prefix(RELAY_ROUTE) {
        return format!("{host_id}.relay");
    }
    if route.parse::<SocketAddr>().is_ok() {
        return route.to_owned();
    }
    if let Ok(ip) = route.trim_matches(['[', ']']).parse::<IpAddr>() {
        return SocketAddr::new(ip, PORT).to_string();
    }
    if route.matches(':').count() == 1 {
        return route.to_owned();
    }
    format!("{route}:{PORT}")
}

/// Whether plxd lets a connection from `ip` in: from a private, link-local, loopback, or
/// carrier-grade NAT address (Tailscale's), never from the internet.
#[must_use]
pub fn is_local_network(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            let [a, b, ..] = v4.octets();
            v4.is_private()
                || v4.is_loopback()
                || v4.is_link_local()
                || (a == 100 && b & 0xc0 == 64)
        }
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => is_local_network(IpAddr::V4(v4)),
            None => v6.is_loopback() || v6.is_unique_local() || v6.is_unicast_link_local(),
        },
    }
}

/// What `/.well-known/parallax` answers, before any credential: who the host is.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Descriptor {
    /// The host's certificate fingerprint.
    pub host_id: String,
    /// The host's name.
    pub name: String,
    /// plxd's version.
    pub plxd: String,
    /// Where the host can be reached, best first.
    pub routes: Vec<String>,
}

/// What `plxd dial --pair` prints: the host the app keeps.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Paired {
    /// The host's certificate fingerprint, which `plxd dial --remote` pins.
    pub fingerprint: String,
    /// The host's name.
    pub name: String,
    /// Where the host can be reached, best first: the route it paired over, then any more it reports.
    pub routes: Vec<String>,
}

/// Why a remote connection failed.
#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// The network failed.
    #[error(transparent)]
    Io(#[from] io::Error),
    /// The host refused this client: a wrong, used, locked, or expired code, or a revoked session.
    #[error(
        "the computer refused this one: the code is wrong, used, or expired, or this computer isn't paired anymore"
    )]
    Refused,
    /// The host says this computer's key was removed, so it refuses that key for good.
    #[error("this computer was removed from your computers; start over with a new key in Settings")]
    Removed,
    /// The host's certificate isn't the pinned one, or a host couldn't vouch for it while pairing.
    #[error("another computer answered at this address")]
    WrongHost,
    /// An answer that isn't what plxd sends.
    #[error("{0}")]
    Protocol(String),
    /// Parallax Relay refused plxd's signed time as too far from its own clock, which it sent,
    /// in milliseconds since the epoch (PLX-652).
    #[error("this computer's clock is too far off the relay's; set it to the right time")]
    Clock(i64),
    /// Cloudflare runs none of Parallax Relay for now, or the relay can't use its objects, since
    /// the account reached a spending limit (PLX-2017). Nobody but the relay's owner can change it.
    #[error(
        "Parallax Connect is paused. It comes back by itself, and work on this computer and on the same network continues."
    )]
    Paused,
}

/// The token a paired client keeps for a host, with its `DPoP` key.
#[derive(Serialize, Deserialize)]
struct Credential {
    token: String,
    /// The `DPoP` key, PKCS #8 in base64url.
    key: String,
}

/// Where a client keeps its credential for the host with `fingerprint`, or with relay id
/// `fingerprint` for an `account:` host.
fn credential_path(data_dir: &Path, fingerprint: &str) -> PathBuf {
    data_dir.join("remote-hosts").join(fingerprint)
}

/// Saves `token` for the host `name`d so, with `key`, replacing any earlier credential.
fn save_credential(data_dir: &Path, name: &str, token: &str, key: &DpopKey) -> Result<(), Error> {
    let credential = Credential {
        token: token.to_owned(),
        key: base64url(&key.pkcs8),
    };
    let file = credential_path(data_dir, name);
    let _ = fs::remove_file(&file);
    create_once(&file, &serde_json::to_vec(&credential).expect("plain JSON"))?;
    Ok(())
}

/// The file [`device_key`] keeps its key in.
fn device_key_path(data_dir: &Path) -> PathBuf {
    data_dir.join("remote-device-key")
}

/// This computer's own `DPoP` key for `account:` hosts (0091), made the first time. One key for
/// every host, since its thumbprint is what the user's hosts approve and copy between them.
///
/// # Errors
///
/// When the file can't be read or written, or is damaged.
pub fn device_key(data_dir: &Path) -> io::Result<DpopKey> {
    let path = device_key_path(data_dir);
    let pkcs8 = match fs::read(&path) {
        Ok(pkcs8) => pkcs8,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            create_once(&path, &DpopKey::generate().pkcs8)?
        }
        Err(error) => return Err(error),
    };
    DpopKey::from_pkcs8(&pkcs8)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "the device key file is damaged"))
}

/// Replaces [`device_key`] with a new one, for a computer whose key was removed or made read-only
/// (0091), and deletes what the old one held: each session saved with it and each request's kept
/// value. A session paired on the LAN has a key of its own and stays. Each host's count of requests
/// stays, so starting over doesn't reset the 5 an hour. The new key has no session and no approval.
///
/// # Errors
///
/// When a file can't be read, written, or deleted, or the new key can't be read back.
pub fn new_device_key(data_dir: &Path) -> io::Result<DpopKey> {
    let path = device_key_path(data_dir);
    let old = match fs::read(&path) {
        Ok(pkcs8) => Some(base64url(&pkcs8)),
        Err(error) if error.kind() == io::ErrorKind::NotFound => None,
        Err(error) => return Err(error),
    };
    let saved = match fs::read_dir(data_dir.join("remote-hosts")) {
        Ok(saved) => saved.collect::<io::Result<Vec<_>>>()?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => Vec::new(),
        Err(error) => return Err(error),
    };
    for file in saved {
        let file = file.path();
        let holds_old = fs::read(&file)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<Credential>(&bytes).ok())
            .is_some_and(|credential| Some(credential.key) == old);
        if holds_old || file.extension().is_some_and(|ext| ext == "request") {
            fs::remove_file(file)?;
        }
    }
    if old.is_some() {
        fs::remove_file(&path)?;
    }
    let pkcs8 = create_once(&path, &DpopKey::generate().pkcs8)?;
    DpopKey::from_pkcs8(&pkcs8)
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "the new device key is damaged"))
}

/// The key this host seals a push's title and text with (0100): 32 random bytes in an owner-only
/// file, made the first time. A phone keeps a copy from `relay/pushKey`.
///
/// # Errors
///
/// When the file can't be read or written, or is damaged.
///
/// # Panics
///
/// If the OS has no random numbers.
pub fn push_key(data_dir: &Path) -> io::Result<[u8; 32]> {
    let path = data_dir.join("relay-push-key");
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(error) if error.kind() == io::ErrorKind::NotFound => {
            let mut key = [0; 32];
            getrandom::fill(&mut key).expect("the OS's random numbers");
            create_once(&path, &key)?
        }
        Err(error) => return Err(error),
    };
    <[u8; 32]>::try_from(bytes)
        .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "the push key file is damaged"))
}

/// A TLS connection to `route` that presents the certificate with fingerprint `pin`, or any
/// certificate without one, and the fingerprint it presented.
///
/// # Errors
///
/// [`Error::WrongHost`] when the certificate isn't the pinned one, or the network's error.
pub async fn open(
    route: &str,
    pin: Option<&str>,
) -> Result<(TlsStream<crate::relay::Stream>, String), Error> {
    let pin = pin.map_or(Pin::Any, |fp| Pin::Fingerprint(fp.to_owned()));
    open_pinned(route, &pin).await
}

/// A TLS connection to `route` that presents the certificate `pin` accepts, and the fingerprint
/// it presented.
///
/// # Errors
///
/// [`Error::WrongHost`] when `pin` refuses the certificate, or the network's error.
///
/// # Panics
///
/// Never: `parallax` is a valid server name.
pub async fn open_pinned(
    route: &str,
    pin: &Pin,
) -> Result<(TlsStream<crate::relay::Stream>, String), Error> {
    tls_over(route_stream(route).await?, pin).await
}

/// The byte stream to `route`: a relay stream, or TCP.
async fn route_stream(route: &str) -> Result<crate::relay::Stream, Error> {
    Ok(if let Some(host_id) = route.strip_prefix(RELAY_ROUTE) {
        Box::new(crate::relay::open_stream(host_id).await?)
    } else {
        let tcp = TcpStream::connect(with_port(route)).await?;
        let _ = tcp.set_nodelay(true);
        Box::new(tcp)
    })
}

/// A failed TLS handshake as [`Error::WrongHost`] when the pin refused the certificate.
fn handshake_error(error: io::Error) -> Error {
    let pinned = error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<rustls::Error>())
        .is_some_and(|e| matches!(e, rustls::Error::InvalidCertificate(_)));
    if pinned {
        Error::WrongHost
    } else {
        Error::Io(error)
    }
}

/// TLS over `stream` to the certificate `pin` accepts, and the fingerprint it presented.
async fn tls_over(
    stream: crate::relay::Stream,
    pin: &Pin,
) -> Result<(TlsStream<crate::relay::Stream>, String), Error> {
    crate::connect_timing::mark("pinned_tls_start");
    let provider = provider();
    let seen = Arc::new(Mutex::new(None));
    let verifier = Pinned {
        pin: pin.clone(),
        seen: Arc::clone(&seen),
        algorithms: provider.signature_verification_algorithms,
    };
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(io::Error::other)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    config.alpn_protocols = alpn_protocols();
    let name = ServerName::try_from("parallax").expect("a DNS name");
    let tls = tokio_rustls::TlsConnector::from(Arc::new(config))
        .connect(name, stream)
        .await
        .map_err(handshake_error)?;
    crate::connect_timing::mark("pinned_tls_ready");
    let presented = seen
        .lock()
        .unwrap_or_else(PoisonError::into_inner)
        .take()
        .unwrap_or_default();
    Ok((tls, presented))
}

/// Whether this process keeps TLS tickets past a connection, for a later dial's 0-RTT: only a
/// plxd that dials for `plxd dial` does (PLX-1585). A `plxd dial` on its own ends with its
/// connection, so it keeps none and dials as before.
static KEEPS_TICKETS: AtomicBool = AtomicBool::new(false);

/// Makes this process keep the tickets its dials get, in memory, for its later dials.
pub fn keep_tickets() {
    KEEPS_TICKETS.store(true, Ordering::Relaxed);
}

/// A pinned key's client configurations, which hold only that pin's tickets, so a ticket is never
/// offered to another host: `offers` resumes with one, and `keeps` only keeps the new ones, for a
/// route that isn't the dial's pick. They share their verifier, which rustls resumes only with.
struct Resuming {
    offers: Arc<rustls::ClientConfig>,
    keeps: Arc<rustls::ClientConfig>,
}

/// [`Resuming`] for each pinned key, kept for the process.
static RESUMING: LazyLock<Mutex<HashMap<Pin, Resuming>>> = LazyLock::new(Mutex::default);

/// The configuration [`open_dial`] resumes with for `pin`, made the first time.
#[cfg(test)]
pub(crate) fn resuming_config(pin: &Pin) -> io::Result<Arc<rustls::ClientConfig>> {
    resuming(pin, true)
}

/// `pin`'s [`Resuming`] configuration that offers a ticket, or only keeps new ones.
fn resuming(pin: &Pin, offers: bool) -> io::Result<Arc<rustls::ClientConfig>> {
    let mut configs = RESUMING.lock().unwrap_or_else(PoisonError::into_inner);
    if let Some(configs) = configs.get(pin) {
        let config = if offers {
            &configs.offers
        } else {
            &configs.keeps
        };
        return Ok(Arc::clone(config));
    }
    let provider = provider();
    let verifier = Pinned {
        pin: pin.clone(),
        seen: Arc::default(),
        algorithms: provider.signature_verification_algorithms,
    };
    let mut config = rustls::ClientConfig::builder_with_provider(provider)
        .with_safe_default_protocol_versions()
        .map_err(io::Error::other)?
        .dangerous()
        .with_custom_certificate_verifier(Arc::new(verifier))
        .with_no_client_auth();
    config.alpn_protocols = alpn_protocols();
    config.enable_early_data = true;
    let held = Arc::new(tickets::Held::default());
    let mut keeps = config.clone();
    config.resumption = rustls::client::Resumption::store(Arc::clone(&held) as _);
    keeps.resumption = rustls::client::Resumption::store(Arc::new(tickets::KeepOnly(held)));
    let made = Resuming {
        offers: Arc::new(config),
        keeps: Arc::new(keeps),
    };
    let config = Arc::clone(if offers { &made.offers } else { &made.keeps });
    configs.insert(pin.clone(), made);
    Ok(config)
}

/// The route a dial offers its ticket on (PLX-1585). A `ClientHello` spends the ticket it carries
/// even when its route loses the race, so only one route offers it. That's the relay route when
/// there is one, where a round trip costs the most and which away from home is the only one that
/// answers. A direct route that takes TCP and never answers TLS, as an address on a network named
/// like home's would, would spend it on every dial. Without a relay route, it's the first route,
/// in the order the race starts them, that may answer from this computer's networks.
fn ticket_route(routes: &[String], in_order: bool, holds: impl Fn(&str) -> bool) -> Option<&str> {
    let relay = |route: &&String| route.starts_with(RELAY_ROUTE);
    if let Some(route) = routes.iter().find(relay) {
        return Some(route.as_str());
    }
    let order: Vec<&String> = if in_order {
        routes.iter().collect()
    } else {
        let direct = routes.iter().filter(|route| !relay(route));
        direct.chain(routes.iter().filter(relay)).collect()
    };
    order
        .iter()
        .find(|route| holds(route))
        .or(order.first())
        .map(|route| route.as_str())
}

/// What a dial sends with its `ClientHello` when a ticket lets it (PLX-1585): the upgrade with the
/// session's token and a proof by `key`, and `frames`, the first `lines` input lines, behind it.
struct EarlyUpgrade<'a> {
    token: &'a str,
    key: &'a DpopKey,
    frames: &'a [u8],
    lines: usize,
}

/// The upgrade [`open_dial`] sent with the handshake: the `Sec-WebSocket-Accept` its 101 carries,
/// and how many input lines went behind it.
struct SentEarly {
    accept: String,
    lines: usize,
}

/// TLS to `route` for a dial, as [`open_pinned`] opens it, except in a process that
/// [`keep_tickets`]: there it resumes with a ticket from this pin when it has one, and sends
/// `upgrade` with the `ClientHello` as 0-RTT early data. Then the host answers the upgrade with its
/// first flight, a round trip sooner. A host that refuses the early data, such as after a restart,
/// gets it again after the handshake, and the dial goes on as a full one.
async fn open_dial(
    route: &str,
    pin: &Pin,
    upgrade: &EarlyUpgrade<'_>,
    offers: bool,
) -> Result<(TlsStream<crate::relay::Stream>, Option<SentEarly>), Error> {
    if !KEEPS_TICKETS.load(Ordering::Relaxed) || *pin == Pin::Any {
        return Ok((open_pinned(route, pin).await?.0, None));
    }
    let stream = route_stream(route).await?;
    crate::connect_timing::mark("pinned_tls_start");
    let name = ServerName::try_from("parallax").expect("a DNS name");
    let mut tls = tokio_rustls::TlsConnector::from(resuming(pin, offers)?)
        .early_data(true)
        .connect(name, stream)
        .await
        .map_err(handshake_error)?;
    if !tls.get_ref().1.is_handshaking() {
        crate::connect_timing::mark("pinned_tls_ready");
        return Ok((tls, None));
    }
    crate::connect_timing::mark("ws_upgrade_start");
    let (flight, accept) = upgrade_request(route, upgrade.token, upgrade.key, upgrade.frames)?;
    tls.write_all(&flight).await.map_err(handshake_error)?;
    // Finishes the handshake, and sends the flight again after it when the host refused it early.
    tls.flush().await.map_err(handshake_error)?;
    crate::connect_timing::mark("pinned_tls_ready");
    let session = tls.get_ref().1;
    let accepted = session.is_early_data_accepted();
    crate::connect_timing::mark(if accepted {
        "early_data_accepted"
    } else {
        "early_data_refused"
    });
    if accepted && upgrade.lines > 0 {
        crate::connect_timing::mark("early_data_lines");
    }
    // A host from before PLX-1483 drops frames behind a request, and they went already.
    if !accepted && upgrade.lines > 0 && session.alpn_protocol() != Some(EARLY_WS) {
        return Err(Error::Protocol(
            "the computer dropped what was sent with the upgrade; connect again".to_owned(),
        ));
    }
    let lines = upgrade.lines;
    Ok((tls, Some(SentEarly { accept, lines })))
}

/// One HTTPS request to `route`, on a connection of its own: its status and body.
async fn request(
    route: &str,
    pin: &Pin,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&serde_json::Value>,
) -> Result<(u16, Vec<u8>), Error> {
    let (tls, _) = open_pinned(route, pin).await?;
    send(tls, route, None, method, path, headers, body).await
}

/// How long a sign-in's connection may wait for its next step and still carry it. The steps follow
/// each other at once, so a longer gap is a pause for the user. The host waits 2 s for a next
/// request, so this stays under that.
pub const KEEP_IDLE: Duration = Duration::from_secs(1);

/// A pinned connection a sign-in step left open for the next, and since when.
struct Kept {
    route: String,
    pin: Pin,
    since: tokio::time::Instant,
    tls: TlsStream<crate::relay::Stream>,
}

/// The connections sign-in steps left open (PLX-1462): one, as `plxd dial` signs in to one host.
static KEPT: Mutex<Vec<Kept>> = Mutex::new(Vec::new());

/// Leaves `tls`, checked against `pin`, open for the next sign-in step to `route`, in place of one
/// left there before, which a new sign-in may have outlived.
fn leave_open(route: &str, pin: &Pin, tls: TlsStream<crate::relay::Stream>) {
    let since = tokio::time::Instant::now();
    let (route, pin) = (route.to_owned(), pin.clone());
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    kept.retain(|each| each.route != route || each.pin != pin);
    kept.push(Kept {
        route,
        pin,
        since,
        tls,
    });
}

/// A connection a sign-in step left open to `route` with `pin` within [`KEEP_IDLE`]. Older ones
/// are closed here, so they don't hold a relay stream.
fn kept(route: &str, pin: &Pin) -> Option<TlsStream<crate::relay::Stream>> {
    let mut kept = KEPT.lock().unwrap_or_else(PoisonError::into_inner);
    kept.retain(|each| each.since.elapsed() < KEEP_IDLE);
    let at = kept
        .iter()
        .position(|each| each.route == route && each.pin == *pin)?;
    Some(kept.swap_remove(at).tls)
}

/// A request's connection failed before any of its answer came back, which a kept connection the
/// host already closed does. It keeps the network's error, and says what it says.
#[derive(Debug, thiserror::Error)]
#[error("{0}")]
struct Unanswered(io::Error);

/// [`Unanswered`], as the error a request answers with.
fn unanswered(error: io::Error) -> Error {
    Error::Io(io::Error::other(Unanswered(error)))
}

/// Whether `error` is [`Unanswered`].
fn is_unanswered(error: &Error) -> bool {
    let Error::Io(error) = error else {
        return false;
    };
    error
        .get_ref()
        .and_then(|inner| inner.downcast_ref::<Unanswered>())
        .is_some()
}

/// The [`Descriptor`] of the host at the end of `stream`, over TLS to the certificate `pin`
/// accepts: the connection check's proof that a request got there and an answer got back.
pub(crate) async fn read_descriptor(
    stream: crate::relay::Stream,
    pin: &Pin,
) -> Result<Descriptor, Error> {
    let (tls, _) = tls_over(stream, pin).await?;
    let path = "/.well-known/parallax";
    match send(tls, "parallax", None, "GET", path, &[], None).await? {
        (200, body) => json(&body),
        (status, _) => Err(Error::Protocol(format!("plxd answered {status}"))),
    }
}

/// One HTTPS request over `tls`, a connection that presented the pinned certificate. With `keep`,
/// the pin `tls` was checked against, it asks the host to keep the connection, and leaves it for
/// the next sign-in step when the host did and answered 202, which a next step follows.
async fn send(
    mut tls: TlsStream<crate::relay::Stream>,
    route: &str,
    keep: Option<&Pin>,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&serde_json::Value>,
) -> Result<(u16, Vec<u8>), Error> {
    let body = body.map(ToString::to_string).unwrap_or_default();
    let mut head = format!(
        "{method} {path} HTTP/1.1\r\nHost: {}\r\nConnection: {}\r\nContent-Length: {}\r\n",
        with_port(route),
        if keep.is_some() {
            "keep-alive"
        } else {
            "close"
        },
        body.len()
    );
    if !body.is_empty() {
        head.push_str("Content-Type: application/json\r\n");
    }
    for (name, value) in headers {
        let _ = write!(head, "{name}: {value}\r\n");
    }
    if let Some(trace) = crate::attempt::trace() {
        let _ = write!(head, "{}: {trace}\r\n", crate::attempt::HEADER);
    }
    head.push_str("\r\n");
    tls.write_all(head.as_bytes()).await.map_err(unanswered)?;
    tls.write_all(body.as_bytes()).await.map_err(unanswered)?;
    tls.flush().await.map_err(unanswered)?;
    let (status, answer, open) = read_answer(&mut tls).await?;
    if let Some(pin) = keep.filter(|_| open && status == 202) {
        leave_open(route, pin, tls);
    }
    Ok((status, answer))
}

/// The status and body of the answer on `tls`, read to its `Content-Length`, or to the end without
/// one, and whether the host keeps the connection open after it. [`Unanswered`] when the connection
/// ended before the answer's first byte.
async fn read_answer(
    tls: &mut TlsStream<crate::relay::Stream>,
) -> Result<(u16, Vec<u8>, bool), Error> {
    let not_http = || Error::Protocol("plxd sent an answer that isn't HTTP".to_owned());
    let mut answer = Vec::new();
    let mut chunk = [0; 4096];
    loop {
        let read = match tls.read(&mut chunk).await {
            Ok(read) => read,
            // A peer that closes without TLS's close_notify still sent the whole answer.
            Err(error) if error.kind() == io::ErrorKind::UnexpectedEof => 0,
            Err(error) if answer.is_empty() => return Err(unanswered(error)),
            Err(error) => return Err(error.into()),
        };
        if read == 0 && answer.is_empty() {
            let ended = io::Error::new(
                io::ErrorKind::UnexpectedEof,
                "plxd closed the connection without answering",
            );
            return Err(unanswered(ended));
        }
        answer.extend_from_slice(&chunk[..read]);
        let mut headers = [httparse::EMPTY_HEADER; 16];
        let mut response = httparse::Response::new(&mut headers);
        let length = match response.parse(&answer) {
            Ok(httparse::Status::Complete(length)) => length,
            Ok(httparse::Status::Partial) if read > 0 => continue,
            _ => return Err(not_http()),
        };
        let header = |name: &str| {
            response
                .headers
                .iter()
                .find(|h| h.name.eq_ignore_ascii_case(name))
                .map(|h| String::from_utf8_lossy(h.value).into_owned())
        };
        let status = response.code.unwrap_or(0);
        let open = header("connection").is_some_and(|v| v.eq_ignore_ascii_case("keep-alive"));
        match header("content-length").and_then(|v| v.trim().parse::<usize>().ok()) {
            Some(size) if answer.len() >= length + size => {
                return Ok((status, answer[length..length + size].to_vec(), open));
            }
            Some(_) if read == 0 => return Err(not_http()),
            None if read == 0 => return Ok((status, answer[length..].to_vec(), false)),
            _ => {}
        }
    }
}

/// The URL a `DPoP` proof names for `path` on `route`.
fn url(route: &str, path: &str) -> String {
    format!("https://{}{path}", with_port(route))
}

fn json<T: serde::de::DeserializeOwned>(body: &[u8]) -> Result<T, Error> {
    serde_json::from_slice(body).map_err(|e| Error::Protocol(format!("plxd sent bad JSON: {e}")))
}

/// Pairs with the host at the first of `routes` that answers, in order, using the `code` it shows,
/// as `name`: runs SPAKE2 over TLS to the certificate it presents, confirms both sides hold the
/// key over that certificate's fingerprint, and keeps the session token and a new `DPoP` key in
/// `data_dir` for it. The answer's routes start with the one that answered.
///
/// # Errors
///
/// [`Error::Refused`] for a wrong, used, locked, or expired code, [`Error::WrongHost`] when the
/// host can't vouch for its certificate, and the last route's error when none answered.
pub async fn pair(
    routes: &[String],
    code: &str,
    name: &str,
    data_dir: &Path,
) -> Result<Paired, Error> {
    pair_routes(routes, code, name, data_dir, None).await
}

/// Pairs with the `account:` host `host_id` with the setup code it shows (0091), as [`pair`] does,
/// except that only a certificate with that key answers, the host approves this computer's
/// [`device_key`], and the session is saved for [`dial_account`].
///
/// # Errors
///
/// As [`pair`]'s, and [`Error::WrongHost`] when another key answers at the last route it tried.
pub async fn pair_account(
    routes: &[String],
    host_id: &str,
    code: &str,
    name: &str,
    data_dir: &Path,
) -> Result<Paired, Error> {
    if !is_host_id(host_id) {
        return Err(Error::Protocol(format!("{host_id} isn't a relay id")));
    }
    pair_routes(routes, code, name, data_dir, Some(host_id)).await
}

async fn pair_routes(
    routes: &[String],
    code: &str,
    name: &str,
    data_dir: &Path,
    host_id: Option<&str>,
) -> Result<Paired, Error> {
    // The first connection learns which certificate answers, of those an `account:` host's id
    // allows; the later ones must present it.
    let pin = host_id.map_or(Pin::Any, |id| Pin::HostId(id.to_owned()));
    let mut last = Error::Protocol("no routes".to_owned());
    for route in routes {
        let (tls, fp) = match first_connection(route, &pin).await {
            Ok(opened) => opened,
            Err(error) => {
                last = error;
                continue;
            }
        };
        let pairing = pair_at(tls, fp, route, code, name, data_dir, host_id);
        let attempt = tokio::time::timeout(REQUEST_TIMEOUT, pairing);
        match attempt.await {
            Ok(Ok(mut paired)) => {
                let mut all = vec![route.clone()];
                all.extend(
                    paired
                        .routes
                        .drain(..)
                        .filter(|r| r != route && is_route(r)),
                );
                paired.routes = all;
                return Ok(paired);
            }
            Ok(Err(error @ (Error::Refused | Error::WrongHost))) => return Err(error),
            Ok(Err(error)) => last = error,
            Err(_) => last = timed_out(route),
        }
    }
    Err(last)
}

/// The connection a sign-in or a pairing starts over at `route`, and the certificate it presented.
/// Failing here, even on a key `pin` refuses, has sent nothing, so the caller moves on to the next
/// route: a stale address the user added mustn't stop it reaching the host another way.
async fn first_connection(
    route: &str,
    pin: &Pin,
) -> Result<(TlsStream<crate::relay::Stream>, String), Error> {
    let opening = async {
        tokio::time::timeout(REQUEST_TIMEOUT, open_pinned(route, pin))
            .await
            .map_err(|_| timed_out(route))?
    };
    crate::attempt::on_route(route, opening).await
}

fn timed_out(route: &str) -> Error {
    Error::Io(io::Error::new(
        io::ErrorKind::TimedOut,
        format!("{route} didn't answer within {REQUEST_TIMEOUT:?}"),
    ))
}

/// The base64url field `name` of an answer.
fn field(body: &serde_json::Value, name: &str) -> Result<Vec<u8>, Error> {
    body[name]
        .as_str()
        .and_then(|text| BASE64URL_NOPAD.decode(text.as_bytes()).ok())
        .ok_or_else(|| Error::Protocol(format!("plxd's answer has no {name}")))
}

/// One POST of a pairing step, pinned to the certificate the first connection saw.
async fn pairing_step(
    route: &str,
    fp: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: &serde_json::Value,
) -> Result<serde_json::Value, Error> {
    let pin = Pin::Fingerprint(fp.to_owned());
    let (status, answer) = request(route, &pin, "POST", path, headers, Some(body)).await?;
    answered(path, status, &answer)
}

/// The JSON body of a 200 from `path`. A 401 is [`Error::Refused`].
fn answered(path: &str, status: u16, body: &[u8]) -> Result<serde_json::Value, Error> {
    match status {
        200 => json(body),
        401 => Err(Error::Refused),
        _ => Err(Error::Protocol(format!("{path} answered {status}"))),
    }
}

async fn pair_at(
    tls: TlsStream<crate::relay::Stream>,
    fp: String,
    route: &str,
    code: &str,
    name: &str,
    data_dir: &Path,
    host_id: Option<&str>,
) -> Result<Paired, Error> {
    let (state, first) = pake_client(code, &fp);
    let start = json!({ "pake": base64url(&first) });
    let path = "/api/pair/start";
    let (status, answer) = send(tls, route, None, "POST", path, &[], Some(&start)).await?;
    let started = answered(path, status, &answer)?;
    let shared = state
        .finish(&field(&started, "pake")?)
        .map_err(|e| Error::Protocol(format!("a bad SPAKE2 answer: {e:?}")))?;

    // An `account:` host approves this computer's own key, which its other hosts then share.
    let key = match host_id {
        Some(_) => device_key(data_dir)?,
        None => DpopKey::generate(),
    };
    let thumbprint = key.thumbprint();
    let path = "/api/pair/finish";
    let proof = key.proof("POST", &url(route, path), None);
    let finish = json!({
        "pairing": started["pairing"],
        "confirm": base64url(&confirmation(&shared, b"client", &fp, &thumbprint)),
        "clientLabel": name,
    });
    let finished = pairing_step(route, &fp, path, &[("DPoP", proof.as_str())], &finish).await?;
    // Only a host that knows the code can vouch for the certificate this client saw.
    if !confirms(
        &shared,
        b"host",
        &fp,
        &thumbprint,
        &field(&finished, "confirm")?,
    ) {
        return Err(Error::WrongHost);
    }
    let Some(token) = finished["accessToken"].as_str() else {
        return Err(Error::Protocol(format!("{path} answered without a token")));
    };
    // A new pairing replaces the old credential.
    save_credential(data_dir, host_id.unwrap_or(&fp), token, &key)?;
    Ok(Paired {
        fingerprint: fp,
        name: finished["name"].as_str().unwrap_or_default().to_owned(),
        routes: listed_routes(&finished),
    })
}

/// The routes an answer lists.
fn listed_routes(body: &serde_json::Value) -> Vec<String> {
    body["routes"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|r| r.as_str().map(str::to_owned))
        .collect()
}

/// Where an account sign-in stands (0091).
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum SignIn {
    /// This computer's key is approved and its session saved, so [`dial_account`] reaches the host.
    Approved {
        /// The host's name.
        name: String,
        /// Where the host can be reached, best first: the route that answered, then the rest.
        routes: Vec<String>,
    },
    /// A request waits for one of the user's approved devices, which shows the same `code`.
    Pending {
        /// The request's id, for [`await_approval`].
        request: String,
        /// Its 6 digits.
        code: String,
        /// The names of the computers that were online but didn't answer the host, which is why this
        /// device didn't join by itself (0116). The host's own word.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        unanswered: Vec<String>,
    },
    /// The user clicked Allow, and the host waits for its own screen to confirm too.
    Confirm,
}

/// How long the host holds a call to `/api/auth/approval` with `wait` before it answers that the
/// request still waits.
pub const APPROVAL_WAIT: Duration = Duration::from_secs(25);

/// How long a new device's request waits for approval before it lapses (0091).
pub const REQUEST_LIFETIME: Duration = Duration::from_mins(10);

/// At most this many new requests a client starts with one host an hour (0091), since a fake
/// host sets no limit of its own.
pub const MAX_CLIENT_REQUESTS: usize = 5;

/// The random value a client sent for a request, kept while the request can wait, so a reconnect
/// sends the same one and a host that then answers with another commitment fails (0091).
#[derive(Serialize, Deserialize)]
struct Committed {
    request: String,
    commitment: String,
    /// The value, in base64url.
    value: String,
    /// When the request lapses, in seconds since the epoch.
    until: i64,
}

fn committed_path(data_dir: &Path, host_id: &str) -> PathBuf {
    credential_path(data_dir, &format!("{host_id}.request"))
}

/// Deletes what this computer keeps for reaching the `account:` host `host_id`: its credential,
/// its waiting request, its requests this hour, and the tries at it. Any being gone already is not
/// an error.
///
/// # Errors
///
/// If a file that's there can't be deleted.
pub fn forget_host(data_dir: &Path, host_id: &str) -> io::Result<()> {
    crate::attempt::forget(data_dir, host_id);
    for path in [
        credential_path(data_dir, host_id),
        committed_path(data_dir, host_id),
        requests_path(data_dir, host_id),
    ] {
        match fs::remove_file(path) {
            Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
            _ => {}
        }
    }
    Ok(())
}

/// Where a client keeps when it started requests with `host_id` within the last hour.
fn requests_path(data_dir: &Path, host_id: &str) -> PathBuf {
    credential_path(data_dir, &format!("{host_id}.requests"))
}

/// This client's value for `request` at `host_id`: the one it kept while its request can wait,
/// else a new one, kept now. While one is kept, any other request id or commitment from that host
/// id fails as [`Error::WrongHost`], so a host that answers each reconnect with a new request gets
/// no new value to try. A new one counts against [`MAX_CLIENT_REQUESTS`] an hour.
fn client_value(
    data_dir: &Path,
    host_id: &str,
    request: &str,
    commitment: &str,
) -> Result<Vec<u8>, Error> {
    let path = committed_path(data_dir, host_id);
    let now = now_seconds();
    let kept = fs::read(&path)
        .ok()
        .and_then(|bytes| serde_json::from_slice::<Committed>(&bytes).ok())
        .filter(|kept| kept.until > now);
    if let Some(kept) = kept {
        if kept.request != request || kept.commitment != commitment {
            return Err(Error::WrongHost);
        }
        return BASE64URL_NOPAD
            .decode(kept.value.as_bytes())
            .map_err(|_| Error::Protocol("the kept request is damaged".to_owned()));
    }
    let counted = requests_path(data_dir, host_id);
    let mut starts: Vec<i64> = fs::read(&counted)
        .ok()
        .and_then(|bytes| serde_json::from_slice(&bytes).ok())
        .unwrap_or_default();
    starts.retain(|at| now - at < 3600);
    if starts.len() >= MAX_CLIENT_REQUESTS {
        return Err(Error::Protocol(
            "this computer asked that one for approval 5 times this hour; try again later"
                .to_owned(),
        ));
    }
    starts.push(now);
    let _ = fs::remove_file(&counted);
    create_once(&counted, &serde_json::to_vec(&starts).expect("plain JSON"))?;
    let mut value = vec![0; APPROVAL_VALUE_BYTES];
    getrandom::fill(&mut value).map_err(|e| Error::Protocol(e.to_string()))?;
    let committed = Committed {
        request: request.to_owned(),
        commitment: commitment.to_owned(),
        value: base64url(&value),
        until: now_seconds() + i64::try_from(REQUEST_LIFETIME.as_secs()).unwrap_or(i64::MAX),
    };
    let _ = fs::remove_file(&path);
    create_once(&path, &serde_json::to_vec(&committed).expect("plain JSON"))?;
    Ok(value)
}

/// Signs in to the `account:` host `host_id` at the first of `routes` that answers, with a fresh
/// Clerk `token` (0091), as `name`. An approved [`device_key`] gets a session, saved for
/// [`dial_account`]. Any other starts a request, or finds the one waiting, and both ends then show
/// its code. Answers with the route that answered. With `compare`, for a host nothing vouches for
/// yet, one that answers with a session at once is refused and its session isn't saved, since it
/// showed no code for the user to compare.
///
/// # Errors
///
/// [`Error::Removed`] when the host says this computer's key was removed, [`Error::Refused`] when
/// it refuses the token or the key otherwise, or its request limit is reached, [`Error::WrongHost`]
/// when another key answers at the last route tried or the host's value doesn't match its
/// commitment, and the last route's error when none answered.
pub async fn sign_in(
    routes: &[String],
    host_id: &str,
    token: &str,
    name: &str,
    compare: bool,
    data_dir: &Path,
) -> Result<(String, SignIn), Error> {
    sign_in_with(routes, host_id, token, name, compare, None, data_dir).await
}

/// [`sign_in`] showing the `proof` that names this device's key (0116). A host that takes it gives a
/// session at once. One that requires approval, or is older, starts a request as for any other new
/// device, whose code the user compares.
///
/// # Errors
///
/// As [`sign_in`].
pub async fn join(
    routes: &[String],
    host_id: &str,
    token: &str,
    name: &str,
    proof: &AccountProof,
    data_dir: &Path,
) -> Result<(String, SignIn), Error> {
    sign_in_with(routes, host_id, token, name, false, Some(proof), data_dir).await
}

async fn sign_in_with(
    routes: &[String],
    host_id: &str,
    token: &str,
    name: &str,
    compare: bool,
    account: Option<&AccountProof>,
    data_dir: &Path,
) -> Result<(String, SignIn), Error> {
    if !is_host_id(host_id) {
        return Err(Error::Protocol(format!("{host_id} isn't a relay id")));
    }
    let key = device_key(data_dir)?;
    let pin = Pin::HostId(host_id.to_owned());
    let mut last = Error::Protocol("no routes".to_owned());
    for route in routes {
        let tls = match first_connection(route, &pin).await {
            Ok((tls, _)) => tls,
            Err(error) => {
                last = error;
                continue;
            }
        };
        let attempt = sign_in_at(
            tls, route, host_id, token, name, compare, account, data_dir, &key,
        );
        // A host that just came online holds a new device's sign-in for a moment (0116).
        let limit = if account.is_some() { 2 } else { 1 } * REQUEST_TIMEOUT;
        match tokio::time::timeout(limit, attempt).await {
            Ok(Ok(signed_in)) => return Ok((route.clone(), signed_in)),
            Ok(Err(error @ (Error::Refused | Error::Removed | Error::WrongHost))) => {
                return Err(error);
            }
            Ok(Err(error)) => last = error,
            Err(_) => last = timed_out(route),
        }
    }
    Err(last)
}

#[expect(
    clippy::too_many_arguments,
    reason = "one connection and what a sign-in over it needs"
)]
async fn sign_in_at(
    tls: TlsStream<crate::relay::Stream>,
    route: &str,
    host_id: &str,
    token: &str,
    name: &str,
    compare: bool,
    account: Option<&AccountProof>,
    data_dir: &Path,
    key: &DpopKey,
) -> Result<SignIn, Error> {
    let pin = Pin::HostId(host_id.to_owned());
    let path = "/api/auth/account";
    let proof = key.proof("POST", &url(route, path), Some(token));
    let mut body = json!({ "token": token, "clientLabel": name });
    if let Some(account) = account {
        body["proof"] = json!(account);
    }
    let headers = [("DPoP", proof.as_str())];
    let (status, answer) =
        send(tls, route, Some(&pin), "POST", path, &headers, Some(&body)).await?;
    let sign_in: serde_json::Value = match status {
        200 if compare => return Err(Error::Refused),
        200 => return approved(route, host_id, key, data_dir, &json(&answer)?),
        202 => json(&answer)?,
        403 if json::<serde_json::Value>(&answer)
            .is_ok_and(|body| body["error_description"].as_str() == Some(DEVICE_REMOVED)) =>
        {
            return Err(Error::Removed);
        }
        401 | 403 | 429 => return Err(Error::Refused),
        _ => return Err(Error::Protocol(format!("{path} answered {status}"))),
    };
    let (Some(request_id), Some(commitment)) =
        (sign_in["request"].as_str(), sign_in["commitment"].as_str())
    else {
        return Err(Error::Protocol(format!(
            "{path} answered without a request"
        )));
    };
    let value = client_value(data_dir, host_id, request_id, commitment)?;
    let step = json!({ "request": request_id, "value": base64url(&value) });
    let (status, answer) = approval_step(route, &pin, key, &step).await?;
    if status == 200 {
        if compare {
            return Err(Error::Refused);
        }
        return approved(route, host_id, key, data_dir, &answer);
    }
    // Only now does the host show its value, which must be the one it committed to.
    let host_value = field(&answer, "value")?;
    if approval_commitment(&host_value) != commitment {
        return Err(Error::WrongHost);
    }
    let silent = sign_in["unanswered"].as_array().into_iter().flatten();
    Ok(SignIn::Pending {
        request: request_id.to_owned(),
        code: approval_code(&host_value, &value, host_id, &key.thumbprint()),
        unanswered: silent
            .filter_map(|name| Some(name.as_str()?.chars().take(100).collect()))
            .take(10)
            .collect(),
    })
}

/// One call to `/api/auth/approval` with `body`: 200 with a session, or 202 while it waits. It goes
/// on the connection the last sign-in step left open when there is one, so a sign-in through the
/// relay takes one stream (PLX-1462). Pinning holds, since a connection is kept with its pin. A kept
/// connection the host already closed gets no answer, and then the call goes once more on a new
/// one, with a new proof. Sending the same step twice is safe.
async fn approval_step(
    route: &str,
    pin: &Pin,
    key: &DpopKey,
    body: &serde_json::Value,
) -> Result<(u16, serde_json::Value), Error> {
    let path = "/api/auth/approval";
    let call = async |tls| {
        let proof = key.proof("POST", &url(route, path), None);
        let headers = [("DPoP", proof.as_str())];
        send(tls, route, Some(pin), "POST", path, &headers, Some(body)).await
    };
    let reused = match kept(route, pin) {
        Some(tls) => match call(tls).await {
            Err(error) if is_unanswered(&error) => None,
            sent => Some(sent?),
        },
        None => None,
    };
    let (status, answer) = match reused {
        Some(answered) => answered,
        None => call(open_pinned(route, pin).await?.0).await?,
    };
    match status {
        200 | 202 => Ok((status, json(&answer)?)),
        401 | 403 => Err(Error::Refused),
        _ => Err(Error::Protocol(format!("{path} answered {status}"))),
    }
}

/// Saves the session in a sign-in's answer and forgets the request's value.
fn approved(
    route: &str,
    host_id: &str,
    key: &DpopKey,
    data_dir: &Path,
    body: &serde_json::Value,
) -> Result<SignIn, Error> {
    let Some(token) = body["accessToken"].as_str() else {
        return Err(Error::Protocol("a session without a token".to_owned()));
    };
    save_credential(data_dir, host_id, token, key)?;
    let _ = fs::remove_file(committed_path(data_dir, host_id));
    let mut routes = vec![route.to_owned()];
    routes.extend(
        listed_routes(body)
            .into_iter()
            .filter(|r| r != route && is_route(r)),
    );
    Ok(SignIn::Approved {
        name: body["name"].as_str().unwrap_or_default().to_owned(),
        routes,
    })
}

/// Waits at `route` until one of the user's devices approves `request` at the `account:` host
/// `host_id`, then saves the session, as [`sign_in`] does.
///
/// # Errors
///
/// [`Error::Refused`] when the request is denied or lapses, or the network's error.
pub async fn await_approval(
    route: &str,
    host_id: &str,
    request: &str,
    data_dir: &Path,
) -> Result<SignIn, Error> {
    let key = device_key(data_dir)?;
    let pin = Pin::HostId(host_id.to_owned());
    let body = json!({ "request": request, "wait": true });
    // A real host drops a request by then, and a fake one doesn't get to hold this forever.
    let give_up = tokio::time::Instant::now() + REQUEST_LIFETIME + REQUEST_TIMEOUT;
    loop {
        if tokio::time::Instant::now() >= give_up {
            let _ = fs::remove_file(committed_path(data_dir, host_id));
            return Err(Error::Refused);
        }
        let step = approval_step(route, &pin, &key, &body);
        let answered = tokio::time::timeout(APPROVAL_WAIT + REQUEST_TIMEOUT, step)
            .await
            .map_err(|_| timed_out(route))?;
        // Denied or lapsed: the user may ask again, which starts a new request, counted.
        if let Err(Error::Refused) = answered {
            let _ = fs::remove_file(committed_path(data_dir, host_id));
        }
        let (status, answer) = answered?;
        if status == 200 {
            return approved(route, host_id, &key, data_dir, &answer);
        }
    }
}

/// Tells the `account:` host `host_id` that the user clicked Allow here on `request` (0091). The
/// device named by the setup command gets its session. Any other gets [`SignIn::Confirm`]: the host
/// takes no client's word alone, and [`await_approval`] waits for its own screen.
///
/// # Errors
///
/// [`Error::Refused`] when the request lapsed or was denied, or the network's error.
pub async fn allow(
    route: &str,
    host_id: &str,
    request: &str,
    data_dir: &Path,
) -> Result<SignIn, Error> {
    let key = device_key(data_dir)?;
    let pin = Pin::HostId(host_id.to_owned());
    let body = json!({ "request": request, "allow": true });
    let (status, answer) = approval_step(route, &pin, &key, &body).await?;
    if status == 200 {
        return approved(route, host_id, &key, data_dir, &answer);
    }
    Ok(SignIn::Confirm)
}

/// Drops this computer's own `request` at the `account:` host `host_id`, as the user clicked Deny,
/// and forgets its value. A host out of reach is not an error: the request lapses there.
pub async fn withdraw(route: &str, host_id: &str, request: &str, data_dir: &Path) {
    let _ = fs::remove_file(committed_path(data_dir, host_id));
    let Ok(key) = device_key(data_dir) else {
        return;
    };
    let pin = Pin::HostId(host_id.to_owned());
    let body = json!({ "request": request, "deny": true });
    let _ = approval_step(route, &pin, &key, &body).await;
}

/// A host found over mDNS: its name and where it listens.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct Found {
    /// The host's name, as it advertises it.
    pub name: String,
    /// Its local-network IPv4 addresses, each with its port.
    pub routes: Vec<String>,
}

/// The hosts waiting for a pairing on this network, from `wait` of listening for their mDNS
/// advertisements, by name.
///
/// # Errors
///
/// When mDNS can't start, such as without a network.
pub fn discover(wait: Duration) -> Result<Vec<Found>, Error> {
    let mdns = mdns_sd::ServiceDaemon::new().map_err(|e| Error::Protocol(e.to_string()))?;
    let events = mdns
        .browse(SERVICE_TYPE)
        .map_err(|e| Error::Protocol(e.to_string()))?;
    let deadline = std::time::Instant::now() + wait;
    let mut found: Vec<Found> = Vec::new();
    while let Some(left) = deadline.checked_duration_since(std::time::Instant::now()) {
        let Ok(event) = events.recv_timeout(left) else {
            break;
        };
        let mdns_sd::ServiceEvent::ServiceResolved(service) = event else {
            continue;
        };
        let name = service
            .fullname
            .strip_suffix(&format!(".{SERVICE_TYPE}"))
            .unwrap_or(&service.fullname)
            .replace("\\.", ".");
        let mut ips: Vec<IpAddr> = service
            .addresses
            .iter()
            .map(mdns_sd::ScopedIp::to_ip_addr)
            .filter(|ip| ip.is_ipv4() && is_local_network(*ip))
            .collect();
        // Loopback only answers for a host on this same computer, so it goes last.
        ips.sort_by_key(|ip| (ip.is_loopback(), *ip));
        let routes: Vec<String> = ips
            .into_iter()
            .map(|ip| SocketAddr::new(ip, service.port).to_string())
            .collect();
        if routes.is_empty() {
            continue;
        }
        found.retain(|f| f.name != name);
        found.push(Found { name, routes });
    }
    let _ = mdns.shutdown();
    found.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(found)
}

/// How long `relay:` routes wait for a direct route to answer before they start too (0091).
pub const RELAY_HEAD_START: Duration = Duration::from_millis(200);

/// A TLS connection to a host's pinned certificate: the route it went over, the stream, and the
/// certificate's fingerprint.
pub type Opened = (String, TlsStream<crate::relay::Stream>, String);

/// Opens TLS to the first of `routes` that presents a certificate `pin` accepts (0091): the direct
/// ones (LAN, Tailscale, any the user added) at once, `relay:` ones [`RELAY_HEAD_START`] later, or
/// as soon as every direct one failed. With `in_order`, the user's order: each route starts
/// [`RELAY_HEAD_START`] after the one above it, or as soon as those above it failed. Only routes
/// that [`may_answer`] from this computer's networks hold the next ones back, so away from home
/// the relay starts at once (PLX-1553). Nothing is sent over any of them before its certificate
/// checks out, and the others are dropped once one does. When a `relay:` route waits for others,
/// the relay's connection opens from the start, and that route sends its first request over it
/// ([`crate::relay::warm`], PLX-1549).
///
/// # Errors
///
/// The last route's error when none answered with the pinned certificate.
pub async fn race(routes: &[String], in_order: bool, pin: &Pin) -> Result<Opened, Error> {
    let opened = race_by(routes, in_order, |route| async move {
        open_pinned(&route, pin).await
    });
    let (route, (tls, fingerprint)) = opened.await?;
    Ok((route, tls, fingerprint))
}

/// [`race`], opening each route with `open`.
async fn race_by<T, F, Opening>(
    routes: &[String],
    in_order: bool,
    open: F,
) -> Result<(String, T), Error>
where
    F: Fn(String) -> Opening,
    Opening: Future<Output = Result<T, Error>>,
{
    let holds = answers_here();
    let racing = first(routes, in_order, &holds, open);
    if relay_waits(routes, in_order, &holds) {
        crate::relay::warm::ahead(racing).await
    } else {
        racing.await
    }
}

/// Whether a route [`may_answer`] from this computer's networks. Without them, every route may
/// answer, as before PLX-1553.
fn answers_here() -> impl Fn(&str) -> bool {
    let networks = own_networks();
    move |route: &str| {
        networks
            .as_deref()
            .is_none_or(|networks| may_answer(route, networks))
    }
}

/// An address one of this computer's interfaces holds, and its netmask.
type Network = (IpAddr, IpAddr);

/// The networks of this computer's interfaces that are up and running, or `None` when it can't
/// tell.
#[cfg(unix)]
fn own_networks() -> Option<Vec<Network>> {
    use nix::net::if_::InterfaceFlags;
    let ip = |address: &nix::sys::socket::SockaddrStorage| {
        address
            .as_sockaddr_in()
            .map(|v4| IpAddr::V4(v4.ip()))
            .or_else(|| address.as_sockaddr_in6().map(|v6| IpAddr::V6(v6.ip())))
    };
    let up = InterfaceFlags::IFF_UP | InterfaceFlags::IFF_RUNNING;
    let interfaces = nix::ifaddrs::getifaddrs().ok()?;
    Some(
        interfaces
            .filter(|interface| interface.flags.contains(up))
            .filter_map(|interface| Some((ip(&interface.address?)?, ip(&interface.netmask?)?)))
            .collect(),
    )
}

/// Windows reads no interfaces here, so every route there may answer.
#[cfg(not(unix))]
fn own_networks() -> Option<Vec<Network>> {
    None
}

/// Whether `route` may answer from a computer on `networks`, so it gets a head start: a host name,
/// a public or loopback address, a private or link-local one on one of `networks`, or a Tailscale
/// one while this computer has a Tailscale address too, since Tailscale's interface holds only its
/// own address. A home LAN address seen from elsewhere is none of these.
fn may_answer(route: &str, networks: &[Network]) -> bool {
    let Ok(address) = with_port(route).parse::<SocketAddr>() else {
        return true;
    };
    let ip = address.ip().to_canonical();
    if !is_local_network(ip) || ip.is_loopback() {
        return true;
    }
    // Carrier-grade NAT, 100.64.0.0/10, where Tailscale's addresses are.
    let tailnet = |ip: IpAddr| match ip {
        IpAddr::V4(v4) => v4.octets()[0] == 100 && v4.octets()[1] & 0xc0 == 64,
        IpAddr::V6(_) => false,
    };
    networks.iter().any(|&(own, mask)| {
        let same = match (ip, own, mask) {
            (IpAddr::V4(ip), IpAddr::V4(own), IpAddr::V4(mask)) => {
                (u32::from(ip) ^ u32::from(own)) & u32::from(mask) == 0
            }
            (IpAddr::V6(ip), IpAddr::V6(own), IpAddr::V6(mask)) => {
                (u128::from(ip) ^ u128::from(own)) & u128::from(mask) == 0
            }
            _ => false,
        };
        same || (tailnet(ip) && tailnet(own))
    })
}

/// Whether [`race`] starts a `relay:` route in `routes` after routes that `holds` had a head start.
fn relay_waits(routes: &[String], in_order: bool, holds: impl Fn(&str) -> bool) -> bool {
    let relay = |route: &&String| route.starts_with(RELAY_ROUTE);
    // The routes that start before the first relay one: in order, those above it, or else every
    // direct one.
    let mut ahead = routes
        .iter()
        .take_while(|route| !in_order || !relay(route))
        .filter(|route| !relay(route));
    routes.iter().any(|route| relay(&route)) && ahead.any(|route| holds(route))
}

/// The first of `routes` that `open` opens, in [`race`]'s order, with the route. A group of routes
/// holds the next one back only when one of its routes `holds`.
async fn first<T, F, Opening>(
    routes: &[String],
    in_order: bool,
    holds: impl Fn(&str) -> bool,
    open: F,
) -> Result<(String, T), Error>
where
    F: Fn(String) -> Opening,
    Opening: Future<Output = Result<T, Error>>,
{
    use futures_util::stream::FuturesUnordered;
    let attempt = |route: String| {
        let opening = open(route.clone());
        async move {
            let opening = async {
                let opened = tokio::time::timeout(REQUEST_TIMEOUT, opening).await;
                opened.map_err(|_| timed_out(&route))?
            };
            let opened = crate::attempt::on_route(&route, opening).await;
            (route, opened)
        }
    };
    // The routes that start together, each group after the one before it.
    let mut groups: VecDeque<Vec<String>> = if in_order {
        routes.iter().map(|route| vec![route.clone()]).collect()
    } else {
        let (relayed, direct): (Vec<String>, Vec<String>) = routes
            .iter()
            .cloned()
            .partition(|route| route.starts_with(RELAY_ROUTE));
        [direct, relayed]
            .into_iter()
            .filter(|group| !group.is_empty())
            .collect()
    };
    // When the group after `group` starts: after its head start, or at once when none of it holds.
    let next_at = |group: &[String]| {
        let wait = if group.iter().any(|route| holds(route)) {
            RELAY_HEAD_START
        } else {
            Duration::ZERO
        };
        tokio::time::Instant::now() + wait
    };
    let mut running = FuturesUnordered::new();
    let head_start = tokio::time::sleep(Duration::ZERO);
    tokio::pin!(head_start);
    let mut last = Error::Protocol("no routes".to_owned());
    loop {
        if running.is_empty() {
            let Some(group) = groups.pop_front() else {
                return Err(last);
            };
            head_start.as_mut().reset(next_at(&group));
            running.extend(group.into_iter().map(&attempt));
        }
        tokio::select! {
            () = &mut head_start, if !groups.is_empty() => {
                let group = groups.pop_front().unwrap_or_default();
                head_start.as_mut().reset(next_at(&group));
                running.extend(group.into_iter().map(&attempt));
            }
            Some((route, opened)) = running.next() => match opened {
                Ok(opened) => return Ok((route, opened)),
                Err(error) => last = error,
            },
        }
    }
}

/// The first of `routes` that presents the certificate `pin` accepts, raced as [`race`] does and
/// sent nothing: what `plxd dial --probe` answers, for the app's re-checks of the direct routes
/// while it's on the relay (0091).
///
/// # Errors
///
/// As [`race`]'s.
pub async fn probe(routes: &[String], in_order: bool, pin: &Pin) -> Result<String, Error> {
    race(routes, in_order, pin).await.map(|(route, ..)| route)
}

/// Negotiated only on the pinned WebSocket, never on the outer relay connection.
pub(crate) const DIRECT_HEADER: &str = "x-parallax-direct";

/// The direct transport both ends must speak. Version 1 had no path through a TURN server (0118),
/// and a session with it stays on the relay.
pub(crate) const DIRECT_VERSION: &str = "2";

/// Both the calling dial and plxd can opt out. An unreadable setting is a refusal.
pub(crate) fn direct_enabled(data_dir: &Path) -> bool {
    std::env::var_os("PLXD_DISABLE_DIRECT").is_none()
        && matches!(fs::symlink_metadata(data_dir.join("disable-direct")), Err(e) if e.kind() == io::ErrorKind::NotFound)
}

fn wants_direct(route: &str) -> bool {
    crate::local_dial::current().is_some_and(|scope| scope.wants_direct(route))
}

type Socket = WebSocketStream<TlsStream<crate::relay::Stream>>;

/// A host's `/ws`, opened, and the route it went over.
pub struct Dialed {
    /// The WebSocket.
    pub socket: Socket,
    /// Both endpoints agreed to try a direct path inside this pinned session.
    pub(crate) direct: bool,
    /// The route that answered first.
    pub route: String,
}

impl std::fmt::Debug for Dialed {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Dialed")
            .field("route", &self.route)
            .finish_non_exhaustive()
    }
}

/// The lines `plxd dial` sends, each one message, read ahead of the connection: the ones already
/// waiting when the upgrade goes out can go behind it (PLX-1483).
#[derive(Debug)]
pub struct Input<I> {
    lines: tokio::io::Lines<tokio::io::BufReader<I>>,
    /// Read and not sent yet, oldest first.
    ahead: VecDeque<String>,
    /// A failed read, for [`Input::next`] to answer with after `ahead`.
    failed: Option<io::Error>,
}

impl<I: AsyncRead + Unpin> Input<I> {
    /// Reads `input`'s lines.
    pub fn new(input: I) -> Self {
        Self::with_waiting(input, Vec::new())
    }

    /// Reads `waiting`, lines read already elsewhere, and then `input`'s lines.
    pub fn with_waiting(input: I, waiting: Vec<String>) -> Self {
        Input {
            lines: tokio::io::BufReader::new(input).lines(),
            ahead: waiting.into(),
            failed: None,
        }
    }

    /// Takes the lines that are there now, to send them on: what a plxd that dials for
    /// `plxd dial` starts its [`Input::with_waiting`] with (PLX-1585).
    pub fn take_waiting(&mut self) -> Vec<String> {
        self.fill();
        self.ahead.drain(..).collect()
    }

    /// Takes the lines that are there now, without waiting, until it holds an upgrade's worth. The
    /// first call starts the read, so a later one finds what came since.
    pub fn fill(&mut self) {
        use futures_util::FutureExt as _;
        // A line counts its newline, so empty ones reach the limit too.
        let held =
            |ahead: &VecDeque<String>| ahead.iter().map(|line| line.len() + 1).sum::<usize>();
        while self.failed.is_none() && held(&self.ahead) < MAX_EARLY_FRAMES {
            // `next_line` is cancellation safe: a line that isn't whole yet stays in `lines`.
            match self.lines.next_line().now_or_never() {
                Some(Ok(Some(line))) => self.ahead.push_back(line),
                Some(Err(error)) => self.failed = Some(error),
                // Nothing more yet, or the end, which the next read finds again.
                Some(Ok(None)) | None => break,
            }
        }
    }

    /// The lines waiting now as the text frames a client sends, as many from the first as fit
    /// [`MAX_EARLY_FRAMES`], and how many lines that is. They stay here until [`Input::sent`].
    fn early(&mut self) -> (Vec<u8>, usize) {
        self.fill();
        let mut frames = Vec::new();
        let mut lines = 0;
        for line in &self.ahead {
            let mut frame = Vec::new();
            // As `bridge` does, an empty line is no message.
            if !line.trim().is_empty() {
                text_frame(line, &mut frame);
            }
            if frames.len() + frame.len() > MAX_EARLY_FRAMES {
                break;
            }
            frames.append(&mut frame);
            lines += 1;
        }
        (frames, lines)
    }

    /// The lines waiting now that may go as 0-RTT early data, as [`Input::early`] gives them: those
    /// from the first that [`EarlyGate`] admits (PLX-1585). The rest go after the 101.
    fn zero_rtt(&mut self) -> (Vec<u8>, usize) {
        self.fill();
        let mut gate = EarlyGate::default();
        let mut frames = Vec::new();
        let mut lines = 0;
        for line in &self.ahead {
            let mut frame = Vec::new();
            if !line.trim().is_empty() {
                if !gate.admits(line) {
                    break;
                }
                text_frame(line, &mut frame);
            }
            if frames.len() + frame.len() > MAX_EARLY_FRAMES {
                break;
            }
            frames.append(&mut frame);
            lines += 1;
        }
        (frames, lines)
    }

    /// Forgets the first `lines` lines: they went behind an upgrade the host accepted.
    fn sent(&mut self, lines: usize) {
        self.ahead.drain(..lines);
    }

    /// The next line, or `None` at the end of the input.
    ///
    /// # Errors
    ///
    /// The input's.
    pub async fn next(&mut self) -> io::Result<Option<String>> {
        if let Some(line) = self.ahead.pop_front() {
            return Ok(Some(line));
        }
        match self.failed.take() {
            Some(error) => Err(error),
            None => self.lines.next_line().await,
        }
    }
}

/// Which messages may go, and run, as 0-RTT early data, which a captured `ClientHello` could carry
/// again (PLX-1585): `initialize` and the first `events/subscribe`, both reads in plxd's own list
/// (`methods/read_only.rs`). A ticket is taken on first use, so a replay gets no early data, and
/// anything else waits for the handshake anyway.
#[derive(Debug, Default)]
pub struct EarlyGate {
    subscribed: bool,
}

impl EarlyGate {
    /// Whether the JSON-RPC `message` may run on early data, counting it.
    pub fn admits(&mut self, message: &str) -> bool {
        use parallax_protocol::methods::{EventsSubscribe, Initialize, RequestMethod as _};
        #[derive(Deserialize)]
        struct Called {
            method: Option<String>,
        }
        let method = serde_json::from_str::<Called>(message)
            .ok()
            .and_then(|called| called.method);
        match method.as_deref() {
            Some(Initialize::NAME) => true,
            Some(EventsSubscribe::NAME) if !self.subscribed => {
                self.subscribed = true;
                true
            }
            _ => false,
        }
    }
}

/// Appends `line` to `out` as the masked text frame a WebSocket client sends.
fn text_frame(line: &str, out: &mut Vec<u8>) {
    use tokio_tungstenite::tungstenite::protocol::frame::Frame;
    use tokio_tungstenite::tungstenite::protocol::frame::coding::{Data, OpCode};
    let mut frame = Frame::message(line.to_owned(), OpCode::Data(Data::Text), true);
    let mut mask = [0; 4];
    getrandom::fill(&mut mask).expect("the OS's random numbers");
    frame.header_mut().mask = Some(mask);
    frame.format(out).expect("a write to memory");
}

/// Opens the host with `fingerprint`'s `/ws` over the first of `routes` to present its
/// certificate ([`race`]).
///
/// # Errors
///
/// [`Error::Refused`] without a credential or with a revoked one, or the last route's error.
pub async fn dial(routes: &[String], fingerprint: &str, data_dir: &Path) -> Result<Dialed, Error> {
    let mut none = Input::new(tokio::io::empty());
    dial_with_input(routes, fingerprint, data_dir, &mut none).await
}

/// [`dial`], and the lines already waiting on `input` go behind the upgrade when the host keeps
/// them ([`EARLY_WS`]), so they wait for no answer. [`bridge`] sends the rest.
///
/// # Errors
///
/// As [`dial`]'s.
pub async fn dial_with_input<I: AsyncRead + Unpin>(
    routes: &[String],
    fingerprint: &str,
    data_dir: &Path,
    input: &mut Input<I>,
) -> Result<Dialed, Error> {
    let pin = Pin::Fingerprint(fingerprint.to_owned());
    dial_pinned(routes, false, &pin, fingerprint, data_dir, input).await
}

/// Opens the `account:` host `host_id`'s `/ws` as [`dial`] does, accepting only a certificate
/// whose key's JWK thumbprint is `host_id` (0091), with the session [`sign_in`] or
/// [`pair_account`] saved. `in_order` is [`race`]'s.
///
/// # Errors
///
/// As [`dial`]'s.
pub async fn dial_account(
    routes: &[String],
    in_order: bool,
    host_id: &str,
    data_dir: &Path,
) -> Result<Dialed, Error> {
    let mut none = Input::new(tokio::io::empty());
    dial_account_with_input(routes, in_order, host_id, data_dir, &mut none).await
}

/// [`dial_account`], with `input` as [`dial_with_input`] takes it.
///
/// # Errors
///
/// As [`dial`]'s.
pub async fn dial_account_with_input<I: AsyncRead + Unpin>(
    routes: &[String],
    in_order: bool,
    host_id: &str,
    data_dir: &Path,
    input: &mut Input<I>,
) -> Result<Dialed, Error> {
    if !is_host_id(host_id) {
        return Err(Error::Protocol(format!("{host_id} isn't a relay id")));
    }
    let pin = Pin::HostId(host_id.to_owned());
    dial_pinned(routes, in_order, &pin, host_id, data_dir, input).await
}

async fn dial_pinned<I: AsyncRead + Unpin>(
    routes: &[String],
    in_order: bool,
    pin: &Pin,
    saved_as: &str,
    data_dir: &Path,
    input: &mut Input<I>,
) -> Result<Dialed, Error> {
    // Starts the read, so what the app wrote as it started `plxd dial` is there by the upgrade.
    input.fill();
    let credential: Credential = match fs::read(credential_path(data_dir, saved_as)) {
        Ok(bytes) => json(&bytes)?,
        Err(error) if error.kind() == io::ErrorKind::NotFound => return Err(Error::Refused),
        Err(error) => return Err(error.into()),
    };
    let key = BASE64URL_NOPAD
        .decode(credential.key.as_bytes())
        .ok()
        .and_then(|pkcs8| DpopKey::from_pkcs8(&pkcs8))
        .ok_or_else(|| Error::Protocol("the saved DPoP key is damaged".to_owned()))?;
    let token = credential.token.as_str();
    let (frames, lines) = input.zero_rtt();
    let early = EarlyUpgrade {
        token,
        key: &key,
        frames: &frames,
        lines,
    };
    let early = &early;
    let offered = ticket_route(routes, in_order, answers_here());
    let opened = race_by(routes, in_order, |route| async move {
        let offers = offered == Some(route.as_str());
        open_dial(&route, pin, early, offers).await
    });
    let (route, (tls, sent)) = opened.await?;
    let answered = async {
        if let Some(sent) = sent {
            return Ok((read_upgrade(tls, &sent.accept).await?, sent.lines));
        }
        // Only this handshake's answer says the host keeps them. Any other host drops what it
        // read of them with the request, so it gets none.
        let (early, lines) = if tls.get_ref().1.alpn_protocol() == Some(EARLY_WS) {
            input.early()
        } else {
            (Vec::new(), 0)
        };
        crate::connect_timing::mark("ws_upgrade_start");
        Ok((upgrade(&route, tls, token, &key, &early).await?, lines))
    };
    let (socket, accepted) = match tokio::time::timeout(REQUEST_TIMEOUT, answered)
        .await
        .map_err(|_| timed_out(&route))?
    {
        // A host from before 0091 takes only a ticket, and says whether the session still works.
        // A refused upgrade's frames were dropped unread, so their lines stay in `input`.
        Err(Error::Refused) => {
            let ticketed = tokio::time::timeout(REQUEST_TIMEOUT, dial_at(&route, pin, token, &key));
            (ticketed.await.map_err(|_| timed_out(&route))??, false)
        }
        other => {
            let (socket, lines) = other?;
            input.sent(lines);
            socket
        }
    };
    crate::connect_timing::mark("ws_upgrade_ready");
    let direct = accepted && matches!(pin, Pin::HostId(_)) && wants_direct(&route);
    Ok(Dialed {
        socket,
        direct,
        route,
    })
}

/// Opens `/ws` over `tls` with the session `token` and a `DPoP` proof on the upgrade (0091).
/// `early` is frames to send behind the request, in the same TLS record, to a host that keeps
/// them ([`EARLY_WS`]): its WebSocket reads them once it accepted the upgrade, and a refusal drops
/// them unread.
async fn upgrade(
    route: &str,
    mut tls: TlsStream<crate::relay::Stream>,
    token: &str,
    key: &DpopKey,
    early: &[u8],
) -> Result<(Socket, bool), Error> {
    let (flight, accept) = upgrade_request(route, token, key, early)?;
    tls.write_all(&flight).await?;
    tls.flush().await?;
    read_upgrade(tls, &accept).await
}

/// The `/ws` upgrade request to `route` with the session `token` and a `DPoP` proof by `key`, with
/// `early` behind it, and the `Sec-WebSocket-Accept` its 101 must carry.
fn upgrade_request(
    route: &str,
    token: &str,
    key: &DpopKey,
    early: &[u8],
) -> Result<(Vec<u8>, String), Error> {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest as _;
    use tokio_tungstenite::tungstenite::handshake::client::generate_request;
    use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
    let bad = |e: &dyn std::fmt::Display| Error::Protocol(format!("the WebSocket failed: {e}"));
    let mut request = format!("wss://{}/ws", with_port(route))
        .into_client_request()
        .map_err(|e| bad(&e))?;
    let proof = key.proof("GET", &url(route, "/ws"), Some(token));
    let headers = request.headers_mut();
    for (name, value) in [("authorization", format!("DPoP {token}")), ("dpop", proof)] {
        headers.insert(name, value.parse().map_err(|_| bad(&"a bad header"))?);
    }
    if wants_direct(route) {
        headers.insert(
            DIRECT_HEADER,
            DIRECT_VERSION.parse().expect("static header"),
        );
    }
    if let Some(trace) = crate::attempt::trace() {
        headers.insert(crate::attempt::HEADER, trace.parse().expect("hex"));
    }
    let (mut flight, nonce) = generate_request(request).map_err(|e| bad(&e))?;
    flight.extend_from_slice(early);
    Ok((flight, derive_accept_key(nonce.as_bytes())))
}

/// Reads the answer to an upgrade request sent over `tls`, and opens the WebSocket on a 101 that
/// carries `accept`.
async fn read_upgrade(
    mut tls: TlsStream<crate::relay::Stream>,
    accept: &str,
) -> Result<(Socket, bool), Error> {
    use tokio_tungstenite::tungstenite::protocol::Role;
    let bad = |e: &dyn std::fmt::Display| Error::Protocol(format!("the WebSocket failed: {e}"));
    let mut answer = Vec::new();
    let mut chunk = [0; 1024];
    let (length, direct) = loop {
        let read = tls.read(&mut chunk).await?;
        if read == 0 {
            return Err(bad(&"the host closed the connection"));
        }
        answer.extend_from_slice(&chunk[..read]);
        let mut headers = [httparse::EMPTY_HEADER; 32];
        let mut response = httparse::Response::new(&mut headers);
        match response.parse(&answer) {
            Ok(httparse::Status::Complete(length)) => {
                let accepted = response.headers.iter().any(|header| {
                    header.name.eq_ignore_ascii_case("sec-websocket-accept")
                        && header.value == accept.as_bytes()
                });
                match response.code {
                    Some(101) if accepted => {
                        let direct = response.headers.iter().any(|header| {
                            header.name.eq_ignore_ascii_case(DIRECT_HEADER)
                                && header.value == DIRECT_VERSION.as_bytes()
                        });
                        break (length, direct);
                    }
                    Some(401) => return Err(Error::Refused),
                    Some(101) => return Err(bad(&"a wrong Sec-WebSocket-Accept")),
                    status => return Err(bad(&format!("HTTP error: {}", status.unwrap_or(0)))),
                }
            }
            Ok(httparse::Status::Partial) if answer.len() < 16 * 1024 => {}
            _ => return Err(bad(&"an answer that isn't HTTP")),
        }
    };
    // What came behind the answer is the socket's first frames.
    let rest = answer.split_off(length);
    let config = Some(websocket_config());
    Ok((
        WebSocketStream::from_partially_read(tls, rest, Role::Client, config).await,
        direct,
    ))
}

async fn dial_at(
    route: &str,
    pin: &Pin,
    token: &str,
    key: &DpopKey,
) -> Result<WebSocketStream<TlsStream<crate::relay::Stream>>, Error> {
    let path = "/api/auth/websocket-ticket";
    let proof = key.proof("POST", &url(route, path), Some(token));
    let authorization = format!("DPoP {token}");
    let headers = [
        ("Authorization", authorization.as_str()),
        ("DPoP", proof.as_str()),
    ];
    let (status, body) = request(route, pin, "POST", path, &headers, None).await?;
    let ticket = answered(path, status, &body)?;
    let Some(ticket) = ticket["ticket"].as_str() else {
        return Err(Error::Protocol(format!("{path} answered without a ticket")));
    };
    let (tls, _) = open_pinned(route, pin).await?;
    let address = format!("wss://{}/ws?wsTicket={}", with_port(route), ticket);
    let (socket, _) =
        tokio_tungstenite::client_async_with_config(address, tls, Some(websocket_config()))
            .await
            .map_err(|e| match e {
                tokio_tungstenite::tungstenite::Error::Http(response)
                    if response.status() == 401 =>
                {
                    Error::Refused
                }
                other => Error::Protocol(format!("the WebSocket failed: {other}")),
            })?;
    Ok(socket)
}

/// Why a computer gave this plxd no session at `/api/auth/peer` (0101).
#[derive(Debug)]
pub enum PeerRefusal {
    /// It said no, and will until its user changes something: its words.
    ForGood(String),
    /// It couldn't be asked.
    Failed(Error),
}

/// A session on the computer with relay id `host_id`, over `stream`, from `POST /api/auth/peer`
/// with a `DPoP` proof by `key`, this computer's host key, named `name` (0101). TLS is pinned to
/// `host_id` before the proof goes out.
///
/// # Errors
///
/// [`PeerRefusal`].
pub async fn peer_session(
    stream: crate::relay::Stream,
    host_id: &str,
    key: &DpopKey,
    name: &str,
) -> Result<String, PeerRefusal> {
    let route = format!("{RELAY_ROUTE}{host_id}");
    let pin = Pin::HostId(host_id.to_owned());
    let (tls, _) = tls_over(stream, &pin).await.map_err(PeerRefusal::Failed)?;
    let path = "/api/auth/peer";
    let proof = key.proof("POST", &url(&route, path), None);
    let body = json!({ "clientLabel": name });
    let headers = [("DPoP", proof.as_str())];
    let (status, answer) = send(tls, &route, None, "POST", path, &headers, Some(&body))
        .await
        .map_err(PeerRefusal::Failed)?;
    let answer = json::<serde_json::Value>(&answer).map_err(PeerRefusal::Failed)?;
    match (status, answer["accessToken"].as_str()) {
        (200, Some(token)) => Ok(token.to_owned()),
        (403, _) => Err(PeerRefusal::ForGood(
            answer["error_description"]
                .as_str()
                .unwrap_or("it refused this computer")
                .to_owned(),
        )),
        _ => Err(PeerRefusal::Failed(Error::Protocol(format!(
            "{path} answered {status}: {}",
            answer["error_description"]
                .as_str()
                .or_else(|| answer["error"].as_str())
                .unwrap_or("no reason")
        )))),
    }
}

/// The WebSocket `/ws` of the computer with relay id `host_id`, over `stream`, with the session
/// `token` and a proof by `key`, and TLS pinned to `host_id` (0101).
///
/// # Errors
///
/// [`Error::Refused`] when it no longer takes the session, [`Error::WrongHost`] when another key
/// answers, or the network's error.
pub async fn peer_socket(
    stream: crate::relay::Stream,
    host_id: &str,
    token: &str,
    key: &DpopKey,
) -> Result<WebSocketStream<TlsStream<crate::relay::Stream>>, Error> {
    let route = format!("{RELAY_ROUTE}{host_id}");
    let (tls, _) = tls_over(stream, &Pin::HostId(host_id.to_owned())).await?;
    upgrade(&route, tls, token, key, &[])
        .await
        .map(|(socket, _)| socket)
}

/// Joins `socket` to `plxd dial`'s stdio: each line of `input` goes as a text frame, and each
/// frame comes out as a line. The end of `input` closes the socket; it's over when the host
/// closes it.
///
/// # Errors
///
/// The streams' errors.
pub async fn bridge<S, I, O>(socket: S, mut input: Input<I>, mut output: O) -> io::Result<()>
where
    S: Stream<Item = Result<Message, tungstenite::Error>>
        + Sink<Message, Error = tungstenite::Error>
        + Unpin,
    I: AsyncRead + Unpin,
    O: AsyncWrite + Unpin,
{
    let (mut sink, mut frames) = socket.split();
    let outgoing = async {
        while let Some(line) = input.next().await? {
            if line.trim().is_empty() {
                continue;
            }
            sink.send(Message::text(line))
                .await
                .map_err(io::Error::other)?;
        }
        let _ = sink.close().await;
        Ok::<_, io::Error>(())
    };
    let incoming = async {
        let mut first = true;
        while let Some(frame) = frames.next().await {
            match frame.map_err(io::Error::other)? {
                Message::Text(text) => {
                    if first {
                        crate::connect_timing::mark("first_frame");
                        first = false;
                    }
                    output.write_all(text.as_bytes()).await?;
                    output.write_all(b"\n").await?;
                    output.flush().await?;
                }
                Message::Close(_) => break,
                _ => {}
            }
        }
        Ok::<_, io::Error>(())
    };
    tokio::pin!(outgoing, incoming);
    let mut sending = true;
    loop {
        tokio::select! {
            done = &mut incoming => return done,
            done = &mut outgoing, if sending => {
                sending = false;
                done?;
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_challenge_is_signed_with_the_key_the_relay_id_names() {
        let key = DpopKey::generate();
        let signed = sign_challenge(&key, "a challenge");
        let opened = |challenge: &str| {
            let message = relay_id_message(challenge);
            signer_of(&signed.x, &signed.y, &signed.signature, &message)
        };
        assert_eq!(opened("a challenge"), Ok(key.thumbprint()));
        assert!(opened("another").is_err());
    }

    #[test]
    fn a_long_report_goes_in_parts_the_relay_takes_and_loses_nothing() {
        let id = |n: u32| thumbprint(&n.to_string(), "y");
        let (keys, hosts) = (0..200, 200..400);
        let all = Report {
            at: 1_000,
            proof: Some(AccountProof {
                id_token: "t".repeat(1_600),
                device: Some(id(1)),
                computer: Some(id(2)),
            }),
            ask: Some(Ask {
                id: id(3),
                to: Some((0..9).map(id).collect()),
            }),
            answers: (0..64).map(id).collect(),
            approval: true,
            removed: keys.clone().map(id).collect(),
            read_only: keys.clone().map(id).collect(),
            browsers: keys.map(id).collect(),
            hosts: hosts.map(|n| (id(n), 1)).collect(),
            ..Report::default()
        };
        let key = DpopKey::generate();
        let parts = all.clone().into_parts();
        let of = u32::try_from(parts.len()).unwrap();
        let mut heard = Report::default();
        for (part, number) in parts.iter().zip(1..) {
            let (signer, opened) =
                open_report(&signed_report(&key, "user_1", part), "user_1", 1_000).unwrap();
            assert_eq!((&signer, &opened), (&key.thumbprint(), part));
            assert_eq!((opened.part, opened.of), (number, of));
            assert_eq!(opened.answers, all.answers);
            assert_eq!(opened.proof.is_some(), number == 1);
            assert_eq!(opened.ask.is_some(), number == 1);
            heard.removed.extend(opened.removed);
            heard.read_only.extend(opened.read_only);
            heard.browsers.extend(opened.browsers);
            heard.hosts.extend(opened.hosts);
        }
        assert_eq!(heard.removed, all.removed);
        assert_eq!(heard.read_only, all.read_only);
        assert_eq!(heard.browsers, all.browsers);
        assert_eq!(heard.hosts, all.hosts);
    }

    /// Only the leading `initialize` and first `events/subscribe` go as 0-RTT early data, and the
    /// lines after them wait for the 101 (PLX-1585).
    #[tokio::test]
    async fn only_initialize_and_the_first_subscribe_go_as_early_data() {
        let call = |id: u32, method: &str| {
            format!(r#"{{"jsonrpc":"2.0","id":{id},"method":"{method}","params":{{}}}}"#)
        };
        let lines = [
            call(1, "initialize"),
            call(2, "events/subscribe"),
            call(3, "events/subscribe"),
            call(4, "thread/list"),
        ];
        let waiting = lines.join("\n") + "\n";
        let mut input = Input::new(waiting.as_bytes());
        let (frames, sent) = input.zero_rtt();
        assert_eq!(sent, 2);
        let mut expected = Vec::new();
        for line in &lines[..2] {
            let mut frame = Vec::new();
            text_frame(line, &mut frame);
            // Masks differ, so compare sizes: the same two frames.
            expected.extend(frame);
        }
        assert_eq!(frames.len(), expected.len());
        input.sent(sent);
        assert_eq!(input.next().await.unwrap(), Some(lines[2].clone()));

        let mut gate = EarlyGate::default();
        assert!(!gate.admits(&call(1, "host/settings/set")));
        assert!(!gate.admits("not json"));
    }

    /// The apps and the `plx` package check the same three.
    #[test]
    fn a_proofs_nonce_names_the_device_and_the_computer() {
        let device = Some("NzbLsXh8uDCcd-6MNwXF4W_7noWXFZAfHkxZsRGC9Xs");
        let computer = Some("kZ3Ua8Qe0pX5y6mN9bR2tLwVc4jH7sD1fG8oI3uE5nA");
        assert_eq!(
            [
                proof_nonce(device, computer),
                proof_nonce(device, None),
                proof_nonce(None, computer),
            ],
            [
                "ZtP8US5LgvCw5SoTSNLbGiURpn2Cj5wbPF6c4vrfEYw",
                "kDuZ5N1-YZZr0xLW21MSyhMU2UT3xzjMgup9rEnFZ8Y",
                "c8tGANvDw1FAVQTG6oPtj4KKdhx6VOLcSsrlvUMuzBk",
            ]
        );
    }

    #[test]
    fn a_new_device_key_deletes_only_what_the_old_one_held() {
        let dir = tempfile::tempdir().unwrap();
        let old = device_key(dir.path()).unwrap();
        let host = "a".repeat(43);
        save_credential(dir.path(), &host, "account session", &old).unwrap();
        save_credential(dir.path(), "lan", "paired session", &DpopKey::generate()).unwrap();
        let waiting = committed_path(dir.path(), &host);
        let counted = requests_path(dir.path(), &host);
        fs::write(&waiting, "{}").unwrap();
        fs::write(&counted, "[1]").unwrap();

        let new = new_device_key(dir.path()).unwrap();

        assert_ne!(new.thumbprint(), old.thumbprint());
        assert_eq!(
            device_key(dir.path()).unwrap().thumbprint(),
            new.thumbprint()
        );
        assert!(!credential_path(dir.path(), &host).exists(), "its session");
        assert!(!waiting.exists(), "its request's value");
        assert!(
            credential_path(dir.path(), "lan").exists(),
            "another key's session"
        );
        assert_eq!(fs::read(&counted).unwrap(), b"[1]", "the count of requests");
    }

    #[test]
    fn the_push_key_is_made_once_and_owner_only() {
        let dir = tempfile::tempdir().unwrap();
        let key = push_key(dir.path()).unwrap();
        assert_eq!(push_key(dir.path()).unwrap(), key);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt as _;
            let mode = fs::metadata(dir.path().join("relay-push-key"))
                .unwrap()
                .permissions()
                .mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }

    /// How a stand-in host answers a connection's request.
    #[derive(Clone, Copy)]
    enum Answer {
        /// 401, as a host refusing a `/ws` upgrade.
        Refuse,
        /// A WebSocket ticket.
        Ticket,
        /// 101, then it reads this many text frames.
        Accept(usize),
    }

    /// What a stand-in host had read behind the request before it answered, and the frames it
    /// then read.
    type Seen = (Vec<u8>, Vec<String>);

    /// A stand-in host with `key` on a loopback port, answering one connection per `answers`. One
    /// that doesn't keep `early` bytes has no ALPN list and drops what it read behind a request,
    /// as every plxd before PLX-1483 does.
    async fn stand_in(
        key: &HostKey,
        early: bool,
        answers: &[Answer],
    ) -> (String, tokio::task::JoinHandle<Vec<Seen>>) {
        use tokio_tungstenite::tungstenite::handshake::derive_accept_key;
        use tokio_tungstenite::tungstenite::protocol::Role;
        let mut config = (*key.server_config().unwrap()).clone();
        if !early {
            config.alpn_protocols.clear();
        }
        let acceptor = tokio_rustls::TlsAcceptor::from(Arc::new(config));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let route = listener.local_addr().unwrap().to_string();
        let answers = answers.to_vec();
        let served = tokio::spawn(async move {
            let mut seen = Vec::new();
            for answer in answers {
                let (tcp, _) = listener.accept().await.unwrap();
                let mut tls = acceptor.accept(tcp).await.unwrap();
                let (mut read, mut chunk) = (Vec::new(), [0; 16 * 1024]);
                let head = loop {
                    let n = tls.read(&mut chunk).await.unwrap();
                    assert!(n > 0, "the client closed before its request");
                    read.extend_from_slice(&chunk[..n]);
                    if let Some(at) = read.windows(4).position(|four| four == b"\r\n\r\n") {
                        break at + 4;
                    }
                };
                let behind = read.split_off(head);
                let head = String::from_utf8(read).unwrap();
                let json = |status: &str, body: &str| {
                    format!(
                        "HTTP/1.1 {status}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                        body.len()
                    )
                };
                let mut frames = Vec::new();
                match answer {
                    Answer::Refuse => {
                        let refusal = json("401 Unauthorized", "{}");
                        tls.write_all(refusal.as_bytes()).await.unwrap();
                        tls.shutdown().await.unwrap();
                    }
                    Answer::Ticket => {
                        let ticket = json("200 OK", r#"{"ticket":"t","expiresIn":30}"#);
                        tls.write_all(ticket.as_bytes()).await.unwrap();
                        tls.shutdown().await.unwrap();
                    }
                    Answer::Accept(count) => {
                        let nonce = head
                            .lines()
                            .find_map(|line| line.strip_prefix("Sec-WebSocket-Key: "))
                            .unwrap();
                        let accept = derive_accept_key(nonce.as_bytes());
                        let switching = format!(
                            "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {accept}\r\n\r\n"
                        );
                        tls.write_all(switching.as_bytes()).await.unwrap();
                        let kept = if early { behind.clone() } else { Vec::new() };
                        let mut socket =
                            WebSocketStream::from_partially_read(tls, kept, Role::Server, None)
                                .await;
                        while frames.len() < count {
                            match socket.next().await {
                                Some(Ok(Message::Text(text))) => frames.push(text.to_string()),
                                Some(Ok(_)) => {}
                                other => panic!("the client's frames ended: {other:?}"),
                            }
                        }
                    }
                }
                seen.push((behind, frames));
            }
            seen
        });
        (route, served)
    }

    /// What the stand-in host saw, failing when it doesn't get its frames.
    async fn within(served: tokio::task::JoinHandle<Vec<Seen>>) -> Vec<Seen> {
        tokio::time::timeout(Duration::from_secs(10), served)
            .await
            .expect("the host got every line")
            .unwrap()
    }

    /// Two lines with an empty one between them.
    const WAITING: &[u8] = b"one\n\ntwo\n";

    /// Dials the stand-in host at `route` as `plxd dial` does, with `waiting` already on its input
    /// and the line `three` written once it's connected.
    async fn dial_with_lines(key: &HostKey, route: String, waiting: &[u8]) {
        let dir = tempfile::tempdir().unwrap();
        let pin = fingerprint(&key.certificate);
        save_credential(dir.path(), &pin, "token", &DpopKey::generate()).unwrap();
        let (mut app, stdin) = tokio::io::duplex(64 * 1024);
        app.write_all(waiting).await.unwrap();
        let mut input = Input::new(stdin);
        let dialed = dial_with_input(&[route], &pin, dir.path(), &mut input)
            .await
            .unwrap();
        app.write_all(b"three\n").await.unwrap();
        tokio::spawn(async move {
            let _app = app;
            bridge(dialed.socket, input, tokio::io::sink()).await
        });
    }

    #[tokio::test]
    async fn waiting_lines_go_behind_the_upgrade_only_to_a_host_that_keeps_them() {
        let dir = tempfile::tempdir().unwrap();
        let key = HostKey::load_or_create(&dir.path().join("key")).unwrap();
        let lines = ["one", "two", "three"].map(str::to_owned);

        // A host from before this, or rolled back to one: nothing goes before its 101, and every
        // line arrives after it.
        let (route, served) = stand_in(&key, false, &[Answer::Accept(3)]).await;
        dial_with_lines(&key, route, WAITING).await;
        let seen = within(served).await;
        assert!(seen[0].0.is_empty(), "sent behind the request: {seen:?}");
        assert_eq!(seen[0].1, lines);

        // A host that keeps them had the waiting lines before it answered, once and in order.
        let (route, served) = stand_in(&key, true, &[Answer::Accept(3)]).await;
        dial_with_lines(&key, route, WAITING).await;
        let seen = within(served).await;
        assert!(!seen[0].0.is_empty(), "nothing went behind the request");
        assert_eq!(seen[0].1, lines);
    }

    #[tokio::test]
    async fn lines_sent_behind_a_refused_upgrade_go_again_on_the_ticket_socket() {
        let dir = tempfile::tempdir().unwrap();
        let key = HostKey::load_or_create(&dir.path().join("key")).unwrap();
        let answers = [Answer::Refuse, Answer::Ticket, Answer::Accept(3)];
        let (route, served) = stand_in(&key, true, &answers).await;
        dial_with_lines(&key, route, WAITING).await;
        let seen = within(served).await;
        assert!(!seen[0].0.is_empty(), "nothing went behind the request");
        assert!(seen[2].0.is_empty(), "a ticket's socket has no early lines");
        assert_eq!(seen[2].1, ["one", "two", "three"]);
    }

    #[tokio::test]
    async fn lines_past_the_early_limit_wait_for_the_101_and_arrive_once_in_order() {
        let dir = tempfile::tempdir().unwrap();
        let key = HostKey::load_or_create(&dir.path().join("key")).unwrap();
        let long = "x".repeat(MAX_EARLY_FRAMES + 1024);
        let waiting = format!("a\n{long}\nb\n");
        let (route, served) = stand_in(&key, true, &[Answer::Accept(4)]).await;
        dial_with_lines(&key, route, waiting.as_bytes()).await;
        let seen = within(served).await;
        // Only `a` went behind the request: a masked one-byte text frame is 7 bytes.
        assert_eq!(seen[0].0.len(), 7);
        assert_eq!(seen[0].1, ["a", long.as_str(), "b", "three"]);
    }

    /// What ALPN protocol the listener's TLS picks for a client that offers `offered`.
    async fn picked(key: &HostKey, offered: &[&[u8]]) -> Option<Vec<u8>> {
        let (near, far) = tokio::io::duplex(64 * 1024);
        let acceptor = tokio_rustls::TlsAcceptor::from(key.server_config().unwrap());
        let served = tokio::spawn(async move { acceptor.accept(far).await.map(drop) });
        let provider = provider();
        let verifier = Pinned {
            pin: Pin::Any,
            seen: Arc::default(),
            algorithms: provider.signature_verification_algorithms,
        };
        let mut config = rustls::ClientConfig::builder_with_provider(provider)
            .with_safe_default_protocol_versions()
            .unwrap()
            .dangerous()
            .with_custom_certificate_verifier(Arc::new(verifier))
            .with_no_client_auth();
        config.alpn_protocols = offered.iter().map(|name| name.to_vec()).collect();
        let name = ServerName::try_from("parallax").unwrap();
        let tls = tokio_rustls::TlsConnector::from(Arc::new(config))
            .connect(name, near)
            .await
            .unwrap();
        served.await.unwrap().unwrap();
        tls.get_ref().1.alpn_protocol().map(<[u8]>::to_vec)
    }

    #[tokio::test]
    async fn the_listener_picks_early_ws_only_for_a_client_that_offers_it() {
        let dir = tempfile::tempdir().unwrap();
        let key = HostKey::load_or_create(&dir.path().join("key")).unwrap();
        assert_eq!(picked(&key, &[]).await, None, "a client from before this");
        assert_eq!(
            picked(&key, &[b"h2", b"http/1.1"]).await.as_deref(),
            Some(&b"http/1.1"[..]),
            "a browser, URLSession, or OkHttp"
        );
        assert_eq!(
            picked(&key, &[EARLY_WS, b"http/1.1"]).await.as_deref(),
            Some(EARLY_WS)
        );
    }

    /// Races `routes` with each answering `(after ms, ok)` from `answers`, by route, and records
    /// when each started: the winner and the start times.
    async fn race_of(
        answers: &[(&str, u64, bool)],
    ) -> (Result<String, String>, Vec<(String, u64)>) {
        race_in(false, answers).await
    }

    /// [`race_of`], in the user's order with `in_order`.
    async fn race_in(
        in_order: bool,
        answers: &[(&str, u64, bool)],
    ) -> (Result<String, String>, Vec<(String, u64)>) {
        race_on(in_order, None, answers).await
    }

    /// [`race_in`] on a computer on `networks`, or one that can't tell with `None`.
    async fn race_on(
        in_order: bool,
        networks: Option<&[Network]>,
        answers: &[(&str, u64, bool)],
    ) -> (Result<String, String>, Vec<(String, u64)>) {
        let started = Arc::new(Mutex::new(Vec::new()));
        let t0 = tokio::time::Instant::now();
        let routes: Vec<String> = answers.iter().map(|(r, ..)| (*r).to_owned()).collect();
        let holds = |route: &str| networks.is_none_or(|networks| may_answer(route, networks));
        let won = first(&routes, in_order, holds, |route| {
            let (_, after, ok) = *answers.iter().find(|(r, ..)| *r == route).unwrap();
            let at = u64::try_from(t0.elapsed().as_millis()).unwrap();
            started.lock().unwrap().push((route.clone(), at));
            async move {
                tokio::time::sleep(Duration::from_millis(after)).await;
                if ok {
                    Ok(())
                } else {
                    Err(Error::Protocol(format!("{route} failed")))
                }
            }
        })
        .await;
        let started = started.lock().unwrap().clone();
        (
            won.map(|(route, ())| route).map_err(|e| e.to_string()),
            started,
        )
    }

    #[test]
    fn a_dial_offers_its_ticket_on_the_relay_route_or_else_the_first_that_may_answer() {
        let routes = |list: &[&str]| {
            list.iter()
                .map(|&route| route.to_owned())
                .collect::<Vec<_>>()
        };
        let home = |route: &str| route.starts_with("192.168.1.");
        let both = routes(&["192.168.1.5", "100.64.0.9", "relay:h"]);
        assert_eq!(ticket_route(&both, false, home), Some("relay:h"));
        assert_eq!(ticket_route(&both, true, home), Some("relay:h"));
        let direct = routes(&["10.0.0.1", "192.168.1.5"]);
        assert_eq!(ticket_route(&direct, false, home), Some("192.168.1.5"));
        assert_eq!(ticket_route(&direct, false, |_| false), Some("10.0.0.1"));
    }

    #[tokio::test(start_paused = true)]
    async fn in_the_users_order_each_route_starts_200_ms_after_the_one_above_it() {
        let starts = |list: &[(&str, u64)]| -> Vec<(String, u64)> {
            list.iter().map(|(r, at)| ((*r).to_owned(), *at)).collect()
        };
        // The first route wins while it answers within 200 ms, though another would be faster.
        let (won, started) = race_in(
            true,
            &[
                ("home.example.com:7400", 150, true),
                ("192.168.1.5", 0, true),
                ("relay:h", 0, true),
            ],
        )
        .await;
        assert_eq!(won.as_deref(), Ok("home.example.com:7400"));
        assert_eq!(started, starts(&[("home.example.com:7400", 0)]));

        // A route above that hangs holds the next back for 200 ms, and the relay can go first.
        let (won, started) = race_in(
            true,
            &[
                ("relay:h", 5_000, true),
                ("192.168.1.5", 5_000, true),
                ("10.0.0.5", 40, true),
            ],
        )
        .await;
        assert_eq!(won.as_deref(), Ok("10.0.0.5"));
        assert_eq!(
            started,
            starts(&[("relay:h", 0), ("192.168.1.5", 200), ("10.0.0.5", 400)])
        );

        // A route above that failed starts the next at once.
        let (won, started) =
            race_in(true, &[("192.168.1.5", 10, false), ("relay:h", 20, true)]).await;
        assert_eq!(won.as_deref(), Ok("relay:h"));
        assert_eq!(started, starts(&[("192.168.1.5", 0), ("relay:h", 10)]));
    }

    #[tokio::test(start_paused = true)]
    async fn direct_routes_start_together_and_the_relay_200_ms_later_unless_they_all_failed() {
        let starts = |list: &[(&str, u64)]| -> Vec<(String, u64)> {
            list.iter().map(|(r, at)| ((*r).to_owned(), *at)).collect()
        };
        // LAN and Tailscale start at once; the relay, which would answer at once, never starts.
        let (won, started) = race_of(&[
            ("192.168.1.5", 50, true),
            ("100.64.0.7", 30, true),
            ("relay:h", 0, true),
        ])
        .await;
        assert_eq!(won.as_deref(), Ok("100.64.0.7"), "the first to answer");
        assert_eq!(started, starts(&[("192.168.1.5", 0), ("100.64.0.7", 0)]));

        // Direct routes that don't answer leave the relay to start at 200 ms and win.
        let (won, started) = race_of(&[("192.168.1.5", 5_000, true), ("relay:h", 40, true)]).await;
        assert_eq!(won.as_deref(), Ok("relay:h"));
        assert_eq!(started, starts(&[("192.168.1.5", 0), ("relay:h", 200)]));

        // Direct routes that all failed start the relay at once.
        let (won, started) = race_of(&[
            ("192.168.1.5", 10, false),
            ("100.64.0.7", 20, false),
            ("relay:h", 0, true),
        ])
        .await;
        assert_eq!(won.as_deref(), Ok("relay:h"));
        assert_eq!(started.last(), Some(&("relay:h".to_owned(), 20)));

        // Nothing answers: the last error.
        let (won, _) = race_of(&[("192.168.1.5", 10, false), ("relay:h", 0, false)]).await;
        assert_eq!(won, Err("relay:h failed".to_owned()));
    }

    #[test]
    fn the_relay_connects_early_only_when_its_route_waits_for_others() {
        // Whether the relay waits, with every route holding, or only Tailscale's with `away`.
        let waits = |list: &[&str], in_order: bool, away: bool| {
            let routes: Vec<String> = list.iter().map(|r| (*r).to_owned()).collect();
            relay_waits(&routes, in_order, |route| {
                !away || route.starts_with("100.")
            })
        };
        assert!(waits(&["192.168.1.5", "relay:h"], false, false));
        assert!(waits(&["relay:h", "192.168.1.5"], false, false));
        assert!(!waits(&["relay:h"], false, false));
        assert!(!waits(&["192.168.1.5"], false, false));
        assert!(waits(&["192.168.1.5", "relay:h"], true, false));
        assert!(!waits(&["relay:h", "192.168.1.5"], true, false));
        // Away from home, a LAN route holds nothing back, and a Tailscale one still does.
        assert!(!waits(&["192.168.1.5", "relay:h"], false, true));
        assert!(waits(
            &["192.168.1.5", "100.64.0.7", "relay:h"],
            false,
            true
        ));
        assert!(!waits(
            &["192.168.1.5", "relay:h", "100.64.0.7"],
            true,
            true
        ));
    }

    /// A Mac at home: Wi-Fi on 192.168.1.0/24, loopback, and Tailscale's one address.
    fn home() -> Vec<Network> {
        let net = |ip: &str, mask: &str| (ip.parse().unwrap(), mask.parse().unwrap());
        vec![
            net("127.0.0.1", "255.0.0.0"),
            net("192.168.1.50", "255.255.255.0"),
            net("fe80::1", "ffff:ffff:ffff:ffff::"),
            net("100.74.190.83", "255.255.255.255"),
        ]
    }

    /// The same Mac at a café on 10.0.0.0/24, with Tailscale off.
    fn cafe() -> Vec<Network> {
        let net = |ip: &str, mask: &str| (ip.parse().unwrap(), mask.parse().unwrap());
        vec![
            net("127.0.0.1", "255.0.0.0"),
            net("10.0.0.23", "255.255.255.0"),
        ]
    }

    #[cfg(unix)]
    #[test]
    fn this_computers_networks_include_loopback_with_its_netmask() {
        let networks = own_networks().expect("getifaddrs");
        let loopback = ("127.0.0.1".parse().unwrap(), "255.0.0.0".parse().unwrap());
        assert!(networks.contains(&loopback), "{networks:?}");
    }

    #[test]
    fn only_routes_that_can_be_reached_from_here_may_answer() {
        let (home, cafe) = (home(), cafe());
        for route in ["192.168.1.5", "192.168.1.5:7400", "100.64.0.7", "fe80::2"] {
            assert!(may_answer(route, &home), "{route} at home");
            assert!(!may_answer(route, &cafe), "{route} at the café");
        }
        // Names, public addresses, and loopback may answer anywhere.
        for route in [
            "home.example.com:7400",
            "203.0.113.9",
            "127.0.0.1:7400",
            "[::1]:7400",
        ] {
            assert!(
                may_answer(route, &home) && may_answer(route, &cafe),
                "{route}"
            );
        }
        assert!(!may_answer("192.168.2.5", &home), "another subnet");
    }

    #[tokio::test(start_paused = true)]
    async fn away_from_home_the_relay_starts_at_once_and_at_home_the_lan_still_wins() {
        let starts = |list: &[(&str, u64)]| -> Vec<(String, u64)> {
            list.iter().map(|(r, at)| ((*r).to_owned(), *at)).collect()
        };
        let (home, cafe) = (home(), cafe());
        // Away: the home LAN and Tailscale addresses hang, and the relay starts with them.
        let away = [
            ("192.168.1.5", 5_000, true),
            ("100.64.0.7", 5_000, true),
            ("relay:h", 40, true),
        ];
        let (won, started) = race_on(false, Some(&cafe), &away).await;
        assert_eq!(won.as_deref(), Ok("relay:h"));
        assert_eq!(
            started,
            starts(&[("192.168.1.5", 0), ("100.64.0.7", 0), ("relay:h", 0)])
        );
        // In the user's order too.
        let (won, started) = race_on(true, Some(&cafe), &away).await;
        assert_eq!(won.as_deref(), Ok("relay:h"));
        assert_eq!(
            started,
            starts(&[("192.168.1.5", 0), ("100.64.0.7", 0), ("relay:h", 0)])
        );

        // At home: the LAN answers within its head start and wins, and the relay never starts.
        let (won, started) = race_on(
            false,
            Some(&home),
            &[("192.168.1.5", 30, true), ("relay:h", 0, true)],
        )
        .await;
        assert_eq!(won.as_deref(), Ok("192.168.1.5"));
        assert_eq!(started, starts(&[("192.168.1.5", 0)]));

        // A reachable Tailscale route still holds the relay back, beside an unreachable LAN one.
        let mut tailnet = cafe.clone();
        tailnet.push((
            "100.74.190.83".parse().unwrap(),
            "255.255.255.255".parse().unwrap(),
        ));
        let (won, started) = race_on(false, Some(&tailnet), &away).await;
        assert_eq!(won.as_deref(), Ok("relay:h"));
        assert_eq!(started.last(), Some(&("relay:h".to_owned(), 200)));
    }

    /// What a stand-in relay saw on one connection, in milliseconds since `t0`.
    #[derive(Debug, Default, Clone)]
    struct RelaySaw {
        accepted: u128,
        request: Option<u128>,
        closed_unasked: Option<u128>,
    }

    /// A relay on loopback that records each connection and refuses each request with 503.
    async fn recording_relay(t0: std::time::Instant) -> (String, Arc<Mutex<Vec<RelaySaw>>>) {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let saw = Arc::new(Mutex::new(Vec::<RelaySaw>::new()));
        let record = Arc::clone(&saw);
        tokio::spawn(async move {
            loop {
                let (mut tcp, _) = listener.accept().await.unwrap();
                let index = {
                    let mut saw = record.lock().unwrap();
                    saw.push(RelaySaw {
                        accepted: t0.elapsed().as_millis(),
                        ..RelaySaw::default()
                    });
                    saw.len() - 1
                };
                let record = Arc::clone(&record);
                tokio::spawn(async move {
                    let mut read = Vec::new();
                    let mut chunk = [0; 4096];
                    loop {
                        let n = tcp.read(&mut chunk).await.unwrap_or(0);
                        let at = Some(t0.elapsed().as_millis());
                        if n == 0 {
                            record.lock().unwrap()[index].closed_unasked = at;
                            return;
                        }
                        read.extend_from_slice(&chunk[..n]);
                        if read.windows(4).any(|four| four == b"\r\n\r\n") {
                            record.lock().unwrap()[index].request = at;
                            let refusal =
                                "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n";
                            let _ = tcp.write_all(refusal.as_bytes()).await;
                            return;
                        }
                    }
                });
            }
        });
        (url, saw)
    }

    /// A route that takes TCP and never answers TLS, as a LAN address can look from elsewhere.
    async fn silent_route() -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let route = listener.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((tcp, _)) = listener.accept().await {
                held.push(tcp);
            }
        });
        route
    }

    // The only test here that signs in to a relay, as `plxd dial` does once per process.
    #[tokio::test]
    async fn a_race_opens_the_relay_connection_at_its_start_and_closes_it_when_a_direct_route_wins()
    {
        let t0 = std::time::Instant::now();
        let (url, saw) = recording_relay(t0).await;
        crate::relay::sign_in(url, "tok".to_owned());

        // A direct route that doesn't answer: the relay route takes the connection opened at the
        // start, and its request goes over it at the end of the head start.
        let routes = [silent_route().await, "relay:h".to_owned()];
        let start = t0.elapsed().as_millis();
        let raced =
            tokio::time::timeout(Duration::from_millis(1500), race(&routes, false, &Pin::Any));
        assert!(
            !matches!(raced.await, Ok(Ok(_))),
            "nothing answered with a host"
        );
        {
            let saw = saw.lock().unwrap().clone();
            assert_eq!(saw.len(), 1, "one connection to the relay: {saw:?}");
            assert!(
                saw[0].accepted - start < 150,
                "opened at the start: {saw:?}"
            );
            let asked = saw[0].request.expect("the relay route asked over it");
            let head_start = RELAY_HEAD_START.as_millis();
            assert!(
                asked - start >= head_start,
                "asked at the relay route's turn: {saw:?}"
            );
        }

        // A direct route that answers within the head start: the early connection closes unasked.
        let dir = tempfile::tempdir().unwrap();
        let key = HostKey::load_or_create(&dir.path().join("key")).unwrap();
        let acceptor = tokio_rustls::TlsAcceptor::from(key.server_config().unwrap());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let direct = listener.local_addr().unwrap().to_string();
        tokio::spawn(async move {
            let (tcp, _) = listener.accept().await.unwrap();
            // Late enough that the early connection opened first.
            tokio::time::sleep(Duration::from_millis(50)).await;
            let _tls = acceptor.accept(tcp).await;
            std::future::pending::<()>().await;
        });
        let routes = [direct.clone(), "relay:h".to_owned()];
        let (won, ..) = race(&routes, false, &Pin::Any).await.unwrap();
        assert_eq!(won, direct);
        let deadline = std::time::Instant::now() + Duration::from_secs(2);
        loop {
            let saw = saw.lock().unwrap().clone();
            if saw.len() == 2 && saw[1].closed_unasked.is_some() {
                assert_eq!(saw[1].request, None);
                break;
            }
            assert!(
                std::time::Instant::now() < deadline,
                "the early connection stayed open: {saw:?}"
            );
            tokio::time::sleep(Duration::from_millis(10)).await;
        }
    }

    #[test]
    fn a_client_keeps_one_value_per_host_while_its_request_waits_and_asks_five_times_an_hour() {
        let dir = tempfile::tempdir().unwrap();
        fs::create_dir_all(dir.path().join("remote-hosts")).unwrap();
        let host = "h".repeat(43);
        let value = client_value(dir.path(), &host, "r1", "c1").unwrap();
        assert_eq!(client_value(dir.path(), &host, "r1", "c1").unwrap(), value);
        // Another commitment, or another request id, from that host id fails while it waits.
        assert!(matches!(
            client_value(dir.path(), &host, "r1", "c2"),
            Err(Error::WrongHost)
        ));
        assert!(matches!(
            client_value(dir.path(), &host, "r2", "c1"),
            Err(Error::WrongHost)
        ));
        assert!(matches!(
            client_value(dir.path(), &host, "r2", "c2"),
            Err(Error::WrongHost)
        ));
        // Once the request ends, new ones start, at most five an hour.
        for i in 1..MAX_CLIENT_REQUESTS {
            fs::remove_file(committed_path(dir.path(), &host)).unwrap();
            client_value(dir.path(), &host, &format!("n{i}"), "c").unwrap();
        }
        fs::remove_file(committed_path(dir.path(), &host)).unwrap();
        assert!(matches!(
            client_value(dir.path(), &host, "n9", "c"),
            Err(Error::Protocol(_))
        ));
        let other = "o".repeat(43);
        assert!(
            client_value(dir.path(), &other, "r1", "c1").is_ok(),
            "per host"
        );
    }

    #[test]
    fn spake2_agrees_only_on_the_same_code_and_certificate() {
        let fp = "ab".repeat(32);
        let run = |client_code: &str, client_fp: &str| {
            let (state, first) = pake_client(client_code, client_fp);
            let (answer, host_key) = pake_host("7KQ4M2", &fp, &first).unwrap();
            let client_key = state.finish(&answer).unwrap();
            let from_client = confirmation(&client_key, b"client", client_fp, "thumb");
            let from_host = confirmation(&host_key, b"host", &fp, "thumb");
            (
                confirms(&host_key, b"client", &fp, "thumb", &from_client),
                confirms(&client_key, b"host", client_fp, "thumb", &from_host),
            )
        };
        assert_eq!(run("7kq-4m2", &fp), (true, true));
        assert_eq!(run("7KQ4M3", &fp), (false, false), "a wrong code");
        // A machine in the middle shows the client its own certificate.
        let other = "cd".repeat(32);
        assert_eq!(run("7KQ4M2", &other), (false, false), "another certificate");
    }

    #[test]
    fn only_local_network_addresses_are_let_in() {
        for ip in [
            "192.168.1.20",
            "10.0.0.2",
            "172.16.4.1",
            "169.254.1.1",
            "100.87.92.42",
            "127.0.0.1",
            "fd00::1",
            "fe80::1",
        ] {
            assert!(is_local_network(ip.parse().unwrap()), "{ip}");
        }
        for ip in [
            "8.8.8.8",
            "100.128.0.1",
            "2001:4860::8888",
            "::ffff:8.8.8.8",
        ] {
            assert!(!is_local_network(ip.parse().unwrap()), "{ip}");
        }
        assert_eq!(with_port("192.168.1.20"), "192.168.1.20:7341");
        assert_eq!(with_port("fe80::1"), "[fe80::1]:7341");
        assert_eq!(with_port("mac-mini.local:9"), "mac-mini.local:9");
    }

    #[test]
    fn a_dpop_proof_checks_its_request_time_token_and_signature() {
        let key = DpopKey::generate();
        let url = "https://192.168.1.20:7341/api/auth/websocket-ticket";
        let now = now_seconds();
        let proof = key.proof("POST", url, Some("token"));
        let proven = verify_proof(&proof, "POST", url, now, Some("token")).unwrap();
        assert_eq!(proven.thumbprint, key.thumbprint());
        assert_eq!(
            DpopKey::from_pkcs8(&key.pkcs8).unwrap().thumbprint(),
            key.thumbprint()
        );

        assert!(verify_proof(&proof, "GET", url, now, Some("token")).is_err());
        assert!(
            verify_proof(
                &proof,
                "POST",
                "https://elsewhere:7341/x",
                now,
                Some("token")
            )
            .is_err()
        );
        assert!(verify_proof(&proof, "POST", url, now, Some("another")).is_err());
        assert!(verify_proof(&proof, "POST", url, now, None).is_err());
        assert!(verify_proof(&proof, "POST", url, now + 301, Some("token")).is_err());
        // Another key's signature over the same header and claims.
        let other = DpopKey::generate().proof("POST", url, Some("token"));
        let forged = format!(
            "{}.{}",
            &proof[..proof.rfind('.').unwrap()],
            &other[other.rfind('.').unwrap() + 1..]
        );
        assert_eq!(
            verify_proof(&forged, "POST", url, now, Some("token")),
            Err("a bad signature")
        );
    }
}
