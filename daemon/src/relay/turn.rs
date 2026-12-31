//! TURN credentials for sessions with no direct path (0118): plxd asks its relay for one over the
//! control socket, which proved this host's key, and names the session's stream.
//!
//! The answer stays in this process. Neither it nor the text it came in is ever logged.

use std::sync::{Arc, PoisonError};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::sync::oneshot;
use tokio::time;

use super::Relay;
use crate::direct::{Ask, Credential};
use crate::server::Daemon;

/// How long plxd waits for the answer: a little over what the relay gives Cloudflare.
const ANSWER: Duration = Duration::from_secs(6);

/// The longest username or credential plxd takes, as STUN's own limit is 508 bytes.
const MAX_LENGTH: usize = 508;

/// What asks for a credential for the session on the relay stream `stream`.
pub(crate) fn ask(daemon: &Arc<Daemon>, stream: &str) -> Ask {
    let (daemon, stream) = (Arc::clone(daemon), stream.to_owned());
    Arc::new(move || {
        let (daemon, stream) = (Arc::clone(&daemon), stream.clone());
        Box::pin(async move { daemon.relay.turn(&stream).await })
    })
}

impl Relay {
    async fn turn(&self, stream: &str) -> Result<Credential, &'static str> {
        // An older relay doesn't say so either.
        if !self.get().turn {
            return Err("unavailable");
        }
        let (answer, answered) = oneshot::channel();
        self.turns().insert(stream.to_owned(), (false, answer));
        self.turn_asked.notify_one();
        let answered = time::timeout(ANSWER, answered).await;
        self.turns().remove(stream);
        match answered {
            Ok(Ok(answer)) => credential(&answer),
            _ => Err("no_answer"),
        }
    }

    /// The requests the control socket has yet to send.
    pub(super) fn turn_requests(&self) -> Vec<String> {
        let mut turns = self.turns();
        // Those whose session ended before its answer came.
        turns.retain(|_, (_, answer)| !answer.is_closed());
        let unsent = turns.iter_mut().filter(|(_, (sent, _))| !sent);
        unsent
            .map(|(stream, (sent, _))| {
                *sent = true;
                json!({ "t": "turn", "stream": stream }).to_string()
            })
            .collect()
    }

    /// The relay's answer, for the session it names.
    pub(super) fn turn_answered(&self, answer: Value) {
        let waiting = answer["stream"]
            .as_str()
            .and_then(|stream| self.turns().remove(stream));
        if let Some((_, waiting)) = waiting {
            let _ = waiting.send(answer);
        }
    }

    /// Answers a test's sessions as a relay with a TURN key does.
    #[cfg(test)]
    pub(crate) async fn give(&self, username: &str, credential: &str) {
        self.set(super::Status {
            turn: true,
            ..Default::default()
        });
        loop {
            self.turn_asked.notified().await;
            for request in self.turn_requests() {
                let mut answer: Value = serde_json::from_str(&request).unwrap();
                answer["username"] = username.into();
                answer["credential"] = credential.into();
                answer["ttl"] = 3600.into();
                self.turn_answered(answer);
            }
        }
    }

    fn turns(&self) -> std::sync::MutexGuard<'_, super::Turns> {
        self.turns.lock().unwrap_or_else(PoisonError::into_inner)
    }
}

fn credential(answer: &Value) -> Result<Credential, &'static str> {
    match answer["error"].as_str() {
        None => {}
        // The relay's words, as the log gets only words from here.
        Some("daily_limit") => return Err("daily_limit"),
        Some("rate_limited") => return Err("rate_limited"),
        Some("unavailable") => return Err("unavailable"),
        Some(_) => return Err("refused"),
    }
    let text = |name: &str| {
        let text = answer[name].as_str()?;
        (!text.is_empty() && text.len() <= MAX_LENGTH).then(|| text.to_owned())
    };
    let ttl = answer["ttl"].as_u64().filter(|ttl| *ttl <= 48 * 60 * 60);
    match (text("username"), text("credential"), ttl) {
        (Some(username), Some(password), Some(ttl)) => Ok(Credential {
            username,
            password,
            ttl: Duration::from_secs(ttl),
        }),
        _ => Err("bad_answer"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn relay(turn: bool) -> Relay {
        let relay = Relay::new("https://relay.example".to_owned());
        relay.set(super::super::Status {
            turn,
            ..Default::default()
        });
        relay
    }

    #[tokio::test]
    async fn each_session_gets_the_answer_that_names_its_stream() {
        let relay = relay(true);
        let answer = async {
            relay.turn_asked.notified().await;
            let mut asked = relay.turn_requests();
            asked.sort();
            let request = |stream| json!({ "t": "turn", "stream": stream }).to_string();
            assert_eq!(asked, [request("a"), request("b")]);
            assert!(relay.turn_requests().is_empty(), "each goes once");
            let good = json!({ "username": "u", "credential": "c", "ttl": 3600 });
            for (stream, mut answer) in [
                ("b", json!({ "error": "daily_limit" })),
                ("other", good.clone()),
                ("a", good),
            ] {
                answer["stream"] = stream.into();
                relay.turn_answered(answer);
            }
        };
        let (a, b, ()) = tokio::join!(relay.turn("a"), relay.turn("b"), answer);
        let a = a.unwrap_or_else(|reason| panic!("{reason}"));
        assert_eq!(
            (a.username.as_str(), a.ttl),
            ("u", Duration::from_secs(3600))
        );
        assert_eq!(b.err(), Some("daily_limit"));
        assert!(relay.turns().is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn an_older_relay_isnt_asked_and_a_silent_one_isnt_waited_for_long() {
        let older = relay(false);
        assert_eq!(older.turn("a").await.err(), Some("unavailable"));
        assert!(older.turn_requests().is_empty());
        let silent = relay(true);
        assert_eq!(silent.turn("a").await.err(), Some("no_answer"));
        assert!(silent.turns().is_empty());
    }

    #[test]
    fn a_malformed_answer_is_no_credential() {
        for answer in [
            json!({}),
            json!({ "username": "", "credential": "c", "ttl": 60 }),
            json!({ "username": "u".repeat(509), "credential": "c", "ttl": 60 }),
            json!({ "username": "u", "credential": 1, "ttl": 60 }),
            json!({ "username": "u", "credential": "c", "ttl": u64::MAX }),
            json!({ "username": "u", "credential": "c" }),
        ] {
            assert_eq!(credential(&answer).err(), Some("bad_answer"), "{answer}");
        }
    }
}
