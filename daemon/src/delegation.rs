//! Delegation (0063, PLX-648), as T3 Code's `delegate_task`, `create_threads`, and
//! `t3_thread_merge_back`.
//!
//! `task/delegate` starts a thread in its owner's workspace. It runs as a checkout thread whose
//! folder is the owner's worktree ([`workdir`]), so plxd never commits it or removes that
//! worktree for it. With a `completionWake` it is a task the owner delegated: its child, lineage
//! `subagent`, whose end wakes the owner by [`wakes`]' rule. Without one it is a top-level thread
//! beside it (`create_threads`). Its mode can't need less approval than the owner's, a no-write
//! thread (an orchestrator) can't share its workspace, and the owner must be running a
//! turn, as T3's must. Only threads in a repo entry share theirs: an orchestrator's runs
//! start children through their orchestrator. At most [`MAX_SHARED_RUNNING`] such threads run at
//! once on a host ([`Slots`]). A shared worktree is never removed while a thread works in it
//! ([`busy_users`] for Accept, [`on_delete`] for Delete).
//!
//! `task/status` reads a task and records what its parent did with it: read its result, which
//! acknowledges it, cancelled it, which disposes of it, or stopped waiting on it, which turns
//! `settled_only` into `always`.
//!
//! `thread/mergeBack` records a pending `merge_back` context transfer. The target's next message
//! carries the source's conversation since the fork, or all of it for a child, through the
//! attached-thread path (0047), and recording what that message read consumes the transfer.

use std::collections::HashMap;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use jiff::Timestamp;
use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AccountChoice, AgentEffort, AgentPermission, AgentStatus, CompletionWake, DelegatedTask,
    ErrorKind, ParallaxEvent, RunId, ScopeId, TaskDelegateParams, TaskDelivery, TaskStatusParams,
    ThreadMergeBackParams, ThreadMergeBackResult, ThreadStartResult,
};
use parallax_store::{Lineage, Store, ThreadFields};
use serde::{Deserialize, Serialize};
use tokio::sync::{OwnedSemaphorePermit, Semaphore};
use uuid::Uuid;

use crate::agents::{self, NewRun, NewThread, RunOptions};
use crate::server::Daemon;
use crate::store::store_error;
use crate::threads::store;

/// A delegated task's relationship to its parent, as T3's lineage names it.
const SUBAGENT: &str = "subagent";

/// The type of the context transfer `thread/mergeBack` records.
const MERGE_BACK: &str = "merge_back";

/// The most threads in shared worktrees, delegated tasks and `create_threads` threads, that run
/// at once on a host: a departure from T3, which has no cap, for the host's memory (0063).
const MAX_SHARED_RUNNING: u8 = 8;

/// Why a shared thread can't start a turn now.
fn capacity_error() -> ErrorObject {
    ErrorObject::parallax(
        ErrorKind::RunNotResumable,
        format!(
            "{MAX_SHARED_RUNNING} threads already run in shared worktrees on this host, the most \
             at once; wait for one to end, through its wake-up or task_status, then try again"
        ),
    )
}

/// The host's [`MAX_SHARED_RUNNING`] slots for turns of threads in shared worktrees (0063), the
/// one count of them. A turn holds one from its start to its end. A new thread reserves its first
/// turn's slot when it is made, so a full host refuses it then. A turn that can wait, a queued
/// message, a wake-up, or a resume, joins one line, and a freed slot goes to the turn that has
/// waited longest: Tokio's semaphore hands released permits to its waiters in order, and
/// `try_acquire` takes only what none of them waits for.
pub(crate) struct Slots {
    free: Arc<Semaphore>,
    /// How many turns wait in line.
    waiting: Arc<AtomicUsize>,
    /// The slots new threads reserved, until their first turn takes them.
    reserved: Mutex<HashMap<RunId, OwnedSemaphorePermit>>,
}

