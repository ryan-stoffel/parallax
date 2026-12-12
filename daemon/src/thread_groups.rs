//! Thread groups (0109, PLX-1681), behind the `threadGroups` capability: named groups of threads
//! that the sidebar lists in the user's order. `threadGroup/create`, `threadGroup/update`, and
//! `threadGroup/delete` change the groups, and `thread/setGroup` puts threads in one or takes
//! them out. Each change appends one `threadGroups.changed` with every group, and `thread/list`
//! returns them. The app and the `thread_group_*` tools (`mcp/thread.rs`) both call these.

use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    ErrorKind, MAX_THREAD_GROUP_NAME_BYTES, ParallaxEvent, RunId, ThreadGroup,
    ThreadGroupCreateParams, ThreadGroupDeleteParams, ThreadGroupId, ThreadGroupUpdateParams,
    ThreadGroupsResult, ThreadSetGroupParams,
};
use uuid::Uuid;

use crate::server::Daemon;
use crate::store::Tx;
use crate::threads::{self, store, store_error};

/// A group's name as `threadGroup/create` and `threadGroup/update` take it: trimmed, 1 to
/// [`MAX_THREAD_GROUP_NAME_BYTES`] bytes.
fn check_name(name: &str) -> Result<String, ErrorObject> {
    let name = name.trim();
    if name.is_empty() || name.len() > MAX_THREAD_GROUP_NAME_BYTES {
        return Err(ErrorObject::invalid_params(format!(
            "a group's name must be 1 to {MAX_THREAD_GROUP_NAME_BYTES} bytes"
        )));
    }
    Ok(name.to_owned())
}

fn not_found(id: ThreadGroupId) -> ErrorObject {
    ErrorObject::invalid_params(format!("no thread group has id {id}"))
}

/// A stored id as the protocol's, which every id plxd stored is.
fn id<T: TryFrom<Uuid>>(stored: Uuid) -> Result<T, ErrorObject> {
    T::try_from(stored).map_err(|_| {
        ErrorObject::internal_error(format!("the stored thread group id {stored} is invalid"))
    })
}

/// Every group as the protocol's, in order.
pub(crate) fn groups(db: &parallax_store::Store) -> Result<Vec<ThreadGroup>, ErrorObject> {
    db.thread_groups()
        .map_err(|e| store_error(&e))?
        .into_iter()
        .map(|group| {
            Ok(ThreadGroup {
                id: id(group.id)?,
                name: group.name,
                threads: group
                    .threads
                    .into_iter()
                    .map(id)
                    .collect::<Result<_, _>>()?,
                created_at: group.created_at,
            })
        })
        .collect()
}

/// Appends `threadGroups.changed` with the groups as they stand, and returns them.
fn changed(db: &mut Tx) -> Result<Vec<ThreadGroup>, ErrorObject> {
    let groups = groups(db)?;
    db.stage(
        jiff::Timestamp::now(),
        None,
        ParallaxEvent::ThreadGroupsChanged {
            groups: groups.clone(),
        },
    );
    Ok(groups)
}

/// The groups as they stand, after appending `threadGroups.changed` if they aren't `before` any
/// more. A change made elsewhere that can take a thread out of its group, as deleting it does,
/// reads them first and ends with this.
pub(crate) fn changed_since(
    db: &mut Tx,
    before: &[ThreadGroup],
) -> Result<Vec<ThreadGroup>, ErrorObject> {
    let after = groups(db)?;
    if after != before {
        db.stage(
            jiff::Timestamp::now(),
            None,
            ParallaxEvent::ThreadGroupsChanged {
                groups: after.clone(),
            },
        );
    }
    Ok(after)
}

/// Fails with `threadNotFound` unless every one of `threads` exists, and with `invalidParams` for
/// one another thread started: the sidebar lists those under their parent, not in a group.
fn check_threads(db: &Tx, threads: &[RunId]) -> Result<Vec<Uuid>, ErrorObject> {
    threads
        .iter()
        .map(|run| {
            let thread = db
                .get_thread((*run).into())
                .map_err(|e| store_error(&e))?
                .ok_or_else(|| threads::thread_not_found(*run))?;
            if thread.parent.is_some() {
                return Err(ErrorObject::invalid_params(format!(
                    "another thread started thread {run}, so it can't be in a group"
                )));
            }
            Ok(thread.id)
        })
        .collect()
}

