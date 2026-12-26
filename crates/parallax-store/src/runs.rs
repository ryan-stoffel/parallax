use jiff::Timestamp;
use rusqlite::{Connection, OptionalExtension, Row, params, params_from_iter};
use uuid::Uuid;

use crate::error::StoreError;
use crate::worktree::{RawWorktree, insert_worktree};
use crate::{Store, Worktree, WorktreeFields, timestamp};

/// What an `agent/start` asked for, plus the backend routing resolved it to (#156). Only model,
/// effort, permission, context window, and fast mode change after the run is created, through
/// `agent/send` (PLX-161, PLX-163), and the backend, when `agent/send` moves the run to another
/// backend's account.
#[derive(Debug, Clone, PartialEq, Eq)]
#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts about a run, not states of one thing"
)]
pub struct RunFields {
    pub project_id: Uuid,
    pub prompt: String,
    /// The JSON of the account the request named, or `None` for the role's default.
    pub requested_account: Option<String>,
    pub policy: String,
    pub backend: String,
    /// The orchestrator thread that started the run (#195), or `None` for a client's own run.
    pub orchestrator_thread: Option<Uuid>,
    /// The run that launched this one (PLX-369, decision 0041): an orchestrator's thread for its
    /// subagents, or the parent a client named for a thread. `None` for a top-level run, and once
    /// the parent is deleted.
    pub parent: Option<Uuid>,
    /// Whether the run wakes its `parent` when a CLI process of its ends (PLX-380, decision
    /// 0025). Fixed when the run is created, except that [`Store::join_orchestrator`] sets it.
    pub notify_parent: bool,
    /// The model, effort, and permission the run asked for (PLX-97), each `None` for the CLI's
    /// default. Effort and permission are their protocol names, such as `high` and `plan`.
    pub model: Option<String>,
    pub effort: Option<String>,
    pub permission: Option<String>,
    /// The context window in tokens and fast mode the run asked for, each `None` for the CLI's
    /// default.
    pub context_window: Option<u32>,
    pub fast: Option<bool>,
    /// Whether the run forwards its CLI's permission requests to the client (PLX-222, decision
    /// 0031). Fixed when the run is created, except that [`Store::join_orchestrator`] sets it.
    pub approvals: bool,
    /// Whether the run works in its repository's own checkout, on the branch the user has out,
    /// rather than in a worktree of its own. Such a run has no worktree row. Fixed when the run is
    /// created.
    pub checkout: bool,
    /// Whether an orchestrator's child explores, such as a spike, and never lands (PLX-409,
    /// decision 0045). Fixed when the run is created.
    pub explore: bool,
}

/// A run's state, which changes as it runs.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct RunState {
    pub status: String,
    /// The account usage is charged to now: the one routing resolved, until a fallback.
    pub account_id: String,
    /// The vendor's session id, once the CLI reported it. A later run resumes it.
    pub session_id: Option<String>,
    /// Why the run failed, for people.
    pub error: Option<String>,
    /// The last commit plxd made for the run, and its stats against the worktree's base.
    pub commit_sha: Option<String>,
    pub files_changed: Option<u64>,
    pub insertions: Option<u64>,
    pub deletions: Option<u64>,
    /// How `agent/accept` merged the run, once it did (#157).
    pub accept: Option<RunAccept>,
    /// The web URLs of the pull requests linked to the run, oldest first (PLX-318). None holds a
    /// newline, since the column stores them one per line.
    pub pull_requests: Vec<String>,
    /// The run's auto-resume override (PLX-371, decision 0049), `None` for the host's setting.
    pub auto_resume: Option<bool>,
    /// When plxd resumes the run after a usage limit, while it waits.
    pub resume_at: Option<Timestamp>,
    /// How many resumes in a row had no reset time to wait for, for the backoff.
    pub resume_tries: u32,
}

/// What `agent/accept` did for a run (#157).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RunAccept {
    /// The accept's client-generated id, for its idempotency.
    pub id: Uuid,
    /// The commit the project's branch points at afterward.
    pub commit: String,
    /// The branch it went into.
    pub into: String,
    /// `fastForward`, `merge`, or `upToDate`.
    pub how: String,
}