impl Default for Slots {
    fn default() -> Self {
        Self {
            free: Arc::new(Semaphore::new(usize::from(MAX_SHARED_RUNNING))),
            waiting: Arc::default(),
            reserved: Mutex::default(),
        }
    }
}

impl Slots {
    /// `run`'s reserved slot, else a free one no turn waits for, else the refusal.
    pub(crate) fn take(&self, run: RunId) -> Result<OwnedSemaphorePermit, ErrorObject> {
        if let Some(slot) = self.reserved().remove(&run) {
            return Ok(slot);
        }
        Arc::clone(&self.free)
            .try_acquire_owned()
            .map_err(|_| capacity_error())
    }

    /// A place in line, which resolves to a slot. Dropping it leaves the line.
    pub(crate) fn wait(
        &self,
    ) -> impl Future<Output = OwnedSemaphorePermit> + Send + Sync + 'static {
        struct InLine(Arc<AtomicUsize>);
        impl Drop for InLine {
            fn drop(&mut self) {
                self.0.fetch_sub(1, Ordering::Relaxed);
            }
        }
        self.waiting.fetch_add(1, Ordering::Relaxed);
        let in_line = InLine(Arc::clone(&self.waiting));
        let free = Arc::clone(&self.free);
        async move {
            let _in_line = in_line;
            free.acquire_owned()
                .await
                .expect("the slots are never closed")
        }
    }

    /// Whether a turn waits in line, so one that holds a slot gives it up before its next turn.
    pub(crate) fn contended(&self) -> bool {
        self.waiting.load(Ordering::Relaxed) > 0
    }

    /// Reserves `slot` for `run`'s next turn.
    pub(crate) fn reserve(&self, run: RunId, slot: OwnedSemaphorePermit) {
        self.reserved().insert(run, slot);
    }

    /// Frees `run`'s reservation, if its turn never took it.
    pub(crate) fn unreserve(&self, run: RunId) {
        self.reserved().remove(&run);
    }

    fn reserved(&self) -> std::sync::MutexGuard<'_, HashMap<RunId, OwnedSemaphorePermit>> {
        self.reserved
            .lock()
            .unwrap_or_else(std::sync::PoisonError::into_inner)
    }
}

/// A lineage row's payload: the worktree the thread works in, and for a delegated task, how its
/// end reaches its parent.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Payload {
    /// `None` when the owner works in its repository's own checkout.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    worktree: Option<Shared>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    task: Option<Task>,
}

/// A worktree threads share: its repository, folder, and branch, kept with each thread in it so
/// the last one can remove it once its owner is gone.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Shared {
    pub repo_path: String,
    pub path: String,
    pub branch: String,
}

/// A delegated task's wake policy and delivery.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Task {
    completion_wake: CompletionWake,
    #[serde(default)]
    delivery: TaskDelivery,
}

/// `lineage`'s payload. One plxd can't read is empty.
fn payload(lineage: &Lineage) -> Payload {
    serde_json::from_str(&lineage.payload).unwrap_or_default()
}

/// Stores `payload` as `lineage`'s and saves the row for `run`.
fn save_payload(
    db: &Store,
    run: Uuid,
    lineage: &mut Lineage,
    payload: &Payload,
) -> Result<(), ErrorObject> {
    lineage.payload = serde_json::to_string(payload).map_err(ErrorObject::internal_error)?;
    db.put_lineage(run, lineage).map_err(|e| store_error(&e))
}

/// Whether a run in `status` is running a turn.
fn in_turn(status: AgentStatus) -> bool {
    matches!(status, AgentStatus::Starting | AgentStatus::Running)
}

