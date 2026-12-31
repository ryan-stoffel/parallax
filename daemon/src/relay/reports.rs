//! What this computer tells the account's others over the relay, and when: what the user removed
//! here (0091, 0115), and its [`Report`]s (0116), which ask the others for theirs and answer them.
//!
//! The relay passes on 30 statements a minute from each computer and drops the rest without a word,
//! so plxd sends fewer than that and holds the rest back itself. Nothing counts as told before it's
//! sent. A removal may use all of them and a report only some, so no number of questions keeps a
//! removal waiting. A question from a computer this one doesn't trust is answered too, since a
//! server signed in over SSH has nothing to show and still has to learn what was removed, but only
//! a few times a minute.
//!
//! [`Reports::answered`] says which computers answered on this connection. Something joins only once
//! every other one that's online has ([`crate::server::remote::access`]), so no silence passes for
//! "nothing was removed".

use std::collections::{BTreeMap, BTreeSet, HashMap, VecDeque};
use std::sync::Mutex;
use std::time::Duration;

use tokio::sync::Notify;
use tokio::time::{self, Instant};

use super::lock;
use crate::remote::{Ask, Report, random_token};

/// The most statements sent in [`WINDOW`], the most sent before a report may still go with what the
/// user changed here, and before any other may. A long report is several statements.
const MOST: usize = 24;
const MOST_FOR_CHANGES: usize = 18;
const MOST_FOR_REPORTS: usize = 12;
const WINDOW: Duration = Duration::from_mins(1);

/// How long a report waits after the last, for each statement in [`WINDOW`], so one answers every
/// question that came meanwhile, and the more there are the longer it waits for them.
const GAP: Duration = Duration::from_millis(500);

/// The most reports sent in [`WINDOW`] only to answer computers this one doesn't trust. A new server
/// asks twice in a row: as it comes online, and once it trusts who answered.
const MOST_FOR_STRANGERS: usize = 4;

/// How long an answer may take before the question is asked again.
const ANSWER: Duration = Duration::from_secs(3);

/// How many questions wait, and how many of them from computers this one doesn't trust.
const MAX_ASKS: usize = 32;
const MAX_STRANGERS_ASKS: usize = 16;

/// How many computers' answers are kept. An account has at most 10 computers, but any number could be
/// made up. Those the relay lists that were asked by name always have room.
const MAX_ANSWERS: usize = 64;

#[derive(Debug, Default)]
pub(crate) struct Reports {
    state: Mutex<State>,
    /// Wakes the connection to look at [`Reports::due`] again.
    changed: Notify,
}

#[derive(Debug, Default)]
struct State {
    /// The keys removed here that the others haven't been told of. In memory, so a restart before
    /// they went leaves them to the next report.
    removed: BTreeSet<String>,
    /// The computers removed here that they haven't been told of, with their counts (0115).
    hosts: BTreeMap<String, u32>,
    /// Something changed that a report tells the others of.
    tell: bool,
    /// The id of this connection's question, and what's still to be asked: everyone, or these.
    link: String,
    ask_all: bool,
    to_ask: BTreeSet<String>,
    /// When everyone was asked on this connection, and when each computer was since.
    all_asked: Option<Instant>,
    asked: HashMap<String, Instant>,
    /// The computers the relay lists that hadn't answered when something last waited on them.
    awaited: BTreeSet<String>,
    /// The others' questions, by id, with who asked and whether this computer trusts it.
    asks: BTreeMap<String, (String, bool)>,
    /// The computers that answered on this connection.
    answered: BTreeSet<String>,
    /// The parts that came of each computer's answer, and the time on it.
    parts: HashMap<String, (i64, BTreeSet<u32>)>,
    /// When statements went out, in the last [`WINDOW`].
    sent: VecDeque<Instant>,
    /// When the last report went out, and when those only for strangers did, in the last [`WINDOW`].
    reported: Option<Instant>,
    told_strangers: VecDeque<Instant>,
}

/// What to send next.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Turn {
    /// The keys removed here.
    Removed,
    /// The computers removed here.
    Hosts,
    /// A report.
    Report,
}

