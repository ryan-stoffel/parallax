//! A thread's tools for the sidebar's thread groups (0109, PLX-1681): `thread_group_list`,
//! `thread_group_create`, `thread_group_update`, `thread_group_delete`, and `thread_group_set`,
//! through `thread/list`, `threadGroup/*`, and `thread/setGroup`. Every caller gets them, so an
//! agent can keep the user's groups as the user can with drags.

use parallax_protocol::methods::{
    ThreadGroupCreate, ThreadGroupDelete, ThreadGroupUpdate, ThreadList, ThreadSetGroup,
};
use parallax_protocol::{
    RunId, ThreadGroupCreateParams, ThreadGroupDeleteParams, ThreadGroupId,
    ThreadGroupUpdateParams, ThreadListParams, ThreadSetGroupParams,
};
use serde::Deserialize;
use serde_json::{Value, json};

use super::thread::Binding;
use super::{object, parse, pretty, tool};

/// The tools this module serves, in [`definitions`]' order.
pub const TOOLS: &[&str] = &[
    "thread_group_list",
    "thread_group_create",
    "thread_group_update",
    "thread_group_delete",
    "thread_group_set",
];

/// The tools' definitions, in [`TOOLS`]' order.
#[must_use]
pub fn definitions() -> Vec<Value> {
    let group = json!({"type": "string", "description": "The group's id, from thread_group_list."});
    let threads =
        |what: &str| json!({"type": "array", "items": {"type": "string"}, "description": what});
    let name = json!({"type": "string", "description": "The group's name, at most 256 bytes."});
    vec![
        tool(
            "thread_group_list",
            "List the user's thread groups on this host, in the order the sidebar shows them: each one's id, name, and its threads' run ids in order. A thread is in at most one group. thread_list gives each run id's title and status.",
            object(json!({}), &[]),
            true,
        ),
        tool(
            "thread_group_create",
            "Make a thread group in the user's sidebar, last among the groups, and put threads in it. Returns the group with its id.",
            object(
                json!({
                    "name": name,
                    "threads": threads("Run ids of threads to put in it, in order. Each leaves the group it was in."),
                }),
                &["name"],
            ),
            false,
        ),
        tool(
            "thread_group_update",
            "Rename a thread group, move it among the groups, or both. Only the fields you pass change.",
            object(
                json!({
                    "group": group,
                    "name": name,
                    "index": {"type": "integer", "minimum": 0, "description": "Its new place among the groups, from 0. Past the end is last."},
                }),
                &["group"],
            ),
            false,
        ),
        tool(
            "thread_group_delete",
            "Delete a thread group. Its threads stay, in no group. Returns the groups left.",
            object(json!({"group": group}), &["group"]),
            false,
        ),
        tool(
            "thread_group_set",
            "Put threads in a thread group, each leaving the group it was in, or with no group, take them out of their groups. A thread another thread started can't be in one. A pinned thread still lists under the pins, and an archived or snoozed one in its drawer, until that ends. Returns every group as it stands.",
            object(
                json!({
                    "threads": threads("Run ids of the threads, in the order they go in."),
                    "group": group,
                    "index": {"type": "integer", "minimum": 0, "description": "Where they go among the group's other threads, from 0. Omit for last."},
                }),
                &["threads"],
            ),
            false,
        ),
    ]
}

#[derive(Deserialize)]
struct CreateArgs {
    name: String,
    #[serde(default)]
    threads: Vec<RunId>,
}

#[derive(Deserialize)]
struct UpdateArgs {
    group: ThreadGroupId,
    name: Option<String>,
    index: Option<u32>,
}

#[derive(Deserialize)]
struct DeleteArgs {
    group: ThreadGroupId,
}

#[derive(Deserialize)]
struct SetArgs {
    threads: Vec<RunId>,
    group: Option<ThreadGroupId>,
    index: Option<u32>,
}

/// Runs tool `name`, one of [`TOOLS`].
///
/// # Errors
///
/// What went wrong, for the model.
pub async fn call(binding: &Binding, name: &str, arguments: Value) -> Result<String, String> {
    let plxd = &binding.plxd;
    match name {
        "thread_group_list" => {
            let listed = plxd.call::<ThreadList>(ThreadListParams {}).await?;
            Ok(pretty(&listed.groups))
        }
        "thread_group_create" => {
            let CreateArgs { name, threads } = parse(arguments)?;
            let id = ThreadGroupId::generate();
            let made = plxd
                .call::<ThreadGroupCreate>(ThreadGroupCreateParams { id, name, threads })
                .await?;
            Ok(pretty(&made.groups.iter().find(|group| group.id == id)))
        }
        "thread_group_update" => {
            let UpdateArgs { group, name, index } = parse(arguments)?;
            if name.is_none() && index.is_none() {
                return Err("give a name or an index".to_owned());
            }
            let updated = plxd
                .call::<ThreadGroupUpdate>(ThreadGroupUpdateParams { group, name, index })
                .await?;
            Ok(pretty(
                &updated.groups.iter().find(|listed| listed.id == group),
            ))
        }
        "thread_group_delete" => {
            let DeleteArgs { group } = parse(arguments)?;
            let left = plxd
                .call::<ThreadGroupDelete>(ThreadGroupDeleteParams { group })
                .await?;
            Ok(pretty(&left.groups))
        }
        "thread_group_set" => {
            let SetArgs {
                threads,
                group,
                index,
            } = parse(arguments)?;
            let set = plxd
                .call::<ThreadSetGroup>(ThreadSetGroupParams {
                    threads,
                    group,
                    index,
                })
                .await?;
            Ok(pretty(&set.groups))
        }
        _ => Err(format!("unknown tool: {name}")),
    }
}