/// `task/delegate`: see the module documentation. Idempotent on the run id.
pub(crate) async fn delegate(
    daemon: Arc<Daemon>,
    params: TaskDelegateParams,
) -> Result<ThreadStartResult, ErrorObject> {
    let TaskDelegateParams {
        run_id,
        owner,
        prompt,
        title,
        account,
        model,
        effort,
        permission,
        completion_wake,
    } = params;
    crate::methods::check_message("prompt", &prompt, &[])?;
    if completion_wake == Some(CompletionWake::Unknown) {
        return Err(ErrorObject::invalid_params("unknown completionWake"));
    }
    let title = title
        .as_deref()
        .map(crate::threads::check_title)
        .transpose()?
        .flatten();
    let task = completion_wake.map(|completion_wake| Task {
        completion_wake,
        delivery: TaskDelivery::Pending,
    });
    let (row, scope, inserted) = store(&daemon, move |db| claim(db, run_id, owner, task)).await?;
    let started = async {
        // A new thread's first turn takes its slot now, or the thread isn't made.
        if inserted {
            let slot = daemon.agents.shared_slots.take(run_id)?;
            daemon.agents.shared_slots.reserve(run_id, slot);
        }
        let options = inherit(&row, account.as_ref(), model, effort, permission)
            .map_err(ErrorObject::invalid_params)?;
        let new = NewRun {
            run_id,
            scope,
            prompt,
            images: Vec::new(),
            attachments: crate::agents::attached::Attachments::default(),
            account: Some(
                account.unwrap_or_else(|| agents::session_account(&row.state.account_id)),
            ),
            orchestrator_thread: None,
            notify: task.is_some(),
            options,
            // As a thread the user starts: it asks the app (0034).
            approvals: true,
            explore: false,
            thread: Some(NewThread {
                scratch: None,
                branch_slug: None,
                checkout: true,
                git_ref: None,
                parent: task.map(|_| owner),
                fields: ThreadFields {
                    forked_from: None,
                    title,
                },
                fork: None,
                work: None,
            }),
        };
        agents::create(Arc::clone(&daemon), new).await
    }
    .await;
    let created = match started {
        Ok(created) => created,
        Err(error) => {
            forget(&daemon, run_id, inserted).await;
            return Err(error);
        }
    };
    let thread = created
        .thread
        .as_ref()
        .ok_or_else(|| ErrorObject::internal_error("a new thread has no thread row"))?;
    Ok(ThreadStartResult {
        thread: crate::threads::thread_entry(thread)?,
        run: created.run,
    })
}

/// A new thread's options: those asked for, else the owner `row`'s. Its model and effort carry over
/// only to its own backend, which maps them. Its mode carries over to any (0041), and creating the
/// run refuses one the backend lacks. Refuses a mode that needs less approval than the owner's.
fn inherit(
    row: &parallax_store::Run,
    account: Option<&AccountChoice>,
    model: Option<String>,
    effort: Option<AgentEffort>,
    permission: Option<AgentPermission>,
) -> Result<RunOptions, String> {
    let fields = &row.fields;
    let same_backend = match account {
        None => true,
        Some(AccountChoice::Subscription { backend }) => *backend == fields.backend,
        Some(_) => false,
    };
    let theirs = fields
        .permission
        .as_deref()
        .and_then(agents::convert::option_value);
    let inherited = |value: Option<&str>| {
        value
            .and_then(agents::convert::option_value)
            .filter(|_| same_backend)
    };
    let permission = permission.or(theirs);
    check_mode(theirs, permission)?;
    Ok(RunOptions {
        model: model.or_else(|| fields.model.clone().filter(|_| same_backend)),
        effort: effort.or_else(|| inherited(fields.effort.as_deref())),
        permission,
        context_window: None,
        fast: None,
    })
}

/// Whether run `owner`, in `scope`, may delegate a task into its workspace as [`claim`] checks it,
/// before or after `owner` is recorded. One that can't starts children with `thread_launch`.
pub(crate) fn can_delegate(
    db: &Store,
    owner: RunId,
    scope: ScopeId,
) -> Result<bool, parallax_store::StoreError> {
    let writes = db
        .get_run(owner.into())?
        .is_none_or(|row| row.fields.policy != agents::NO_WRITE);
    Ok(writes && db.get_repo(scope.into())?.is_some())
}

