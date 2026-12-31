//! This host's localhost sites on the user's other devices (PLX-1993, 0117): the app opens a TCP
//! connection to a loopback port here with `port/open`, and carries its bytes both ways as
//! `port/data` until `port/close`. Each side stops at [`PORT_WINDOW`] bytes the other hasn't
//! acknowledged with `port/ack`, so a stalled connection holds up only itself.

use serde::{Deserialize, Serialize};
use ts_rs::TS;

/// The most bytes either side sends on a stream before the other's `port/ack`.
pub const PORT_WINDOW: usize = 256 * 1024;

/// Params of `port/list`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortListParams {
    /// A thread's folder on this host, absolute. The home folder, or one above it, lists nothing.
    pub folder: String,
}

/// Result of `port/list`: the servers now running from a folder.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortListResult {
    /// Whether the host's `localhostSites` setting is on. `ports` is empty while it's off.
    pub on: bool,
    /// By port.
    pub ports: Vec<ListeningPort>,
}

/// A loopback port `port/open` takes, and what listens on it.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct ListeningPort {
    /// The port.
    pub port: u16,
    /// The listening program's name, such as `node`.
    pub process: String,
}

/// Params of `port/open`. It names no address: plxd tries `127.0.0.1`, then `::1`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortOpenParams {
    /// The client's number for the stream, unused on this connection.
    pub stream: u32,
    /// The port, at least 1024 and not one of plxd's own.
    pub port: u16,
}

/// Result of `port/open`: the connection is open.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortOpenResult {}

/// Params of `port/data`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortDataParams {
    /// The stream.
    pub stream: u32,
    /// The bytes, in base64.
    pub data: String,
}

/// Params of `port/ack`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortAckParams {
    /// The stream.
    pub stream: u32,
    /// How many more of the other side's bytes were passed on.
    pub bytes: u32,
}

/// Params of `port/end`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortEndParams {
    /// The stream.
    pub stream: u32,
}

/// Params of `port/close`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, TS)]
#[serde(rename_all = "camelCase")]
pub struct PortCloseParams {
    /// The stream.
    pub stream: u32,
    /// Why, when it failed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[ts(optional)]
    pub error: Option<String>,
}