/// A run row.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Run {
    /// Distinct backends used by this run, in first-use order.
    pub backends: Vec<String>,
    pub id: Uuid,
    pub fields: RunFields,
    pub state: RunState,
    pub created_at: Timestamp,
    pub updated_at: Timestamp,
}

const COLUMNS: &str = "id, project_id, prompt, requested_account, policy, backend, account_id, \
                       status, session_id, error, commit_sha, files_changed, insertions, \
                       deletions, created_at, updated_at, accept_id, merge_commit, \
                       merge_into, merge_how, orchestrator_thread, model, effort, permission, \
                       approvals, checkout, context_window, fast, pull_requests, parent, \
                       auto_resume, resume_at, resume_tries, notify_parent, explore, backends";

#[expect(
    clippy::struct_excessive_bools,
    reason = "independent facts about a run, not states of one thing"
)]
struct RawRun {
    backends: String,
    id: String,
    project_id: String,
    prompt: String,
    requested_account: Option<String>,
    policy: String,
    backend: String,
    account_id: String,
    status: String,
    session_id: Option<String>,
    error: Option<String>,
    commit_sha: Option<String>,
    files_changed: Option<u64>,
    insertions: Option<u64>,
    deletions: Option<u64>,
    created_at: String,
    updated_at: String,
    accept_id: Option<String>,
    merge_commit: Option<String>,
    merge_into: Option<String>,
    merge_how: Option<String>,
    orchestrator_thread: Option<String>,
    model: Option<String>,
    effort: Option<String>,
    permission: Option<String>,
    approvals: bool,
    checkout: bool,
    context_window: Option<u32>,
    fast: Option<bool>,
    pull_requests: String,
    parent: Option<String>,
    auto_resume: Option<bool>,
    resume_at: Option<String>,
    resume_tries: u32,
    notify_parent: bool,
    explore: bool,
}

impl RawRun {
    fn from_row(row: &Row<'_>) -> rusqlite::Result<Self> {
        Ok(Self {
            id: row.get(0)?,
            project_id: row.get(1)?,
            prompt: row.get(2)?,
            requested_account: row.get(3)?,
            policy: row.get(4)?,
            backend: row.get(5)?,
            account_id: row.get(6)?,
            status: row.get(7)?,
            session_id: row.get(8)?,
            error: row.get(9)?,
            commit_sha: row.get(10)?,
            files_changed: row.get(11)?,
            insertions: row.get(12)?,
            deletions: row.get(13)?,
            created_at: row.get(14)?,
            updated_at: row.get(15)?,
            accept_id: row.get(16)?,
            merge_commit: row.get(17)?,
            merge_into: row.get(18)?,
            merge_how: row.get(19)?,
            orchestrator_thread: row.get(20)?,
            model: row.get(21)?,
            effort: row.get(22)?,
            permission: row.get(23)?,
            approvals: row.get(24)?,
            checkout: row.get(25)?,
            context_window: row.get(26)?,
            fast: row.get(27)?,
            pull_requests: row.get(28)?,
            parent: row.get(29)?,
            auto_resume: row.get(30)?,
            resume_at: row.get(31)?,
            resume_tries: row.get(32)?,
            notify_parent: row.get(33)?,
            explore: row.get(34)?,
            backends: row.get(35)?,
        })
    }