/// Checks that `owner` can share its workspace with new thread `run_id`, and records its lineage
/// unless a retry did: the owner's row, its repo entry, and whether this inserted it. The
/// lineage names the worktree's owner, which is `owner`'s own owner when it shares one too.
fn claim(
    db: &Store,
    run_id: RunId,
    owner: RunId,
    task: Option<Task>,
) -> Result<(parallax_store::Run, ScopeId, bool), ErrorObject> {
    let error = |error| store_error(&error);
    let row = db
        .get_run(owner.into())
        .map_err(error)?
        .ok_or_else(|| agents::run_not_found(owner))?;
    let thread = db.get_thread(owner.into()).map_err(error)?;
    let in_repo = match &thread {
        Some(thread) => db.get_repo(thread.repo_id).map_err(error)?.is_some(),
        None => false,
    };
    if !in_repo {
        return Err(ErrorObject::invalid_params(format!(
            "thread {owner} is an orchestrator's run: it starts children through its orchestrator"
        )));
    }
    if row.fields.policy == agents::NO_WRITE {
        return Err(ErrorObject::invalid_params(format!(
            "thread {owner} can't write, so no thread can work in its workspace"
        )));
    }
    // A retry may come after the owner's turn ended.
    let retry = db.get_run(run_id.into()).map_err(error)?.is_some();
    if !retry && !in_turn(agents::snapshot(&row, None)?.status) {
        return Err(ErrorObject::invalid_params(format!(
            "thread {owner} isn't running a turn: threads start in its workspace from inside \
             one"
        )));
    }
    let (root, worktree) = match db.lineage(owner.into()).map_err(error)? {
        Some(lineage) if lineage.workspace_of.is_some() => {
            (lineage.workspace_of, payload(&lineage).worktree)
        }
        _ => {
            let worktree = db.get_worktree(owner.into()).map_err(error)?;
            let shared = worktree.map(|worktree| Shared {
                repo_path: worktree.repo_path,
                path: worktree.path,
                branch: worktree.branch,
            });
            (Some(owner.into()), shared)
        }
    };
    let conflict = |why: &str| {
        Err(ErrorObject::parallax(
            ErrorKind::IdConflict,
            format!("run {run_id} {why}"),
        ))
    };
    // A retry finds the lineage it made; another owner's, or none, is a different thread.
    let inserted = match db.lineage(run_id.into()).map_err(error)? {
        Some(existing) if existing.workspace_of == root => false,
        Some(_) => return conflict("exists in another thread's workspace"),
        None if retry => return conflict("exists and isn't a thread in a shared workspace"),
        None => {
            let lineage = Lineage {
                relationship: task.map(|_| SUBAGENT.to_owned()),
                workspace_of: root,
                payload: serde_json::to_string(&Payload { worktree, task })
                    .map_err(ErrorObject::internal_error)?,
            };
            db.put_lineage(run_id.into(), &lineage).map_err(error)?;
            true
        }
    };
    let scope = ScopeId::try_from(row.fields.project_id)
        .map_err(|_| ErrorObject::internal_error("a stored repo entry id is invalid"))?;
    Ok((row, scope, inserted))
}

/// Drops the lineage `delegate` `inserted` for `run_id`, and its slot, when no run was made for
/// it.
async fn forget(daemon: &Daemon, run_id: RunId, inserted: bool) {
    if !inserted {
        return;
    }
    daemon.agents.shared_slots.unreserve(run_id);
    let _ = store(daemon, move |db| {
        if db
            .get_run(run_id.into())
            .map_err(|e| store_error(&e))?
            .is_none()
        {
            db.delete_lineage(run_id.into())
                .map_err(|e| store_error(&e))?;
        }
        Ok(())
    })
    .await;
}