impl Reports {
    /// Starts anew on a connection, or an account: nobody has answered yet, and everyone is asked.
    pub(crate) fn start(&self) {
        let mut state = lock(&self.state);
        *state = State {
            removed: std::mem::take(&mut state.removed),
            hosts: std::mem::take(&mut state.hosts),
            sent: std::mem::take(&mut state.sent),
            link: random_token(16),
            ask_all: true,
            ..State::default()
        };
        drop(state);
        self.changed.notify_one();
    }

    /// This connection's question, which changes with it.
    pub(crate) fn link(&self) -> String {
        lock(&self.state).link.clone()
    }

    fn change(&self, change: impl FnOnce(&mut State)) {
        change(&mut lock(&self.state));
        self.changed.notify_one();
    }

    /// Tells the others, on this connection or the next, that `key` is removed.
    pub(crate) fn tell_removed(&self, key: String) {
        self.change(|state| {
            state.removed.insert(key);
        });
    }

    /// Tells the others, on this connection or the next, that the computer `host_id` is removed, at
    /// `removals` (0115).
    pub(crate) fn tell_host_removed(&self, host_id: String, removals: u32) {
        self.change(|state| {
            state.hosts.insert(host_id, removals);
        });
    }

    /// Tells the others what this computer has to say for itself now.
    pub(crate) fn tell(&self) {
        self.change(|state| state.tell = true);
    }

    /// Tells them that, and asks everyone for theirs again.
    pub(crate) fn ask_everyone(&self) {
        self.change(|state| state.ask_all = true);
    }

    /// Asks the computers `ids`, which the relay lists, but none that answered or was asked a moment
    /// ago.
    pub(crate) fn ask(&self, ids: impl IntoIterator<Item = String>) {
        let now = Instant::now();
        self.change(|state| {
            state.awaited = ids.into_iter().collect();
            let silent = state.awaited.iter().filter(|id| state.is_silent(id, now));
            let silent: Vec<String> = silent.cloned().collect();
            state.to_ask.extend(silent);
        });
    }

    /// Whether the computer `id` answered on this connection.
    pub(crate) fn answered(&self, id: &str) -> bool {
        lock(&self.state).answered.contains(id)
    }

    /// Forgets that the computer `id` answered, and asks it again: what it said counts for more now
    /// that this computer trusts it.
    pub(crate) fn ask_again(&self, id: &str) {
        self.change(|state| {
            state.answered.remove(id);
            state.to_ask.insert(id.to_owned());
        });
    }

    /// Forgets who answered: something one of them said was lost here.
    pub(crate) fn lost(&self) {
        lock(&self.state).answered.clear();
    }

    /// Counts the question and answers in `report`, by the computer `from`, once this computer,
    /// `own`, has taken what else is in it.
    pub(crate) fn heard(&self, from: &str, trusted: bool, own: &str, report: &Report) {
        self.change(|state| state.heard(from, trusted, own, report));
    }

    /// The computer `id` showed it's on the account, so its question is answered as a trusted one's.
    pub(crate) fn proven(&self, id: &str) {
        self.change(|state| {
            for (from, trusted) in state.asks.values_mut() {
                *trusted |= from == id;
            }
        });
    }

    /// Waits until something is due.
    pub(crate) async fn due(&self) {
        loop {
            let at = lock(&self.state).next(Instant::now()).map(|(at, _)| at);
            tokio::select! {
                () = time::sleep_until(at.unwrap_or_else(Instant::now)), if at.is_some() => return,
                () = self.changed.notified() => {}
            }
        }
    }

    /// What's due now, if anything.
    pub(crate) fn turn(&self) -> Option<Turn> {
        let now = Instant::now();
        let (at, turn) = lock(&self.state).next(now)?;
        (at <= now).then_some(turn)
    }

    /// The keys the next removal statement names.
    pub(crate) fn removed(&self, most: usize) -> Vec<String> {
        let state = lock(&self.state);
        state.removed.iter().take(most).cloned().collect()
    }

    /// The computers the next one names, with their counts.
    pub(crate) fn hosts(&self, most: usize) -> BTreeMap<String, u32> {
        let state = lock(&self.state);
        let hosts = state.hosts.iter().take(most);
        hosts
            .map(|(id, removals)| (id.clone(), *removals))
            .collect()
    }