    fn into_run(self) -> Result<Run, StoreError> {
        let accept = match (
            self.accept_id,
            self.merge_commit,
            self.merge_into,
            self.merge_how,
        ) {
            (Some(id), Some(commit), Some(into), Some(how)) => Some(RunAccept {
                id: Uuid::parse_str(&id)?,
                commit,
                into,
                how,
            }),
            _ => None,
        };
        Ok(Run {
            backends: if self.backends.is_empty() {
                vec![self.backend.clone()]
            } else {
                self.backends.lines().map(str::to_owned).collect()
            },
            id: Uuid::parse_str(&self.id)?,
            fields: RunFields {
                project_id: Uuid::parse_str(&self.project_id)?,
                prompt: self.prompt,
                requested_account: self.requested_account,
                policy: self.policy,
                backend: self.backend,
                orchestrator_thread: self
                    .orchestrator_thread
                    .as_deref()
                    .map(Uuid::parse_str)
                    .transpose()?,
                parent: self.parent.as_deref().map(Uuid::parse_str).transpose()?,
                notify_parent: self.notify_parent,
                model: self.model,
                effort: self.effort,
                permission: self.permission,
                context_window: self.context_window,
                fast: self.fast,
                approvals: self.approvals,
                checkout: self.checkout,
                explore: self.explore,
            },
            state: RunState {
                status: self.status,
                account_id: self.account_id,
                session_id: self.session_id,
                error: self.error,
                commit_sha: self.commit_sha,
                files_changed: self.files_changed,
                insertions: self.insertions,
                deletions: self.deletions,
                accept,
                pull_requests: self.pull_requests.lines().map(str::to_owned).collect(),
                auto_resume: self.auto_resume,
                resume_at: self
                    .resume_at
                    .as_deref()
                    .map(timestamp::parse)
                    .transpose()?,
                resume_tries: self.resume_tries,
            },
            created_at: timestamp::parse(&self.created_at)?,
            updated_at: timestamp::parse(&self.updated_at)?,
        })
    }
}

fn fetch(conn: &Connection, id: Uuid) -> Result<Option<Run>, StoreError> {
    conn.query_row(
        &format!("SELECT {COLUMNS} FROM runs WHERE id = ?1"),
        params![id.to_string()],
        RawRun::from_row,
    )
    .optional()?
    .map(RawRun::into_run)
    .transpose()
}

impl Store {
    /// Records a new run `id` in its first `state`.
    ///
    /// A run is created once: the caller looks it up first and answers a retry of `agent/start`
    /// from the existing row, so this never replaces one.
    ///
    /// # Errors
    ///
    /// [`StoreError::IdConflict`] if a run with `id` exists, or a database error.
    pub fn create_run(
        &self,
        id: Uuid,
        fields: &RunFields,
        state: &RunState,
    ) -> Result<Run, StoreError> {
        insert_run(&self.conn, id, fields, state)
    }

    /// Records a new run `id` and its worktree together, in one transaction, so neither exists
    /// without the other.
    ///
    /// # Errors
    ///
    /// [`StoreError::IdConflict`] if a run or a worktree with `id` exists, in which case
    /// nothing is written, or a database error.
    pub fn create_run_with_worktree(
        &mut self,
        id: Uuid,
        fields: &RunFields,
        state: &RunState,
        worktree: &WorktreeFields,
    ) -> Result<(Run, Worktree), StoreError> {
        let tx = self.conn.savepoint()?;
        let worktree = insert_worktree(&tx, id, worktree)?;
        let run = insert_run(&tx, id, fields, state)?;
        tx.commit()?;
        Ok((run, worktree))
    }

    /// Deletes run `id` with its worktree row, stored events, sent turns, images, wake-up state,
    /// queued messages, and questions, in one transaction: how `orchestrator/delete` (PLX-338)
    /// removes an orchestrator's run. Returns whether the run existed.
    ///
    /// # Errors
    ///
    /// A database error.
    pub fn delete_run(&mut self, id: Uuid) -> Result<bool, StoreError> {
        let tx = self.conn.savepoint()?;
        let existed = delete_run_rows(&tx, id)?;
        tx.commit()?;
        Ok(existed)
    }

    /// Reads a run.
    ///
    /// # Errors
    ///
    /// A database error, or an error if a stored id or timestamp is corrupt.
    pub fn get_run(&self, id: Uuid) -> Result<Option<Run>, StoreError> {
        fetch(&self.conn, id)
    }