/// `task/status`: see the module documentation. A task another thread delegated, or a thread that
/// isn't a task, is `runNotFound`, as T3's `task_not_found`.
pub(crate) async fn status(
    daemon: &Daemon,
    params: TaskStatusParams,
) -> Result<DelegatedTask, ErrorObject> {
    let TaskStatusParams {
        parent,
        task_id,
        acknowledge,
        completion_wake,
        dispose,
    } = params;
    if completion_wake == Some(CompletionWake::Unknown) {
        return Err(ErrorObject::invalid_params("unknown completionWake"));
    }
    store(daemon, move |db| {
        let error = |error| store_error(&error);
        let not_found = || {
            ErrorObject::parallax(
                ErrorKind::RunNotFound,
                format!("thread {parent} delegated no task {task_id}"),
            )
        };
        let row = db.get_run(task_id.into()).map_err(error)?;
        let lineage = db.lineage(task_id.into()).map_err(error)?;
        let (Some(row), Some(mut lineage)) = (row, lineage) else {
            return Err(not_found());
        };
        let mut stored = payload(&lineage);
        let mut task = match stored.task {
            Some(task) if row.fields.parent == Some(parent.into()) => task,
            _ => return Err(not_found()),
        };
        let worktree = db.get_worktree(task_id.into()).map_err(error)?;
        let run = agents::snapshot(&row, worktree.as_ref())?;
        let before = task;
        if let Some(wake) = completion_wake {
            task.completion_wake = wake;
        }
        if task.delivery == TaskDelivery::Pending {
            if dispose {
                task.delivery = TaskDelivery::Disposed;
            } else if acknowledge && ended(run.status) {
                task.delivery = TaskDelivery::Acknowledged;
            }
        }
        if task != before {
            stored.task = Some(task);
            save_payload(db, task_id.into(), &mut lineage, &stored)?;
        }
        Ok(DelegatedTask {
            task_id,
            parent,
            completion_wake: task.completion_wake,
            delivery: task.delivery,
            run,
        })
    })
    .await
}

/// Whether a run in `status` has ended a turn and waits for nothing.
fn ended(status: AgentStatus) -> bool {
    !matches!(
        status,
        AgentStatus::Starting | AgentStatus::Running | AgentStatus::Waiting
    )
}

/// How a delegated task's end reaches its parent (T3's rule): `None` when nothing should wake
/// it, because the parent read or cancelled the task, or the task is `settled_only` and the
/// parent's turn is running, which waits on it. `Some(true)` for a task, `Some(false)` for any
/// other child, which always wakes it.
pub(crate) fn wakes(db: &Store, child: Uuid, parent: Uuid) -> Result<Option<bool>, ErrorObject> {
    let error = |error| store_error(&error);
    let Some(lineage) = db.lineage(child).map_err(error)? else {
        return Ok(Some(false));
    };
    let Some(task) = payload(&lineage).task else {
        return Ok(Some(false));
    };
    if task.delivery != TaskDelivery::Pending {
        return Ok(None);
    }
    if task.completion_wake == CompletionWake::SettledOnly
        && let Some(parent) = db.get_run(parent).map_err(error)?
        && in_turn(agents::snapshot(&parent, None)?.status)
    {
        return Ok(None);
    }
    Ok(Some(true))
}

/// Of `tasks`, the ones whose end no longer wakes their parent: read or cancelled since.
pub(crate) fn quiet(db: &Store, tasks: &[Uuid]) -> Result<Vec<Uuid>, ErrorObject> {
    let mut quiet = Vec::new();
    for &task in tasks {
        let pending = db
            .lineage(task)
            .map_err(|e| store_error(&e))?
            .and_then(|lineage| payload(&lineage).task)
            .is_none_or(|task| task.delivery == TaskDelivery::Pending);
        // A task on another computer has a row of its own (0101).
        let remote_pending = db
            .remote_run(task)
            .map_err(|e| store_error(&e))?
            .is_none_or(|row| row.delivery == pending_name());
        if !pending || !remote_pending {
            quiet.push(task);
        }
    }
    Ok(quiet)
}