    /// The question and answers that go in the report due now, which then no longer wait.
    pub(crate) fn take_report(&self) -> (Option<Ask>, Vec<String>) {
        lock(&self.state).take_report(Instant::now())
    }

    /// Counts a statement that went out.
    pub(crate) fn count(&self) {
        lock(&self.state).sent.push_back(Instant::now());
    }

    /// Stops waiting to tell of `keys`.
    pub(crate) fn told_removed(&self, keys: &[String]) {
        let mut state = lock(&self.state);
        for key in keys {
            state.removed.remove(key);
        }
    }

    /// Stops waiting to tell of `hosts`, but not of one removed again since.
    pub(crate) fn told_hosts(&self, hosts: &BTreeMap<String, u32>) {
        lock(&self.state)
            .hosts
            .retain(|id, removals| hosts.get(id) != Some(removals));
    }
}

impl State {
    /// Whether the computer `id` hasn't answered, and wasn't asked a moment ago.
    fn is_silent(&self, id: &str, now: Instant) -> bool {
        self.is_unasked(id, now) && self.all_asked.is_none_or(|at| now - at >= ANSWER)
    }

    /// The same, but asking everyone doesn't count, since it may have come online after that.
    fn is_unasked(&self, id: &str, now: Instant) -> bool {
        let asked = self.asked.get(id);
        !self.answered.contains(id) && asked.is_none_or(|at| now - *at >= ANSWER)
    }

    fn heard(&mut self, from: &str, trusted: bool, own: &str, report: &Report) {
        if let Some(ask) = &report.ask {
            let to = ask.to.as_ref();
            let room = if trusted {
                MAX_ASKS
            } else {
                MAX_STRANGERS_ASKS
            };
            if to.is_none_or(|to| to.iter().any(|id| id == own)) && self.asks.len() < room {
                self.asks.insert(ask.id.clone(), (from.to_owned(), trusted));
            }
        }
        let full = self.parts.len().max(self.answered.len()) >= MAX_ANSWERS;
        if !report.answers.contains(&self.link) || full && !self.awaited.contains(from) {
            return;
        }
        let (at, parts) = self.parts.entry(from.to_owned()).or_default();
        if report.at < *at {
            return;
        }
        if report.at > *at {
            (*at, *parts) = (report.at, BTreeSet::new());
        }
        parts.insert(report.part);
        if (1..=report.of).all(|part| parts.contains(&part)) {
            self.parts.remove(from);
            self.answered.insert(from.to_owned());
        }
    }

    /// What to send next, and when.
    fn next(&mut self, now: Instant) -> Option<(Instant, Turn)> {
        for times in [&mut self.sent, &mut self.told_strangers] {
            times.retain(|at| now - *at < WINDOW);
        }
        // When fewer than `most` of `times` are in the last minute.
        let after_most =
            |times: &VecDeque<Instant>, most: usize| match times.len().checked_sub(most) {
                Some(over) => times[over] + WINDOW,
                None => now,
            };
        let room = |most| after_most(&self.sent, most);
        if !self.removed.is_empty() {
            return Some((room(MOST), Turn::Removed));
        }
        if !self.hosts.is_empty() {
            return Some((room(MOST), Turn::Hosts));
        }
        let gap = GAP * u32::try_from(self.sent.len()).unwrap_or(u32::MAX);
        let paced = room(MOST_FOR_REPORTS).max(self.reported.map_or(now, |at| at + gap));
        let at = if self.tell {
            room(MOST_FOR_CHANGES)
        } else if self.ask_all {
            room(MOST_FOR_REPORTS)
        } else if !self.to_ask.is_empty() || self.asks.values().any(|(_, trusted)| *trusted) {
            paced
        } else if self.asks.is_empty() {
            return None;
        } else {
            paced.max(after_most(&self.told_strangers, MOST_FOR_STRANGERS))
        };
        Some((at, Turn::Report))
    }