    /// Every run, or `project`'s, oldest first.
    ///
    /// # Errors
    ///
    /// A database error, or an error if a stored id or timestamp is corrupt.
    pub fn list_runs(&self, project: Option<Uuid>) -> Result<Vec<Run>, StoreError> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT {COLUMNS} FROM runs
             WHERE ?1 IS NULL OR project_id = ?1
             ORDER BY created_at ASC, id ASC"
        ))?;
        stmt.query_map(params![project.map(|id| id.to_string())], RawRun::from_row)?
            .map(|row| row?.into_run())
            .collect()
    }

    /// The ids of runs whose status is one of `statuses`, oldest first.
    ///
    /// # Errors
    ///
    /// A database error, or an error if a stored id is corrupt.
    pub fn run_ids_with_status(&self, statuses: &[&str]) -> Result<Vec<Uuid>, StoreError> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT id FROM runs WHERE status IN ({})
             ORDER BY created_at ASC, id ASC",
            vec!["?"; statuses.len()].join(", ")
        ))?;
        crate::ids(&mut stmt, params_from_iter(statuses))
    }

    /// Whether any run wakes `parent` when it finishes (PLX-380).
    ///
    /// # Errors
    ///
    /// A database error.
    pub fn has_notifying_children(&self, parent: Uuid) -> Result<bool, StoreError> {
        Ok(self.conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM runs WHERE parent = ?1 AND notify_parent = 1)",
            params![parent.to_string()],
            |row| row.get(0),
        )?)
    }

    /// The runs `parent` started that are still `starting`, `running`, or `waiting` (0059's Stop
    /// cascade).
    ///
    /// # Errors
    ///
    /// A database error, or an error if a stored id is corrupt.
    pub fn running_children(&self, parent: Uuid) -> Result<Vec<Uuid>, StoreError> {
        let mut stmt = self.conn.prepare(
            "SELECT id FROM runs
             WHERE parent = ?1 AND status IN ('starting', 'running', 'waiting')
             ORDER BY created_at",
        )?;
        crate::ids(&mut stmt, params![parent.to_string()])
    }

    /// [`Store::list_runs`] with each run's worktree, `None` for a run without one, in one query
    /// for `agent/list` (PLX-450).
    ///
    /// # Errors
    ///
    /// A database error, or an error if a stored id or timestamp is corrupt.
    pub fn list_runs_with_worktrees(
        &self,
        project: Option<Uuid>,
    ) -> Result<Vec<(Run, Option<Worktree>)>, StoreError> {
        let mut stmt = self.conn.prepare(&format!(
            "SELECT r.*, w.id, w.repo_path, w.path, w.branch, w.base, w.git_dir, w.base_dirty,
                    w.created_at
             FROM (SELECT {COLUMNS} FROM runs WHERE ?1 IS NULL OR project_id = ?1) AS r
             LEFT JOIN worktrees AS w ON w.id = r.id
             ORDER BY r.created_at ASC, r.id ASC"
        ))?;
        // The worktree's columns follow the run's.
        let start = COLUMNS.split(',').count();
        let rows = stmt.query_map(params![project.map(|id| id.to_string())], |row| {
            let worktree = match row.get::<_, Option<String>>(start)? {
                Some(_) => Some(RawWorktree::at(row, start)?),
                None => None,
            };
            Ok((RawRun::from_row(row)?, worktree))
        })?;
        rows.map(|row| {
            let (run, worktree) = row?;
            Ok((
                run.into_run()?,
                worktree.map(RawWorktree::into_worktree).transpose()?,
            ))
        })
        .collect()
    }

    /// Replaces run `id`'s state and returns the updated row.
    ///
    /// # Errors
    ///
    /// [`StoreError::NotFound`] if no run has `id`, or a database error.
    pub fn update_run(&self, id: Uuid, state: &RunState) -> Result<Run, StoreError> {
        update(&self.conn, id, state)
    }

    /// Replaces run `id`'s backend, model, effort, permission, context window, and fast mode with
    /// those of `fields` (PLX-161, PLX-163), and returns the updated row. Its other fields never
    /// change.
    ///
    /// # Errors
    ///
    /// [`StoreError::NotFound`] if no run has `id`, or a database error.
    pub fn set_run_options(&self, id: Uuid, fields: &RunFields) -> Result<Run, StoreError> {
        self.run_options(id, fields, None)
    }

    /// Restores the options and provider history from before a CLI failed to start.
    ///
    /// # Errors
    ///
    /// [`StoreError::NotFound`] if no run has `id`, or a database error.
    pub fn restore_run_options(
        &self,
        id: Uuid,
        fields: &RunFields,
        backends: &[String],
    ) -> Result<Run, StoreError> {
        self.run_options(id, fields, Some(&backends.join("\n")))
    }

    fn run_options(
        &self,
        id: Uuid,
        fields: &RunFields,
        backends: Option<&str>,
    ) -> Result<Run, StoreError> {
        let changed = self.conn.execute(
            "UPDATE runs SET backends = COALESCE(?9, CASE
                WHEN backend = ?2 THEN backends
                WHEN backends = '' THEN backend || char(10) || ?2
                WHEN instr(char(10) || backends || char(10), char(10) || ?2 || char(10)) > 0 THEN backends
                ELSE backends || char(10) || ?2 END),
                             backend = ?2, model = ?3, effort = ?4, permission = ?5,
                             context_window = ?6, fast = ?7, updated_at = ?8
             WHERE id = ?1",
            params![
                id.to_string(),
                fields.backend,
                fields.model,
                fields.effort,
                fields.permission,
                fields.context_window,
                fields.fast,
                timestamp::now(),
                backends
            ],
        )?;
        updated(&self.conn, id, changed)
    }

    /// Replaces accepted run `id`'s state and deletes its worktree's row, in one transaction:
    /// `agent/accept` removed the worktree and its branch (#157).
    ///
    /// # Errors
    ///
    /// [`StoreError::NotFound`] if no run has `id`, in which case nothing is written, or a
    /// database error.
    pub fn accept_run(&mut self, id: Uuid, state: &RunState) -> Result<Run, StoreError> {
        let tx = self.conn.savepoint()?;
        let run = update(&tx, id, state)?;
        tx.execute(
            "DELETE FROM worktrees WHERE id = ?1",
            params![id.to_string()],
        )?;
        tx.commit()?;
        Ok(run)
    }

    /// Moves run `id` into Orchestrator `project` as the child of its orchestrator `parent`
    /// (decision 0042): a thread made into an orchestrator's child. Like a child the orchestrator
    /// starts, it wakes `parent` when a CLI process of its ends and asks through the inbox, so
    /// `notify_parent` and `approvals` are set. Returns the updated row.
    ///
    /// # Errors
    ///
    /// [`StoreError::NotFound`] if no run has `id`, or a database error.
    pub fn join_orchestrator(
        &self,
        id: Uuid,
        project: Uuid,
        parent: Uuid,
    ) -> Result<Run, StoreError> {
        let changed = self.conn.execute(
            "UPDATE runs SET project_id = ?2, parent = ?3, notify_parent = 1, approvals = 1,
                             updated_at = ?4
             WHERE id = ?1",
            params![
                id.to_string(),
                project.to_string(),
                parent.to_string(),
                timestamp::now()
            ],
        )?;
        updated(&self.conn, id, changed)
    }

    /// Moves run `id`, a thread [`Store::join_orchestrator`] moved into an orchestrator, back to its
    /// thread's repo entry, with no parent to wake (0114). Returns the updated row.
    ///
    /// # Errors
    ///
    /// [`StoreError::NotFound`] if no thread has `id`, or a database error.
    pub fn leave_orchestrator(&self, id: Uuid) -> Result<Run, StoreError> {
        let changed = self.conn.execute(
            "UPDATE runs SET project_id = (SELECT repo_id FROM threads WHERE id = ?1),
                             parent = NULL, notify_parent = 0, updated_at = ?2
             WHERE id = ?1 AND EXISTS (SELECT 1 FROM threads WHERE id = ?1)",
            params![id.to_string(), timestamp::now()],
        )?;
        updated(&self.conn, id, changed)
    }
}