/// [`TaskDelivery::Pending`], as a remote run's row stores it.
fn pending_name() -> String {
    agents::convert::option_name(TaskDelivery::Pending).unwrap_or_default()
}

/// Whether a remote run's end wakes its parent, by [`wakes`]' rule (0101): not after the parent
/// read or cancelled the task, nor for a `settled_only` task while the parent's turn runs, which
/// waits on it.
pub(crate) fn remote_wakes(
    db: &Store,
    row: &parallax_store::RemoteRun,
) -> Result<bool, ErrorObject> {
    if row.delivery != pending_name() {
        return Ok(false);
    }
    if row.completion_wake
        == agents::convert::option_name(CompletionWake::SettledOnly).unwrap_or_default()
        && let Some(parent) = db.get_run(row.parent).map_err(|e| store_error(&e))?
        && in_turn(agents::snapshot(&parent, None)?.status)
    {
        return Ok(false);
    }
    Ok(true)
}

/// The folder a checkout thread works in (0063): the worktree it shares, or else `scope`'s
/// checkout. Fails with `notARepository` for an orchestrator with no repo (0093).
pub(crate) fn workdir(db: &Store, scope: ScopeId, run: Uuid) -> Result<String, ErrorObject> {
    workdir_repo(db, scope, run)?.ok_or_else(|| {
        ErrorObject::parallax(
            ErrorKind::NotARepository,
            format!("orchestrator {scope} has no repo"),
        )
    })
}

/// [`workdir`], with `None` for an orchestrator with no repo.
pub(crate) fn workdir_repo(
    db: &Store,
    scope: ScopeId,
    run: Uuid,
) -> Result<Option<String>, ErrorObject> {
    let lineage = db.lineage(run).map_err(|e| store_error(&e))?;
    match lineage
        .as_ref()
        .and_then(|lineage| payload(lineage).worktree)
    {
        None => crate::threads::scope_repo(db, scope),
        Some(shared) if std::path::Path::new(&shared.path).is_dir() => Ok(Some(shared.path)),
        Some(shared) => Err(ErrorObject::parallax(
            ErrorKind::WorktreeFailed,
            format!(
                "thread {run} works in the worktree at {}, which is gone; start a new thread \
                 instead",
                shared.path
            ),
        )),
    }
}

/// The threads in `owner`'s worktree that are starting, running, or waiting to resume, which
/// Accept must not pull it from under (0063).
pub(crate) fn busy_users(db: &Store, owner: Uuid) -> Result<Vec<Uuid>, ErrorObject> {
    let busy = [
        agents::convert::STARTING,
        agents::convert::RUNNING,
        agents::convert::WAITING,
    ];
    Ok(db
        .shared_users(owner)
        .map_err(|e| store_error(&e))?
        .into_iter()
        .filter(|(_, status)| busy.contains(&status.as_str()))
        .map(|(id, _)| id)
        .collect())
}

/// Refuses, with `mergeRefused`, to accept `run` while [`busy_users`] work in its worktree.
pub(crate) async fn check_accept(daemon: &Daemon, run: RunId) -> Result<(), ErrorObject> {
    let users = store(daemon, move |db| busy_users(db, run.into())).await?;
    if users.is_empty() {
        return Ok(());
    }
    let users: Vec<String> = users.iter().map(ToString::to_string).collect();
    Err(ErrorObject::parallax(
        ErrorKind::MergeRefused,
        format!(
            "threads {} still work in run {run}'s worktree; wait for them to finish, or stop \
             them, then accept",
            users.join(", ")
        ),
    ))
}