/// `threadGroup/create`: idempotent on the id.
pub(crate) async fn create(
    daemon: &Arc<Daemon>,
    params: ThreadGroupCreateParams,
) -> Result<ThreadGroupsResult, ErrorObject> {
    let ThreadGroupCreateParams {
        id: group,
        name,
        threads,
    } = params;
    let name = check_name(&name)?;
    store(daemon, move |db| {
        let error = |e| store_error(&e);
        match db.thread_group_name(group.into()).map_err(error)? {
            Some(existing) if existing == name => {
                return Ok(ThreadGroupsResult {
                    groups: groups(db)?,
                });
            }
            Some(_) => {
                return Err(ErrorObject::parallax(
                    ErrorKind::IdConflict,
                    format!("{group} is already in use"),
                ));
            }
            None => {}
        }
        let members = check_threads(db, &threads)?;
        db.add_thread_group(group.into(), &name).map_err(error)?;
        db.set_thread_group(&members, Some(group.into()), None)
            .map_err(error)?;
        Ok(ThreadGroupsResult {
            groups: changed(db)?,
        })
    })
    .await
}

/// `threadGroup/update`: renames the group, moves it among the groups, or both.
pub(crate) async fn update(
    daemon: &Arc<Daemon>,
    params: ThreadGroupUpdateParams,
) -> Result<ThreadGroupsResult, ErrorObject> {
    let ThreadGroupUpdateParams { group, name, index } = params;
    let name = name.as_deref().map(check_name).transpose()?;
    store(daemon, move |db| {
        let error = |e| store_error(&e);
        db.thread_group_name(group.into())
            .map_err(error)?
            .ok_or_else(|| not_found(group))?;
        let mut moved = false;
        if let Some(name) = &name {
            moved |= db.rename_thread_group(group.into(), name).map_err(error)?;
        }
        if let Some(index) = index {
            moved |= db
                .move_thread_group(group.into(), index as usize)
                .map_err(error)?;
        }
        Ok(ThreadGroupsResult {
            groups: if moved { changed(db)? } else { groups(db)? },
        })
    })
    .await
}

/// `threadGroup/delete`: its threads stay, in no group.
pub(crate) async fn delete(
    daemon: &Arc<Daemon>,
    params: ThreadGroupDeleteParams,
) -> Result<ThreadGroupsResult, ErrorObject> {
    store(daemon, move |db| {
        let deleted = db
            .delete_thread_group(params.group.into())
            .map_err(|e| store_error(&e))?;
        Ok(ThreadGroupsResult {
            groups: if deleted { changed(db)? } else { groups(db)? },
        })
    })
    .await
}

/// `thread/setGroup`: puts the threads in the group at `index`, or takes them out of theirs.
pub(crate) async fn set_group(
    daemon: &Arc<Daemon>,
    params: ThreadSetGroupParams,
) -> Result<ThreadGroupsResult, ErrorObject> {
    let ThreadSetGroupParams {
        threads,
        group,
        index,
    } = params;
    if threads.is_empty() {
        return Err(ErrorObject::invalid_params(
            "thread/setGroup needs a thread",
        ));
    }
    store(daemon, move |db| {
        let error = |e| store_error(&e);
        if let Some(group) = group {
            db.thread_group_name(group.into())
                .map_err(error)?
                .ok_or_else(|| not_found(group))?;
        }
        let members = check_threads(db, &threads)?;
        let before = groups(db)?;
        db.set_thread_group(&members, group.map(Uuid::from), index.map(|i| i as usize))
            .map_err(error)?;
        // A call that leaves every thread where it was appends nothing.
        Ok(ThreadGroupsResult {
            groups: changed_since(db, &before)?,
        })
    })
    .await
}