/// Run `id` as an update that changed `changed` rows left it: [`StoreError::NotFound`] when it
/// changed none.
fn updated(conn: &Connection, id: Uuid, changed: usize) -> Result<Run, StoreError> {
    if changed == 0 {
        return Err(StoreError::NotFound { id });
    }
    fetch(conn, id)?.ok_or(StoreError::NotFound { id })
}

fn update(conn: &Connection, id: Uuid, state: &RunState) -> Result<Run, StoreError> {
    let accept = state.accept.as_ref();
    let changed = conn.execute(
        "UPDATE runs SET status = ?2, account_id = ?3, session_id = ?4, error = ?5,
                         commit_sha = ?6, files_changed = ?7, insertions = ?8,
                         deletions = ?9, updated_at = ?10, accept_id = ?11,
                         merge_commit = ?12, merge_into = ?13, merge_how = ?14,
                         pull_requests = ?15, auto_resume = ?16, resume_at = ?17,
                         resume_tries = ?18
         WHERE id = ?1",
        params![
            id.to_string(),
            state.status,
            state.account_id,
            state.session_id,
            state.error,
            state.commit_sha,
            state.files_changed,
            state.insertions,
            state.deletions,
            timestamp::now(),
            accept.map(|accept| accept.id.to_string()),
            accept.map(|accept| accept.commit.as_str()),
            accept.map(|accept| accept.into.as_str()),
            accept.map(|accept| accept.how.as_str()),
            state.pull_requests.join("\n"),
            state.auto_resume,
            state.resume_at.map(timestamp::format),
            state.resume_tries,
        ],
    )?;
    updated(conn, id, changed)
}