/// Whether any thread, busy or not, works in `run`'s worktree.
pub(crate) async fn has_users(daemon: &Daemon, run: RunId) -> Result<bool, ErrorObject> {
    store(daemon, move |db| {
        Ok(!db
            .shared_users(run.into())
            .map_err(|e| store_error(&e))?
            .is_empty())
    })
    .await
}

/// What deleting `thread` means for a shared worktree (0063): whether other threads still work
/// in its own, which then stays, and the shared worktree it was the last to work in after its
/// owner went, which goes with it.
pub(crate) fn on_delete(db: &Store, thread: Uuid) -> Result<(bool, Option<Shared>), ErrorObject> {
    let error = |error| store_error(&error);
    let used = !db.shared_users(thread).map_err(error)?.is_empty();
    let Some(lineage) = db.lineage(thread).map_err(error)? else {
        return Ok((used, None));
    };
    let (Some(owner), Some(shared)) = (lineage.workspace_of, payload(&lineage).worktree) else {
        return Ok((used, None));
    };
    let last = db.get_run(owner).map_err(error)?.is_none()
        && db
            .shared_users(owner)
            .map_err(error)?
            .iter()
            .all(|(id, _)| *id == thread);
    Ok((used, last.then_some(shared)))
}

/// Disposes of every pending task `parent` delegated, as `task_cancel` does, so a held Stop drops
/// the wake-ups its stopped tasks would owe (0063).
pub(crate) fn dispose_tasks(db: &Store, parent: Uuid) -> Result<(), ErrorObject> {
    let error = |error| store_error(&error);
    for task in db.tasks_of(parent).map_err(error)? {
        let Some(mut lineage) = db.lineage(task).map_err(error)? else {
            continue;
        };
        let mut stored = payload(&lineage);
        let Some(pending) = stored
            .task
            .as_mut()
            .filter(|task| task.delivery == TaskDelivery::Pending)
        else {
            continue;
        };
        pending.delivery = TaskDelivery::Disposed;
        save_payload(db, task, &mut lineage, &stored)?;
    }
    Ok(())
}

/// `thread/mergeBack`: see the module documentation. `source` must be a fork of `target`, or its
/// child, and have run a turn of its own since.
pub(crate) async fn merge_back(
    daemon: &Daemon,
    params: ThreadMergeBackParams,
) -> Result<ThreadMergeBackResult, ErrorObject> {
    let ThreadMergeBackParams { source, target } = params;
    let (base, forked) = store(daemon, move |db| {
        let error = |error| store_error(&error);
        let thread = db.get_thread(source.into()).map_err(error)?;
        let row = db.get_run(source.into()).map_err(error)?;
        let (Some(thread), Some(row)) = (thread, row) else {
            return Err(ErrorObject::parallax(
                ErrorKind::ThreadNotFound,
                format!("no thread has run id {source}"),
            ));
        };
        let forked = thread
            .fields
            .forked_from
            .is_some_and(|from| from.run == Uuid::from(target));
        if !forked && row.fields.parent != Some(target.into()) {
            return Err(ErrorObject::invalid_params(format!(
                "thread {source} is neither a fork nor a child of thread {target}"
            )));
        }
        if db.get_run(target.into()).map_err(error)?.is_none() {
            return Err(agents::run_not_found(target));
        }
        let base = db
            .attached_seen(target.into(), source.into())
            .map_err(error)?;
        Ok((base, forked))
    })
    .await?;
    let events = agents::logged_events(daemon, source).await?;
    // Through its last output: an event that isn't the conversation, as a checkpoint captured
    // after its turn (0062), is nothing new to merge.
    let Some(last) = events
        .iter()
        .rev()
        .find(|event| matches!(event.event, ParallaxEvent::AgentOutput { .. }))
        .map(|event| event.seq)
    else {
        return Err(nothing_new(source));
    };
    // A fork's log starts with the conversation it copied: the delta starts at its own first turn.
    let start = if forked && base.is_none() {
        let turns = own_turns(daemon, source).await?;
        let first = events.iter().position(|event| {
            matches!(&event.event, ParallaxEvent::AgentOutput { items, .. }
                if items.iter().any(|item| matches!(item,
                    parallax_protocol::AgentOutputItem::TurnStarted { turn_id: Some(turn), .. }
                        if turns.contains(&Uuid::from(*turn)))))
        });
        match first {
            Some(0) => Some(0),
            Some(index) => Some(events[index - 1].seq),
            None => return Err(nothing_new(source)),
        }
    } else {
        None
    };
    if base.is_some_and(|seen| seen >= last) {
        return Err(nothing_new(source));
    }
    let id = Uuid::now_v7();
    store(daemon, move |db| {
        let error = |error| store_error(&error);
        if let Some(start) = start {
            db.record_attached_seen(target.into(), &[(source.into(), start)])
                .map_err(error)?;
        }
        db.add_context_transfer(
            id,
            MERGE_BACK,
            source.into(),
            target.into(),
            last,
            Timestamp::now(),
        )
        .map_err(error)
    })
    .await?;
    Ok(ThreadMergeBackResult {
        transfer_id: id.hyphenated().to_string(),
    })
}

