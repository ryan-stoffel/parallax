//! What chat shows of a thread's history while its rows are closed (PLX-1979). Most of a long
//! thread's bytes are tool output and subagents' work, which chat shows only once a row is
//! opened, so an `outline` page of `orchestration/threadHistory` leaves them out and reaches much
//! further back in the same bytes. `orchestration/callDetails` reads them for one call.

use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AgentOutcome, AgentOutputItem, CallDetailsParams, CallDetailsResult, LoggedEvent,
    ParallaxEvent, ThreadHistoryParams, ThreadHistoryResult,
};
use parallax_store::StoreError;

use super::Context;
use super::agent::{MAX_EVENTS_PAGE_BYTES, logged};
use super::orchestration::{PAGE_EVENTS, SNAPSHOT_PAGE_BYTES};
use crate::event_log::EventLog;
use crate::store::store_error;

/// The longest tool output an outline keeps, in bytes. A task list's answers, which its rows are
/// drawn from, are shorter.
const SHORT_OUTPUT: usize = 512;

/// The fewest bytes to read from the log at a time while a page fills.
const MIN_READ_BYTES: usize = 32 * 1024;

/// The tools whose whole answer an outline keeps: it names the page, recording, files, device, or
/// threads that rows show while closed.
const SHOWN_ANSWERS: &[&str] = &[
    "mcp__plxd__create_threads",
    "mcp__plxd__delegate_task",
    "mcp__plxd__device_open",
    "mcp__plxd__html_render",
    "mcp__plxd__present_files",
    "mcp__plxd__preview_recording_stop",
    "mcp__plxd__thread_launch",
    "mcp__plxd__thread_list",
    "mcp__plxd__thread_wait",
];

/// The tools that start one of the agent's own subagents: `Agent`, once `Task`.
const SUBAGENT_TOOLS: &[&str] = &["Agent", "Task"];

/// `orchestration/threadHistory` with `outline`.
pub(super) async fn history(
    context: &Context,
    params: ThreadHistoryParams,
) -> Result<ThreadHistoryResult, ErrorObject> {
    let log = Arc::clone(&context.daemon.log);
    tokio::task::spawn_blocking(move || page(&log, &params))
        .await
        .map_err(ErrorObject::internal_error)?
        .map_err(|error| store_error(&error))
}

/// `orchestration/callDetails`.
pub(super) async fn call_details(
    context: &Context,
    params: CallDetailsParams,
) -> Result<CallDetailsResult, ErrorObject> {
    let log = Arc::clone(&context.daemon.log);
    tokio::task::spawn_blocking(move || details(&log, &params))
        .await
        .map_err(ErrorObject::internal_error)?
        .map_err(|error| store_error(&error))
}

/// Reads back from `params.before` until about a page of outlined events is in, or a full page's
/// worth of the log is read.
fn page(log: &EventLog, params: &ThreadHistoryParams) -> Result<ThreadHistoryResult, StoreError> {
    let mut before = params.before;
    let mut known = params.known_compacted;
    let mut outline = Outline::default();
    let mut events = Vec::new();
    let (mut bytes, mut read) = (0, 0);
    let more = loop {
        let (entries, more) = log.run_events_before(
            params.thread_id,
            before,
            PAGE_EVENTS,
            SNAPSHOT_PAGE_BYTES
                .saturating_sub(bytes)
                .max(MIN_READ_BYTES),
            known,
        )?;
        read += entries.iter().map(|entry| entry.bytes()).sum::<usize>();
        for event in outline.apply(entries.iter().map(|entry| logged(entry)).collect()) {
            bytes += serde_json::to_vec(&event).map_or(0, |json| json.len());
            events.push(event);
        }
        let Some(oldest) = entries.last().filter(|entry| more && entry.seq < before) else {
            break false;
        };
        before = oldest.seq;
        // The compacted turn the next read starts inside, which is in already (0052).
        known = entries
            .iter()
            .rev()
            .find(|entry| entry.compacted_from.is_some_and(|from| from < before))
            .map(|entry| entry.seq)
            .or(known);
        if bytes >= SNAPSHOT_PAGE_BYTES || read >= MAX_EVENTS_PAGE_BYTES {
            break true;
        }
    };
    events.reverse();
    Ok(ThreadHistoryResult {
        events,
        more,
        before: more.then_some(before),
        cut: outline.cut.into_iter().collect(),
    })
}