pub(crate) fn insert_run(
    conn: &Connection,
    id: Uuid,
    fields: &RunFields,
    state: &RunState,
) -> Result<Run, StoreError> {
    let now = timestamp::now();
    let inserted = conn.execute(
        "INSERT INTO runs (id, project_id, prompt, requested_account, policy, backend,
                           account_id, status, session_id, error, commit_sha,
                           files_changed, insertions, deletions, created_at, updated_at,
                           orchestrator_thread, model, effort, permission, approvals, checkout,
                           context_window, fast, parent, notify_parent, explore)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?15, ?16,
                 ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26)
         ON CONFLICT (id) DO NOTHING",
        params![
            id.to_string(),
            fields.project_id.to_string(),
            fields.prompt,
            fields.requested_account,
            fields.policy,
            fields.backend,
            state.account_id,
            state.status,
            state.session_id,
            state.error,
            state.commit_sha,
            state.files_changed,
            state.insertions,
            state.deletions,
            now,
            fields.orchestrator_thread.map(|id| id.to_string()),
            fields.model,
            fields.effort,
            fields.permission,
            fields.approvals,
            fields.checkout,
            fields.context_window,
            fields.fast,
            fields.parent.map(|id| id.to_string()),
            fields.notify_parent,
            fields.explore,
        ],
    )?;
    if inserted == 0 {
        return Err(StoreError::IdConflict { id });
    }
    fetch(conn, id)?.ok_or(StoreError::NotFound { id })
}

/// Deletes run `id`'s rows in every table that keeps them. None of them has a foreign key to
/// `runs`, so nothing else removes them. Its children lose their parent and its forks their fork
/// origin, so nothing points at a run that is gone (PLX-369). Returns whether the run row existed.
pub(crate) fn delete_run_rows(conn: &Connection, id: Uuid) -> Result<bool, StoreError> {
    let key = id.to_string();
    let existed = conn.execute("DELETE FROM runs WHERE id = ?1", params![key])? > 0;
    conn.execute("DELETE FROM worktrees WHERE id = ?1", params![key])?;
    conn.execute("DELETE FROM events WHERE thread_id = ?1", params![key])?;
    crate::graph::delete_graph_rows(conn, id)?;
    for table in [
        "turns",
        "images",
        "wakes",
        "queued",
        "questions",
        "landings",
        "thread_text",
    ] {
        conn.execute(
            &format!("DELETE FROM {table} WHERE run_id = ?1"),
            params![key],
        )?;
    }
    conn.execute(
        "DELETE FROM attached_seen WHERE target_run = ?1 OR source_run = ?1",
        params![key],
    )?;
    conn.execute(
        "DELETE FROM context_transfers WHERE target = ?1 OR source = ?1",
        params![key],
    )?;
    conn.execute(
        "DELETE FROM thread_lineage WHERE thread_id = ?1",
        params![key],
    )?;
    conn.execute(
        "UPDATE runs SET parent = NULL WHERE parent = ?1",
        params![key],
    )?;
    conn.execute(
        "UPDATE threads SET forked_from_run = NULL, forked_from_turn = NULL \
         WHERE forked_from_run = ?1",
        params![key],
    )?;
    Ok(existed)
}