fn nothing_new(source: RunId) -> ErrorObject {
    ErrorObject::invalid_params(format!(
        "thread {source} has no turn of its own to merge back yet"
    ))
}

/// The ids of the turns `run` recorded itself, which a fork's copied ones aren't.
async fn own_turns(daemon: &Daemon, run: RunId) -> Result<Vec<Uuid>, ErrorObject> {
    store(daemon, move |db| {
        Ok(db
            .run_turns(run.into())
            .map_err(|e| store_error(&e))?
            .into_iter()
            .map(|(turn, _)| turn)
            .collect())
    })
    .await
}

/// Refuses a child `mode` that needs less approval than `theirs`, its parent's or owner's (0041):
/// the message the agent sees. No mode means Edit.
pub(crate) fn check_mode(
    theirs: Option<AgentPermission>,
    mode: Option<AgentPermission>,
) -> Result<(), String> {
    let theirs = theirs.unwrap_or(AgentPermission::Edit);
    let child = mode.unwrap_or(AgentPermission::Edit);
    if reach(child).is_some_and(|child| reach(theirs) >= Some(child)) {
        return Ok(());
    }
    let name = |mode| agents::convert::option_name(mode).unwrap_or_default();
    Err(format!(
        "you run in {} mode, so a thread you launch, fork, or delegate to can't run in {}, which \
         needs less approval",
        name(theirs),
        name(child)
    ))
}

/// How much `mode` lets a run do without asking, least first, or `None` for a mode this plxd
/// doesn't know.
fn reach(mode: AgentPermission) -> Option<u8> {
    match mode {
        AgentPermission::Plan => Some(0),
        AgentPermission::Manual => Some(1),
        AgentPermission::Edit => Some(2),
        AgentPermission::Auto => Some(3),
        AgentPermission::Bypass => Some(4),
        AgentPermission::Unknown => None,
    }
}

#[cfg(test)]
mod tests {
    use parallax_protocol::AgentPermission::{Auto, Bypass, Edit, Manual, Plan, Unknown};

    use super::check_mode;

    #[test]
    fn a_child_never_needs_less_approval_than_its_parent() {
        assert!(check_mode(Some(Auto), Some(Edit)).is_ok());
        assert!(check_mode(Some(Auto), Some(Auto)).is_ok());
        assert!(check_mode(None, None).is_ok(), "both default to Edit");
        assert!(check_mode(Some(Manual), Some(Plan)).is_ok());
        assert!(check_mode(Some(Edit), Some(Bypass)).is_err());
        assert!(check_mode(Some(Plan), None).is_err(), "Edit is above Plan");
        assert!(check_mode(Some(Bypass), Some(Unknown)).is_err());
    }
}