/// A page's outline as it is built, newest events first.
#[derive(Default)]
struct Outline {
    /// The calls something was left out of.
    cut: BTreeSet<String>,
    /// The subagents something is in from, and whether it names their model. The last thing each
    /// did says when.
    subagents: HashMap<String, bool>,
    /// Whether a `requestUsage` is in. Only the newest one shows.
    usage: bool,
}

impl Outline {
    /// `events`, newest first, without what a closed row doesn't show.
    fn apply(&mut self, events: Vec<LoggedEvent>) -> Vec<LoggedEvent> {
        // Whether each call's answer shows, by its tool, since a result names only its call: for a
        // subagent's own call, whether it started another. The answer to a call that isn't here
        // stays in.
        let mut shown = HashMap::new();
        for logged in &events {
            let ParallaxEvent::AgentOutput { items, .. } = &logged.event else {
                continue;
            };
            for item in items {
                let (item, tools) = match item {
                    AgentOutputItem::Subagent { item, .. } => (&**item, SUBAGENT_TOOLS),
                    item => (item, SHOWN_ANSWERS),
                };
                if let AgentOutputItem::ToolCall { call_id, name, .. } = item {
                    shown.insert(call_id.clone(), tools.contains(&name.as_str()));
                }
            }
        }
        events
            .into_iter()
            .filter_map(|mut logged| self.event(&mut logged.event, &shown).then_some(logged))
            .collect()
    }

    /// Cuts `event` down, and says whether anything of it is left to show.
    fn event(&mut self, event: &mut ParallaxEvent, shown: &HashMap<String, bool>) -> bool {
        match event {
            ParallaxEvent::AgentOutput {
                items, compacted, ..
            } => {
                let mut kept: Vec<_> = std::mem::take(items)
                    .into_iter()
                    .rev()
                    .filter_map(|item| self.item(item, shown))
                    .collect();
                kept.reverse();
                *items = kept;
                // A client pages on from a compacted turn by its `from`.
                !items.is_empty() || compacted.is_some()
            }
            // The transcript takes the run's state from its snapshot. An old one only says what
            // the run used to be, for which the pull requests it had then don't matter.
            ParallaxEvent::AgentUpdated { state, .. } => {
                state.pull_requests.clear();
                true
            }
            // The turn's last message has the same text.
            ParallaxEvent::AgentFinished { outcome, .. } => {
                if let AgentOutcome::Completed { result } = outcome {
                    *result = None;
                }
                true
            }
            // A snapshot has the latest of each, and the transcript shows none of them.
            ParallaxEvent::AgentBackground { .. }
            | ParallaxEvent::QueueUpdated { .. }
            | ParallaxEvent::PrWatches { .. }
            | ParallaxEvent::ThreadCheckpoint { .. } => false,
            _ => true,
        }
    }

    fn item(
        &mut self,
        item: AgentOutputItem,
        shown: &HashMap<String, bool>,
    ) -> Option<AgentOutputItem> {
        match item {
            AgentOutputItem::RequestUsage { .. } if std::mem::replace(&mut self.usage, true) => {
                None
            }
            AgentOutputItem::ToolResult {
                call_id,
                status,
                output: Some(output),
                images,
            } => {
                let long = output.len() > SHORT_OUTPUT && shown.get(&call_id) == Some(&false);
                if long {
                    self.cut.insert(call_id.clone());
                }
                Some(AgentOutputItem::ToolResult {
                    call_id,
                    status,
                    output: (!long).then_some(output),
                    images,
                })
            }
            AgentOutputItem::Subagent {
                call_id,
                agent_type,
                model,
                item,
            } => {
                let last = !self.subagents.contains_key(&call_id);
                let named = self.subagents.entry(call_id.clone()).or_default();
                let first_model = model.is_some() && !std::mem::replace(named, true);
                let whole = matches!(&*item, AgentOutputItem::Text { .. })
                    || matches!(&*item, AgentOutputItem::ToolCall { call_id, .. }
                        if shown.get(call_id) == Some(&true));
                if !whole {
                    self.cut.insert(call_id.clone());
                }
                // How a subagent it started ended.
                let answer = matches!(&*item, AgentOutputItem::ToolResult { call_id, .. }
                    if shown.get(call_id) != Some(&false));
                (whole || answer || last || first_model).then(|| AgentOutputItem::Subagent {
                    call_id,
                    agent_type,
                    model,
                    item: if whole {
                        item
                    } else {
                        Box::new(emptied(*item))
                    },
                })
            }
            item => Some(item),
        }
    }
}