    fn take_report(&mut self, now: Instant) -> (Option<Ask>, Vec<String>) {
        let asks = std::mem::take(&mut self.asks);
        let mut to = std::mem::take(&mut self.to_ask);
        if !(self.tell || self.ask_all) && to.is_empty() && asks.values().all(|(_, t)| !t) {
            self.told_strangers.push_back(now);
        }
        // Whoever asks may have only just come online, so it's asked back.
        let back = asks.values().map(|(from, _)| from);
        to.extend(back.filter(|from| self.is_unasked(from, now)).cloned());
        let ask = if self.ask_all {
            self.all_asked = Some(now);
            Some(None)
        } else {
            self.asked.retain(|_, at| now - *at < ANSWER);
            self.asked.extend(to.iter().map(|id| (id.clone(), now)));
            (!to.is_empty()).then(|| Some(to.into_iter().collect()))
        };
        (self.tell, self.ask_all, self.reported) = (false, false, Some(now));
        let ask = ask.map(|to| Ask {
            id: self.link.clone(),
            to,
        });
        (ask, asks.into_keys().collect())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const OWN: &str = "own";

    fn asking(id: &str, to: Option<&str>) -> Report {
        Report {
            ask: Some(Ask {
                id: id.to_owned(),
                to: to.map(|to| vec![to.to_owned()]),
            }),
            part: 1,
            of: 1,
            ..Report::default()
        }
    }

    /// Sends what's due as the connection does, for `time`: what went, and when.
    async fn sent(reports: &Reports, time: Duration) -> Vec<(Instant, Turn, Vec<String>)> {
        let until = Instant::now() + time;
        let mut sent = Vec::new();
        while time::timeout_at(until, reports.due()).await.is_ok() {
            let Some(turn) = reports.turn() else { continue };
            let said = match turn {
                Turn::Removed => reports.removed(100),
                Turn::Hosts => reports.hosts(100).into_keys().collect(),
                Turn::Report => reports.take_report().1,
            };
            reports.count();
            reports.told_removed(&said);
            reports.told_hosts(&said.iter().map(|id| (id.clone(), 1)).collect());
            sent.push((Instant::now(), turn, said));
        }
        sent
    }

    /// The most that went in any minute.
    fn most_in_a_minute(sent: &[(Instant, Turn, Vec<String>)]) -> usize {
        let within = |from: Instant| {
            let after = sent
                .iter()
                .filter(move |(at, ..)| *at >= from && *at - from < WINDOW);
            after.count()
        };
        let counts = sent.iter().map(|(from, ..)| within(*from));
        counts.max().unwrap_or(0)
    }

    #[tokio::test(start_paused = true)]
    async fn no_number_of_questions_keeps_a_removal_waiting() {
        for trusted in [true, false] {
            let reports = Reports::default();
            reports.start();
            let asked = async {
                for n in 0..600 {
                    reports.heard("other", trusted, OWN, &asking(&n.to_string(), None));
                    if n % 60 == 59 {
                        reports.tell_removed(format!("key {n}"));
                        reports.tell_host_removed(format!("host {n}"), 1);
                    }
                    time::sleep(Duration::from_millis(500)).await;
                }
            };
            let start = Instant::now();
            let (sent, ()) = tokio::join!(sent(&reports, Duration::from_mins(5)), asked);
            assert!(most_in_a_minute(&sent) <= MOST, "{sent:?}");
            for (at, turn, said) in &sent {
                if *turn != Turn::Report {
                    let n: u32 = said[0].split(' ').next_back().unwrap().parse().unwrap();
                    let told = start + n * Duration::from_millis(500);
                    assert!(*at - told < Duration::from_secs(1), "{said:?} waited");
                }
            }
            let removals = sent.iter().filter(|(_, turn, _)| *turn != Turn::Report);
            assert_eq!(removals.count(), 20);
        }
    }

    #[tokio::test(start_paused = true)]
    async fn a_strangers_questions_dont_delay_an_answer_to_a_trusted_computer() {
        /// Longer than a report waits here for more questions.
        const SOON: Duration = Duration::from_secs(4);
        let reports = Reports::default();
        let first = sent(&reports, SOON).await;
        assert!(first.is_empty(), "nothing to say before it connects");
        reports.start();
        assert_eq!(sent(&reports, SOON).await.len(), 1);
        let answers = |sent: Vec<(Instant, Turn, Vec<String>)>| {
            let said = sent.into_iter().flat_map(|(.., said)| said);
            said.collect::<Vec<_>>()
        };
        // A new server's first questions are answered at once.
        for id in ["s1", "s2", "s3", "s4"] {
            reports.heard("stranger", false, OWN, &asking(id, None));
            assert_eq!(answers(sent(&reports, SOON).await), [id]);
        }
        for n in 0..100 {
            let ask = asking(&format!("s{n}"), None);
            reports.heard("stranger", false, OWN, &ask);
        }
        assert!(sent(&reports, SOON).await.is_empty(), "a few a minute");
        reports.heard("trusted", true, OWN, &asking("t", None));
        assert!(answers(sent(&reports, SOON).await).contains(&"t".to_owned()));
        // One that shows it's on the account is answered as fast.
        reports.heard("stranger", false, OWN, &asking("s", None));
        assert!(sent(&reports, SOON).await.is_empty());
        reports.proven("stranger");
        assert_eq!(answers(sent(&reports, SOON).await), ["s"]);
        // A question to others isn't answered.
        reports.heard("trusted", true, OWN, &asking("u", Some("other")));
        assert!(sent(&reports, WINDOW).await.is_empty());
    }

    #[tokio::test(start_paused = true)]
    async fn a_computer_answered_once_every_part_of_its_answer_to_this_connection_came() {
        let reports = Reports::default();
        reports.start();
        let part = |link: &str, at, part| Report {
            at,
            part,
            of: 2,
            answers: vec!["another".to_owned(), link.to_owned()],
            ..Report::default()
        };
        let link = reports.link();
        let hear = |report: Report| {
            reports.heard("other", false, OWN, &report);
            reports.answered("other")
        };
        assert!(!hear(part(&link, 5, 1)));
        assert!(!hear(part(&link, 5, 1)), "the same part twice");
        assert!(!hear(part(&link, 6, 2)), "a part of another answer");
        assert!(!hear(part(&link, 5, 2)), "that answer is outdated");
        assert!(hear(part(&link, 6, 1)));

        // It's asked again once something was lost here, and by each connection.
        reports.lost();
        assert!(!reports.answered("other"));
        assert!(!hear(part(&link, 7, 1)));
        assert!(hear(part(&link, 7, 2)));
        reports.start();
        assert!(!reports.answered("other"));
        assert!(!hear(part(&link, 8, 1)));
        assert!(!hear(part(&link, 8, 2)), "an answer to the last connection");
    }

    #[test]
    fn a_computer_the_relay_lists_is_heard_however_many_others_answer() {
        let reports = Reports::default();
        reports.start();
        let answer = Report {
            part: 1,
            of: 1,
            answers: vec![reports.link()],
            ..Report::default()
        };
        for n in 0..=MAX_ANSWERS {
            reports.heard(&n.to_string(), false, OWN, &answer);
        }
        assert!(!reports.answered(&MAX_ANSWERS.to_string()));
        reports.ask(["other".to_owned()]);
        reports.heard("other", false, OWN, &answer);
        assert!(reports.answered("other"));
    }

    #[tokio::test(start_paused = true)]
    async fn a_silent_computer_is_asked_again_but_not_all_the_time() {
        let reports = Reports::default();
        reports.start();
        let ask = |reports: &Reports| {
            reports.ask(["other".to_owned()]);
            reports.turn().map(|_| reports.take_report().0.unwrap().to)
        };
        assert_eq!(ask(&reports), Some(None), "everyone first");
        assert_eq!(ask(&reports), None);
        time::advance(ANSWER).await;
        assert_eq!(ask(&reports), Some(Some(vec!["other".to_owned()])));
        assert_eq!(ask(&reports), None);

        // One that asks is asked back at once, since it may have come online after the question to
        // everyone.
        reports.start();
        assert_eq!(ask(&reports), Some(None));
        for asked_back in [true, false] {
            time::advance(ANSWER / 4).await;
            reports.heard("new", true, OWN, &asking("n", None));
            assert_eq!(reports.take_report().0.is_some(), asked_back);
        }
    }
}