/// `item` without its contents, where a closed row needs only that it happened.
fn emptied(item: AgentOutputItem) -> AgentOutputItem {
    match item {
        AgentOutputItem::ToolCall { call_id, name, .. } => AgentOutputItem::ToolCall {
            call_id,
            name,
            input: serde_json::Value::Null,
        },
        AgentOutputItem::ToolResult {
            call_id, status, ..
        } => AgentOutputItem::ToolResult {
            call_id,
            status,
            output: None,
            images: Vec::new(),
        },
        item => item,
    }
}

/// Reads on from `params.after` for the call's own items, until its result, or its subagent's
/// end, is in, or a page is full.
fn details(log: &EventLog, params: &CallDetailsParams) -> Result<CallDetailsResult, StoreError> {
    let mut after = params.after;
    let mut events = Vec::new();
    let (mut bytes, mut read) = (0, 0);
    // The id as the stored JSON has it. Cursor's have a newline in them.
    let quoted = serde_json::Value::from(params.call_id.as_str()).to_string();
    loop {
        let (entries, more) =
            log.run_events(params.thread_id, after, PAGE_EVENTS, SNAPSHOT_PAGE_BYTES)?;
        for entry in &entries {
            after = entry.seq;
            read += entry.bytes();
            if !entry.json.get().contains(&quoted) {
                continue;
            }
            let mut event = logged(entry);
            let ParallaxEvent::AgentOutput { items, .. } = &mut event.event else {
                continue;
            };
            items.retain(|item| of_call(item, params));
            if items.is_empty() {
                continue;
            }
            let done = items.iter().any(|item| match item {
                AgentOutputItem::SubagentFinished { .. } => true,
                AgentOutputItem::ToolResult { .. } => !params.subagent,
                _ => false,
            });
            bytes += serde_json::to_vec(&event).map_or(0, |json| json.len());
            events.push(event);
            if done {
                return Ok(CallDetailsResult { events, next: None });
            }
        }
        if !more {
            return Ok(CallDetailsResult { events, next: None });
        }
        if bytes >= SNAPSHOT_PAGE_BYTES || read >= MAX_EVENTS_PAGE_BYTES {
            let next = Some(after);
            return Ok(CallDetailsResult { events, next });
        }
    }
}

/// Whether `item` is the call itself, its result, or its subagent's. A nested subagent's call is
/// its parent's item.
fn of_call(item: &AgentOutputItem, params: &CallDetailsParams) -> bool {
    match item {
        AgentOutputItem::ToolCall { call_id, .. } | AgentOutputItem::ToolResult { call_id, .. } => {
            *call_id == params.call_id
        }
        AgentOutputItem::Subagent { call_id, item, .. } => {
            (params.subagent && *call_id == params.call_id) || of_call(item, params)
        }
        AgentOutputItem::SubagentFinished { call_id, .. } => {
            params.subagent && *call_id == params.call_id
        }
        _ => false,
    }
}

#[cfg(test)]
mod tests {
    use parallax_protocol::{
        AgentOutputItem, AgentToolStatus, CallDetailsParams, Compacted, LoggedEvent, ParallaxEvent,
        RunId, ThreadHistoryParams,
    };
    use serde_json::json;

    use super::{SNAPSHOT_PAGE_BYTES, details, page};
    use crate::event_log::EventLog;

    fn text(text: &str) -> AgentOutputItem {
        AgentOutputItem::Text {
            message_id: None,
            text: text.to_owned(),
        }
    }

    fn call(call_id: &str, name: &str) -> AgentOutputItem {
        AgentOutputItem::ToolCall {
            call_id: call_id.to_owned(),
            name: name.to_owned(),
            input: json!({}),
        }
    }

    fn result(call_id: &str, output: &str) -> AgentOutputItem {
        AgentOutputItem::ToolResult {
            call_id: call_id.to_owned(),
            status: AgentToolStatus::Ok,
            output: Some(output.to_owned()),
            images: Vec::new(),
        }
    }

    fn by_subagent(call_id: &str, item: AgentOutputItem) -> AgentOutputItem {
        AgentOutputItem::Subagent {
            call_id: call_id.to_owned(),
            agent_type: None,
            model: None,
            item: Box::new(item),
        }
    }

    fn put(log: &EventLog, run_id: RunId, items: Vec<AgentOutputItem>, from: Option<u64>) -> u64 {
        let event = ParallaxEvent::AgentOutput {
            run_id,
            items,
            compacted: from.map(|from| Compacted { from }),
        };
        log.append_in_memory(jiff::Timestamp::now(), None, event)
    }

    fn items(events: &[LoggedEvent]) -> Vec<AgentOutputItem> {
        events
            .iter()
            .flat_map(|logged| match &logged.event {
                ParallaxEvent::AgentOutput { items, .. } => items.clone(),
                _ => Vec::new(),
            })
            .collect()
    }

    /// Every outline page of `run`, oldest event first, with the calls they cut.
    fn pages(log: &EventLog, run: RunId) -> Vec<(Vec<LoggedEvent>, Vec<String>)> {
        let mut params = ThreadHistoryParams {
            thread_id: run,
            before: u64::MAX,
            chat: true,
            known_compacted: None,
            outline: true,
        };
        let mut pages = Vec::new();
        loop {
            let read = page(log, &params).unwrap();
            assert_eq!(read.more, read.before.is_some());
            // The turn the next page starts inside, as the app names it.
            let first = read
                .events
                .iter()
                .find(|logged| matches!(logged.event, ParallaxEvent::AgentOutput { .. }));
            params.known_compacted = first.map(|logged| logged.seq);
            pages.insert(0, (read.events, read.cut));
            let Some(before) = read.before else {
                return pages;
            };
            assert!(before < params.before, "a page always moves on");
            params.before = before;
        }
    }

    #[test]
    fn an_outline_leaves_out_what_a_closed_row_hides() {
        let log = EventLog::new(1_000);
        let run = RunId::generate();
        let padding = "x".repeat(2_000);
        put(&log, run, vec![result("lost", &padding)], None);
        let shown = vec![
            call("bash", "Bash"),
            call("files", "mcp__plxd__present_files"),
            call("agent", "Agent"),
            by_subagent("agent", text("Found it")),
            result("files", &padding),
            text("Done"),
        ];
        let on_opus = |item| AgentOutputItem::Subagent {
            call_id: "agent".to_owned(),
            agent_type: None,
            model: Some("opus".to_owned()),
            item: Box::new(item),
        };
        let mut turn = shown.clone();
        turn.insert(3, by_subagent("agent", call("inner", "Bash")));
        turn.insert(4, by_subagent("agent", result("inner", "short")));
        turn.extend([
            by_subagent("agent", call("nested", "Agent")),
            by_subagent("agent", result("nested", &padding)),
            on_opus(call("earlier", "Bash")),
            on_opus(call("last", "Bash")),
            by_subagent("agent", result("last", &padding)),
            result("bash", &padding),
            result("agent", "ok"),
        ]);
        put(&log, run, turn, None);
        log.append_in_memory(
            jiff::Timestamp::now(),
            None,
            ParallaxEvent::PrWatches {
                run_id: run,
                urls: Vec::new(),
            },
        );

        let [(events, cut)] = &pages(&log, run)[..] else {
            panic!("it fits one page")
        };
        let mut left = vec![result("lost", &padding)];
        left.extend(shown);
        let emptied = |call_id: &str| AgentOutputItem::ToolResult {
            call_id: call_id.to_owned(),
            status: AgentToolStatus::Ok,
            output: None,
            images: Vec::new(),
        };
        left.extend([
            by_subagent("agent", call("nested", "Agent")),
            by_subagent("agent", emptied("nested")),
            // The newest one that names its model, and the last one.
            on_opus(AgentOutputItem::ToolCall {
                call_id: "last".to_owned(),
                name: "Bash".to_owned(),
                input: json!(null),
            }),
            by_subagent("agent", emptied("last")),
            emptied("bash"),
            result("agent", "ok"),
        ]);
        assert_eq!(items(events), left, "a result with no call stays whole");
        assert_eq!(events.len(), 2, "the transcript draws nothing for a watch");
        assert_eq!(cut, &["agent", "bash"]);
    }

    #[test]
    fn outline_pages_reach_back_past_long_output_and_miss_nothing() {
        let log = EventLog::new(1_000);
        let run = RunId::generate();
        let padding = "x".repeat(SNAPSHOT_PAGE_BYTES);
        let mut said = Vec::new();
        for i in 0..40 {
            let first = log.head() + 1;
            // A turn whose rewritten row covers an event put in while it ran (0052).
            log.append_in_memory(
                jiff::Timestamp::now(),
                None,
                ParallaxEvent::PrWatches {
                    run_id: run,
                    urls: Vec::new(),
                },
            );
            let reply = text(&format!("{i} {}", "y".repeat(8 * 1024)));
            let id = format!("call-{i}");
            let turn = vec![call(&id, "Bash"), result(&id, &padding), reply.clone()];
            put(&log, run, turn, Some(first));
            said.push(reply);
        }

        let pages = pages(&log, run);
        assert!((3..=6).contains(&pages.len()), "{} pages", pages.len());
        let mut seqs = Vec::new();
        let mut replies = Vec::new();
        for (events, _) in &pages {
            let bytes = serde_json::to_vec(events).unwrap().len();
            assert!(bytes < SNAPSHOT_PAGE_BYTES * 3 / 2, "{bytes} bytes");
            seqs.extend(events.iter().map(|logged| logged.seq));
            replies.extend(items(events));
        }
        replies.retain(|item| matches!(item, AgentOutputItem::Text { .. }));
        assert!(replies == said, "{} replies", replies.len());
        assert!(seqs.is_sorted_by(|a, b| a < b), "each turn comes once");
    }

    #[test]
    fn details_have_a_call_or_all_its_subagent_did() {
        let log = EventLog::new(1_000);
        let run = RunId::generate();
        let padding = "x".repeat(SNAPSHOT_PAGE_BYTES);
        let bash = "call-0\nfc_0";
        let first = put(&log, run, vec![text("Hi"), call("agent", "Agent")], None);
        put(
            &log,
            run,
            vec![call(bash, "Bash"), result("agent", "started")],
            None,
        );
        let mut work = vec![call("agent", "Agent"), result("agent", "started")];
        for i in 0..3 {
            let did = by_subagent("agent", text(&format!("{i} {padding}")));
            put(&log, run, vec![did.clone(), text("Meanwhile")], None);
            work.push(did);
        }
        // A subagent's own subagent, whose call is the parent's item.
        let nested = by_subagent("agent", call("nested", "Agent"));
        let inner = by_subagent("nested", text("Deeper"));
        put(&log, run, vec![nested.clone(), inner.clone()], None);
        work.push(nested.clone());
        let done = AgentOutputItem::SubagentFinished {
            call_id: "agent".to_owned(),
            status: parallax_protocol::AgentSubagentStatus::Completed,
            summary: None,
        };
        put(&log, run, vec![done.clone(), result(bash, &padding)], None);
        work.push(done);
        put(&log, run, vec![by_subagent("agent", text("Late"))], None);

        let read = |call_id: &str, subagent| {
            let mut params = CallDetailsParams {
                thread_id: run,
                call_id: call_id.to_owned(),
                after: first - 1,
                subagent,
            };
            let mut all = Vec::new();
            for pages in 1.. {
                let page = details(&log, &params).unwrap();
                all.extend(items(&page.events));
                match page.next {
                    Some(next) => params.after = next,
                    None => return (all, pages),
                }
            }
            unreachable!()
        };
        assert_eq!(
            read(bash, false).0,
            [call(bash, "Bash"), result(bash, &padding)]
        );
        let (all, pages) = read("agent", true);
        assert_eq!(all, work);
        assert!(pages > 1, "a long one comes in pages");
        assert_eq!(read("nested", true).0, [nested, inner]);
    }
}
