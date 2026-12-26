//! Memory end to end (PLX-405, decision 0044): the app's `memory/*` methods, which write as the
//! user, and the memory tools of `plxd mcp --thread`, by the caller's role: only an orchestrator
//! writes, and a child's presented files never follow a symlink.

use std::sync::{Arc, Mutex};
use std::time::Duration;

use parallax_protocol::jsonrpc::{ErrorObject, INVALID_PARAMS};
use parallax_protocol::methods::{
    AgentFile, AgentFileWrite, AgentList, AgentSend, ContextAddFile, ContextList, ContextRead,
    ContextRemoveFile, ContextSaveArtifact, ContextWrite, HostUpload, InboxList, MemoryDelete,
    MemoryList, MemoryPropose, MemoryRead, MemoryWrite, RepoAdd,
};
use parallax_protocol::{
    AgentFileParams, AgentFileSide, AgentFileWriteParams, AgentListParams, AgentOutputItem,
    AgentRun, AgentStatus, ContextAddFileParams, ContextListParams, ContextReadParams,
    ContextRemoveFileParams, ContextSaveArtifactParams, ContextWriteId, ContextWriteParams,
    ErrorKind, HostUploadParams, InboxKind, InboxListParams, MemoryDeleteParams, MemoryFile,
    MemoryKind, MemoryListParams, MemoryProposeParams, MemoryReadParams, MemoryReadResult,
    MemoryScope, MemoryWriteParams, Orchestrator, Repo, RepoAddParams, RepoId, RunId, ScopeId,
    TurnId,
};
use plxd::backend::RunRequest;
use plxd::backend::fake::Step;
use serde_json::json;

use crate::agents::{
    Conn, Host, create, decode_base64, end_turn, fake, init, items, orchestrator_params, real_repo,
    send_params, until, updated_to,
};
use crate::mcp::{Mcp, mcp_command};
use crate::orchestrator::{plan, roles, spawn};
use crate::support::{kind, temp_dir};

fn write(scope: MemoryScope, path: &str, content: &str, title: Option<&str>) -> MemoryWriteParams {
    MemoryWriteParams {
        scope,
        path: path.to_owned(),
        content: content.to_owned(),
        title: title.map(str::to_owned),
        source: None,
        from: None,
    }
}

async fn files(client: &mut Conn, scope: MemoryScope) -> Vec<MemoryFile> {
    client
        .call::<MemoryList>(MemoryListParams { scope })
        .await
        .unwrap()
        .files
}

async fn paths(client: &mut Conn, scope: MemoryScope) -> Vec<String> {
    let files = files(client, scope).await;
    files.into_iter().map(|file| file.path).collect()
}

async fn read(
    client: &mut Conn,
    scope: MemoryScope,
    path: &str,
) -> Result<MemoryReadResult, ErrorObject> {
    let path = path.to_owned();
    client
        .call::<MemoryRead>(MemoryReadParams {
            scope,
            path,
            from: None,
        })
        .await
}

async fn delete(client: &mut Conn, scope: MemoryScope, path: &str) {
    let path = path.to_owned();
    client
        .call::<MemoryDelete>(MemoryDeleteParams { scope, path })
        .await
        .unwrap();
}

/// A run's proposal, as a thread's tools send it.
fn proposal(from: RunId, scope: MemoryScope, title: &str) -> MemoryProposeParams {
    MemoryProposeParams {
        from,
        scope,
        kind: Some(MemoryKind::Gotcha),
        title: title.to_owned(),
        content: "Details.".to_owned(),
        replaces: None,
    }
}

/// A repo entry for a new repository outside the data folder, which `_repos` keeps.
async fn repo(client: &mut Conn) -> (Repo, tempfile::TempDir) {
    let repos = temp_dir();
    let path = real_repo(repos.path()).to_str().unwrap().to_owned();
    let id = RepoId::generate();
    let added = client.call::<RepoAdd>(RepoAddParams { id, path }).await;
    (added.unwrap().repo, repos)
}

async fn tools(host: &Host, run: RunId) -> Mcp {
    let run = run.to_string();
    Mcp::spawn(mcp_command(host.dir.path(), &["--thread", &run])).await
}

/// The names `mcp`'s `tools/list` gives, but the device tools (PLX-640) and the schedule and
/// pull request tools (0063) every caller gets last.
async fn names(mcp: &mut Mcp) -> Vec<String> {
    let listed = mcp.request("tools/list", json!({})).await;
    let mut names: Vec<String> = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .map(|tool| tool["name"].as_str().unwrap().to_owned())
        .collect();
    let last = [
        plxd::mcp::html::TOOLS,
        plxd::mcp::files::TOOLS,
        plxd::mcp::preview::TOOLS,
        plxd::mcp::device::TOOLS,
        plxd::mcp::triggers::TOOLS,
        plxd::mcp::groups::TOOLS,
        plxd::mcp::delegation::TOOLS,
        plxd::mcp::COMPUTER_TOOLS,
    ]
    .concat();
    let devices = names.split_off(names.len() - last.len());
    assert_eq!(devices, last, "every caller's last tools");
    names
}

/// An orchestrator whose orchestrator has finished its first turn, and whose children hang.
async fn orchestrator_with_orchestrator(
    seen: &Arc<Mutex<Vec<RunRequest>>>,
) -> (Host, Conn, Orchestrator, AgentRun) {
    let turn = |result: &str| vec![init("orchestrator-1"), end_turn(result)];
    let backends = roles(
        vec![init("worker-1"), Step::Hang],
        vec![turn("Planned."), turn("Noted.")],
        seen,
    );
    let host = Host::start(temp_dir(), backends);
    let (mut client, project) = host.orchestrator_client().await;
    let orchestrator = plan(&mut client, project.id).await;
    until(&mut client, updated_to(AgentStatus::Completed)).await;
    (host, client, project, orchestrator)
}

/// The app writes an entry as the user, with plxd's header, and lists, reads, and deletes it. The
/// board isn't memory.
#[tokio::test]
async fn the_app_writes_reads_lists_and_deletes_an_entry_as_the_user() {
    let host = Host::start(temp_dir(), fake(vec![init("s-1"), end_turn("Done.")]));
    let mut client = host.client().await;
    let project = create(&mut client, orchestrator_params(host.dir.path())).await;
    let scope = MemoryScope::Orchestrator { id: project.id };
    let path = "memory/decision/vitest.md";

    let refused = client
        .call::<MemoryWrite>(write(scope, path, "Body.", None))
        .await
        .unwrap_err();
    assert_eq!(refused.code, INVALID_PARAMS, "an entry needs a title");
    let body = "We moved off Jest.\n";
    let written = client
        .call::<MemoryWrite>(write(scope, path, body, Some("Use Vitest")))
        .await
        .unwrap()
        .file;
    assert_eq!(written.kind, Some(MemoryKind::Decision));
    assert_eq!(written.title.as_deref(), Some("Use Vitest"));
    assert_eq!(written.writer.as_deref(), Some("user"));
    assert_eq!(written.source.as_deref(), Some("user"));
    let folder = host.dir.path().join("context").join(project.id.to_string());
    let on_disk = std::fs::read_to_string(folder.join(path)).unwrap();
    let header = "Kind: decision\nTitle: Use Vitest\nSource: user\nDate: ";
    assert!(on_disk.starts_with(header), "{on_disk}");
    assert!(on_disk.ends_with("Writer: user\n\nWe moved off Jest.\n"));

    let brief = write(scope, "brief.md", "# Goal\n", None);
    client.call::<MemoryWrite>(brief).await.unwrap();
    client
        .call::<ContextWrite>(ContextWriteParams {
            id: ContextWriteId::generate(),
            project: project.id,
            path: "plan.md".to_owned(),
            content: "Board".to_owned(),
            writer: None,
        })
        .await
        .unwrap();
    assert_eq!(paths(&mut client, scope).await, ["brief.md", path]);
    let entry = read(&mut client, scope, path).await.unwrap();
    assert_eq!(entry.content, body);
    assert_eq!(entry.file.title.as_deref(), Some("Use Vitest"));

    delete(&mut client, scope, path).await;
    let gone = read(&mut client, scope, path).await.unwrap_err();
    assert_eq!(kind(&gone), ErrorKind::ContextNotFound);
    host.server.stop().await;
}

/// You lives in `context/you`, a repo entry's memory in its own folder, and paths outside 0044's
/// layout and unknown scopes are refused.
#[tokio::test]
async fn the_you_and_repo_scopes_take_memory_and_bad_paths_are_refused() {
    let host = Host::start(temp_dir(), fake(vec![init("s-1"), end_turn("Done.")]));
    let mut client = host.client().await;
    let tabs = write(
        MemoryScope::You,
        "memory/preference/tabs.md",
        "Tabs.",
        Some("Tabs"),
    );
    client.call::<MemoryWrite>(tabs).await.unwrap();
    let you = host
        .dir
        .path()
        .join("context/you/memory/preference/tabs.md");
    assert!(you.is_file());

    let (repo, _repos) = repo(&mut client).await;
    let scope = MemoryScope::Repo { id: repo.id };
    let auth = write(scope, "knowledge/auth.md", "How auth works.", None);
    client.call::<MemoryWrite>(auth).await.unwrap();
    assert_eq!(paths(&mut client, scope).await, ["knowledge/auth.md"]);

    for bad in [
        "notes.md",
        "../x.md",
        "history/run.md",
        "proposals/x.md",
        "memory/other/x.md",
    ] {
        let refused = client
            .call::<MemoryWrite>(write(scope, bad, "x", Some("X")))
            .await
            .unwrap_err();
        assert_eq!(refused.code, INVALID_PARAMS, "{bad}");
    }
    let id = ScopeId::generate();
    let scope = MemoryScope::Orchestrator { id };
    let missing = client
        .call::<MemoryList>(MemoryListParams { scope })
        .await
        .unwrap_err();
    assert_eq!(kind(&missing), ErrorKind::OrchestratorNotFound);
    let id = RepoId::generate();
    let scope = MemoryScope::Repo { id };
    let missing = client
        .call::<MemoryList>(MemoryListParams { scope })
        .await
        .unwrap_err();
    assert_eq!(kind(&missing), ErrorKind::RepoNotFound);
    host.server.stop().await;
}

/// Only the orchestrator writes, and its write adds a `learned` inbox item. Its child has no
/// `memory_write`, and plxd refuses one in its name. Only the user writes the brief.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn only_the_orchestrator_writes_and_its_write_adds_a_learned_item() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (host, mut client, project, orchestrator) = orchestrator_with_orchestrator(&seen).await;
    let scope = MemoryScope::Orchestrator { id: project.id };

    let mut curator = tools(&host, orchestrator.id).await;
    let offered = names(&mut curator).await;
    assert_eq!(
        offered[offered.len() - 3..],
        ["memory_read", "memory_propose", "memory_write"]
    );
    let written = curator
        .ok(
            "memory_write",
            json!({"path": "memory/gotcha/flaky.md", "title": "CI is flaky", "content": "Retry."}),
        )
        .await;
    assert_eq!(
        written["writer"],
        format!("orchestrator {}", orchestrator.id)
    );
    let params = InboxListParams {
        orchestrator: project.id,
    };
    let inbox = client.call::<InboxList>(params).await.unwrap().items;
    let learned = inbox.iter().find(|item| item.kind == InboxKind::Learned);
    let learned = learned.expect("a learned item");
    assert_eq!(learned.run, orchestrator.id);
    assert!(learned.text.contains("CI is flaky"), "{}", learned.text);

    let child = spawn(&mut client, &orchestrator, "Fix the build.").await;
    let mut of_child = tools(&host, child).await;
    let offered = names(&mut of_child).await;
    assert_eq!(
        offered[offered.len() - 2..],
        ["memory_read", "memory_propose"]
    );
    let call =
        json!({"name": "memory_write", "arguments": {"path": "brief.md", "content": "Mine."}});
    let refused = of_child.request("tools/call", call).await;
    assert_eq!(refused["error"]["code"], -32602, "{refused}");
    let as_child = MemoryWriteParams {
        from: Some(child),
        ..write(scope, "brief.md", "Mine.", None)
    };
    let refused = client.call::<MemoryWrite>(as_child).await.unwrap_err();
    assert_eq!(refused.code, INVALID_PARAMS);
    assert!(refused.message.contains("only an orchestrator"));
    let listed = of_child.ok("memory_read", json!({})).await;
    assert_eq!(listed["files"][0]["path"], "memory/gotcha/flaky.md");

    // 0044: the user writes or approves the brief, so the orchestrator proposes it.
    let brief = json!({"path": "brief.md", "content": "Mine."});
    let refused = curator.refused("memory_write", brief).await;
    assert!(
        refused.contains("only the user writes the brief"),
        "{refused}"
    );
    let as_orchestrator = MemoryWriteParams {
        from: Some(orchestrator.id),
        ..write(scope, "brief.md", "Mine.", None)
    };
    let refused = client.call::<MemoryWrite>(as_orchestrator).await;
    assert_eq!(refused.unwrap_err().code, INVALID_PARAMS);
    let childs_brief = MemoryProposeParams {
        kind: None,
        ..proposal(child, scope, "Brief")
    };
    let refused = client.call::<MemoryPropose>(childs_brief).await;
    assert_eq!(
        refused.unwrap_err().code,
        INVALID_PARAMS,
        "an orchestrator's alone"
    );
    host.server.stop().await;
}

/// `run`'s worktree, once it has one.
async fn child_folder(client: &mut Conn, run: RunId) -> std::path::PathBuf {
    loop {
        let runs = client
            .call::<AgentList>(AgentListParams { project: None })
            .await
            .unwrap()
            .runs;
        let found = runs.into_iter().find(|found| found.id == run).unwrap();
        if let Some(path) = found.worktree_path {
            return std::path::PathBuf::from(path);
        }
        tokio::time::sleep(Duration::from_millis(50)).await;
    }
}

/// PLX-941: a symlink in the child's folder is never followed, so it can't copy a file from
/// outside into the orchestrator.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn a_symlinked_source_is_never_saved_as_an_artifact() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (host, mut client, project, orchestrator) = orchestrator_with_orchestrator(&seen).await;
    let child = spawn(&mut client, &orchestrator, "Take a screenshot.").await;
    let folder = child_folder(&mut client, child).await;
    let outside = temp_dir();
    std::fs::write(outside.path().join("secret.png"), b"secret").unwrap();
    std::os::unix::fs::symlink(outside.path().join("secret.png"), folder.join("link.png")).unwrap();
    std::os::unix::fs::symlink(outside.path(), folder.join("linked")).unwrap();

    for path in ["link.png", "linked/secret.png"] {
        let save = ContextSaveArtifactParams {
            run_id: child,
            path: path.to_owned(),
        };
        let refused = client.call::<ContextSaveArtifact>(save).await;
        assert_eq!(refused.unwrap_err().code, INVALID_PARAMS, "{path}");
    }
    let listed = client
        .call::<ContextList>(ContextListParams {
            project: project.id,
        })
        .await
        .unwrap()
        .files;
    assert!(
        listed
            .iter()
            .all(|file| !file.path.starts_with("artifacts/")),
        "{listed:?}"
    );
    host.server.stop().await;
}

/// `present_files` for an orchestrator refuses each of `paths`, and says what to do instead.
async fn refuses_to_show(boss: &mut Mcp, paths: &[String]) {
    for path in paths {
        let why = boss
            .refused("present_files", json!({"paths": [path]}))
            .await;
        assert!(
            why.contains(path) && why.contains("ask the thread that has it to call present_files"),
            "{why}"
        );
    }
}

/// What `agent/file` answers for `path` in `run`'s files.
async fn working(client: &mut Conn, run: RunId, path: &str) -> Result<Vec<u8>, ErrorObject> {
    let params = AgentFileParams {
        run_id: run,
        path: path.to_owned(),
        side: AgentFileSide::Working,
        size_only: None,
        offset: Some(0),
        length: Some(1024),
        hash: None,
    };
    let read = client.call::<AgentFile>(params).await?;
    assert!(read.exists, "{path}");
    Ok(decode_base64(&read.content.unwrap()))
}

/// An orchestrator shows what its threads presented, and a file of its own, as the copies saved in
/// its shared context, which last past the worktrees they came from and a restart.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_orchestrator_shows_its_threads_files_after_their_worktrees_are_gone() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (host, mut client, project, orchestrator) = orchestrator_with_orchestrator(&seen).await;
    let child = spawn(&mut client, &orchestrator, "Take a screenshot.").await;
    let folder = child_folder(&mut client, child).await;
    std::fs::create_dir(folder.join("shots")).unwrap();
    std::fs::write(folder.join("shots/after.png"), b"\x89PNG after").unwrap();
    std::fs::write(folder.join("report.pdf"), b"%PDF-1.7").unwrap();
    let mut worker = tools(&host, child).await;
    let mut boss = tools(&host, orchestrator.id).await;

    let listed = boss.request("tools/list", json!({})).await;
    let tool = listed["result"]["tools"]
        .as_array()
        .unwrap()
        .iter()
        .find(|tool| tool["name"] == "present_files")
        .unwrap();
    let description = tool["description"].as_str().unwrap();
    assert!(description.contains("artifacts/<thread>/"), "{description}");

    // Not presented yet, so not the orchestrator's to show.
    let unpresented = folder.join("report.pdf").to_str().unwrap().to_owned();
    refuses_to_show(&mut boss, &[unpresented]).await;

    let made = json!({"paths": ["shots/after.png", "report.pdf"]});
    worker.ok("present_files", made).await;
    let context = host.dir.path().join("context").join(project.id.to_string());
    let shot = format!("artifacts/{child}/shots/after.png");
    let report = format!("artifacts/{child}/report.pdf");
    // By its whole path, as `ls` in the shared context gives it, or its path there.
    let whole = context.join(&shot).to_str().unwrap().to_owned();
    let shown = boss
        .ok("present_files", json!({"paths": [whole, report]}))
        .await;
    assert_eq!(
        shown["presentedFiles"],
        json!([
            {"path": shot, "name": "after.png", "kind": "png"},
            {"path": report, "name": "report.pdf", "kind": "pdf"},
        ])
    );

    // A file of its own, whose worktree is cleaned before each of its CLI processes.
    let own = host
        .dir
        .path()
        .join("coordinators")
        .join(project.id.to_string())
        .join("chart.png");
    std::fs::write(&own, b"\x89PNG chart").unwrap();
    let shown = boss
        .ok("present_files", json!({"paths": ["chart.png"]}))
        .await;
    let chart = format!("artifacts/{}/chart.png", orchestrator.id);
    assert_eq!(shown["presentedFiles"][0]["path"], chart.as_str());

    std::fs::remove_file(&own).unwrap();
    std::fs::remove_dir_all(&folder).unwrap();
    drop((worker, boss, client));
    let host = host
        .restart(fake(vec![init("s-1"), end_turn("Done.")]))
        .await;
    let mut client = host.client().await;
    for (path, bytes) in [
        (&shot, &b"\x89PNG after"[..]),
        (&report, b"%PDF-1.7"),
        (&chart, b"\x89PNG chart"),
    ] {
        let read = working(&mut client, orchestrator.id, path).await;
        assert_eq!(read.unwrap(), bytes, "{path}");
    }
    host.server.stop().await;
}

/// An orchestrator reaches its own `artifacts/` and its working folder, and nothing else: not the
/// rest of its shared context, another orchestrator's files, or anything a symlink or `..` names.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn an_orchestrator_shows_no_file_outside_its_own() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let (host, mut client, project, orchestrator) = orchestrator_with_orchestrator(&seen).await;
    let outside = temp_dir();
    std::fs::write(outside.path().join("secret.png"), b"secret").unwrap();
    let other = create(&mut client, orchestrator_params(outside.path())).await;
    let contexts = host.dir.path().join("context");
    let context = contexts.join(project.id.to_string());
    let others = contexts.join(other.id.to_string()).join("artifacts/t");
    std::fs::create_dir_all(&others).unwrap();
    std::fs::write(others.join("theirs.png"), b"theirs").unwrap();
    std::fs::create_dir_all(context.join("artifacts/t")).unwrap();
    std::fs::write(context.join("plan.md"), b"the plan").unwrap();
    let link = std::os::unix::fs::symlink::<std::path::PathBuf, _>;
    let planted = context.join("artifacts/t");
    link(outside.path().join("secret.png"), planted.join("link.png")).unwrap();
    link(outside.path().to_owned(), planted.join("linked")).unwrap();
    link(others.join("theirs.png"), planted.join("theirs.png")).unwrap();
    let own = host.dir.path().join("coordinators");
    let own = own.join(project.id.to_string());
    link(outside.path().join("secret.png"), own.join("own.png")).unwrap();

    // Paths in its own files that lead out of them, which `agent/file` refuses too.
    let climbing = [
        "artifacts/t/link.png".to_owned(),
        "artifacts/t/linked/secret.png".to_owned(),
        "artifacts/t/theirs.png".to_owned(),
        "artifacts/../plan.md".to_owned(),
        format!("artifacts/../../{}/artifacts/t/theirs.png", other.id),
        format!("../{}/artifacts/t/theirs.png", other.id),
        "plan.md".to_owned(),
        "own.png".to_owned(),
    ];
    for path in &climbing {
        let read = working(&mut client, orchestrator.id, path).await;
        assert_eq!(read.unwrap_err().code, INVALID_PARAMS, "{path}");
    }
    let whole = |path: std::path::PathBuf| path.to_str().unwrap().to_owned();
    let mut boss = tools(&host, orchestrator.id).await;
    refuses_to_show(&mut boss, &climbing).await;
    refuses_to_show(
        &mut boss,
        &[
            whole(outside.path().join("secret.png")),
            whole(others.join("theirs.png")),
            whole(context.join("plan.md")),
            whole(planted.join("link.png")),
            whole(planted.join("theirs.png")),
            whole(planted.join("linked/secret.png")),
            whole(own.join("own.png")),
            "artifacts/t/missing.png".to_owned(),
        ],
    )
    .await;

    // Reading is all it gets there.
    std::fs::write(planted.join("mine.png"), b"mine").unwrap();
    let write = AgentFileWriteParams {
        run_id: orchestrator.id,
        path: "artifacts/t/mine.png".to_owned(),
        content: "Y2hhbmdlZA==".to_owned(),
        expected_sha256: None,
    };
    let refused = client.call::<AgentFileWrite>(write).await;
    assert_eq!(refused.unwrap_err().code, INVALID_PARAMS);
    host.server.stop().await;
}

/// Uploads a file named `name` as the app does, and returns its path on the host.
async fn upload(client: &mut Conn, name: &str) -> String {
    let params = HostUploadParams {
        name: name.to_owned(),
        // "%PDF", which isn't text.
        data: "JVBERv8=".to_owned(),
        upload_id: None,
        offset: None,
        last: None,
    };
    client.call::<HostUpload>(params).await.unwrap().path
}

/// 0111: what the user says and adds when they create an orchestrator reaches the orchestrator, in
/// its system prompt, and each child, in its first message.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_brief_and_the_users_files_reach_an_orchestrator_and_its_children() {
    let seen = Arc::new(Mutex::new(Vec::new()));
    let backends = roles(
        vec![init("worker-1"), Step::Hang],
        vec![vec![init("orchestrator-1"), end_turn("Planned.")]],
        &seen,
    );
    let host = Host::start(temp_dir(), backends);
    let (mut client, project) = host.orchestrator_client().await;
    let scope = MemoryScope::Orchestrator { id: project.id };
    let brief = write(scope, "brief.md", "Bring p95 under 200 ms.", None);
    client.call::<MemoryWrite>(brief).await.unwrap();
    let uploaded = upload(&mut client, "spec.pdf").await;
    let add = |upload: &str, path: &str| ContextAddFileParams {
        project: project.id,
        upload: upload.to_owned(),
        path: path.to_owned(),
    };
    // Twice, as a retry sends it.
    for _ in 0..2 {
        let params = add(&uploaded, "design/spec.pdf");
        let added = client.call::<ContextAddFile>(params).await.unwrap().file;
        assert_eq!(
            (added.path.as_str(), added.size),
            ("files/design/spec.pdf", 5)
        );
    }

    let orchestrator = plan(&mut client, project.id).await;
    until(&mut client, updated_to(AgentStatus::Completed)).await;
    spawn(&mut client, &orchestrator, "Cache the slowest query.").await;
    let folder = host.dir.path().join("context").join(project.id.to_string());
    let listed = format!("in {}", folder.join("files/").display());
    {
        let seen = seen.lock().unwrap();
        let instructions = seen[0].instructions.as_deref().unwrap();
        let child = seen[1].prompt.as_str();
        for text in [instructions, child] {
            assert!(text.contains("Bring p95 under 200 ms."), "{text}");
            assert!(text.contains(&listed), "{text}");
            assert!(text.contains("\n- design/spec.pdf"), "{text}");
        }
    }

    let remove = |path: &str| ContextRemoveFileParams {
        project: project.id,
        path: path.to_owned(),
    };
    let brief = client.call::<ContextRemoveFile>(remove("brief.md")).await;
    assert_eq!(
        brief.unwrap_err().code,
        INVALID_PARAMS,
        "not the user's file"
    );
    for _ in 0..2 {
        let params = remove("files/design/spec.pdf");
        let left = client.call::<ContextRemoveFile>(params).await.unwrap();
        assert!(left.files.iter().all(|file| file.path == "brief.md"));
    }
    assert!(!folder.join("files/design").exists());
    host.server.stop().await;
}

/// 0112: the user's instructions reach the orchestrator, in its system prompt, and each child, in
/// its first message, ahead of the brief. Only the user writes them, only for an orchestrator, and
/// only up to 32 KiB.
#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn the_users_instructions_reach_every_thread_and_only_the_user_writes_them() {
    const TEXT: &str = "Write tests first.";
    let seen = Arc::new(Mutex::new(Vec::new()));
    let backends = roles(
        vec![init("worker-1"), Step::Hang],
        vec![vec![init("orchestrator-1"), end_turn("Planned.")]],
        &seen,
    );
    let host = Host::start(temp_dir(), backends);
    let (mut client, project) = host.orchestrator_client().await;
    let scope = MemoryScope::Orchestrator { id: project.id };
    for (path, content) in [
        ("instructions.md", TEXT),
        ("brief.md", "Bring p95 under 200 ms."),
    ] {
        let params = write(scope, path, content, None);
        client.call::<MemoryWrite>(params).await.unwrap();
    }
    assert_eq!(
        paths(&mut client, scope).await,
        ["brief.md", "instructions.md"]
    );
    assert_eq!(
        read(&mut client, scope, "instructions.md")
            .await
            .unwrap()
            .content,
        TEXT
    );

    let orchestrator = plan(&mut client, project.id).await;
    until(&mut client, updated_to(AgentStatus::Completed)).await;
    spawn(&mut client, &orchestrator, "Cache the slowest query.").await;
    {
        let seen = seen.lock().unwrap();
        let system = seen[0].instructions.as_deref().unwrap();
        for text in [system, seen[1].prompt.as_str()] {
            let instructions = text.find(TEXT).unwrap_or_else(|| panic!("{text}"));
            assert!(instructions < text.find("Bring p95").unwrap(), "{text}");
        }
    }

    let mut curator = tools(&host, orchestrator.id).await;
    let mine = json!({"path": "instructions.md", "content": "Mine."});
    let refused = curator.refused("memory_write", mine.clone()).await;
    assert!(refused.contains("only the user writes"), "{refused}");
    // Each of these opens `instructions.md` on macOS, whose file system folds case by Unicode's rules.
    for path in [
        "instructions.md",
        "INSTRUCTIONS.md",
        "inſtructions.md",
        "inﬆructions.md",
    ] {
        let mine = json!({"path": path, "content": "Mine."});
        let refused = curator.refused("write_context", mine).await;
        assert!(refused.contains("other than brief.md"), "{refused}");
    }
    let board = json!({"path": "noteſ.md", "content": "Mine."});
    let refused = curator.refused("write_context", board).await;
    assert!(refused.contains("status board"), "{refused}");

    let too_long = "x".repeat(32 * 1024 + 1);
    let (repo, _dir) = repo(&mut client).await;
    for (scope, content) in [
        (scope, too_long.as_str()),
        (MemoryScope::You, TEXT),
        (MemoryScope::Repo { id: repo.id }, TEXT),
    ] {
        let params = write(scope, "instructions.md", content, None);
        let refused = client.call::<MemoryWrite>(params).await.unwrap_err();
        assert_eq!(refused.code, INVALID_PARAMS, "{}", refused.message);
    }
    let params = write(scope, "instructions.md", &too_long[1..], None);
    client.call::<MemoryWrite>(params).await.unwrap();
    delete(&mut client, scope, "instructions.md").await;
    assert_eq!(paths(&mut client, scope).await, ["brief.md"]);
    host.server.stop().await;
}

/// 0111: only a file the user uploaded is copied in, and only under `files/`.
#[tokio::test]
async fn an_orchestrator_takes_only_uploaded_files_under_its_own_folder() {
    let host = Host::start(temp_dir(), fake(vec![init("s-1"), end_turn("Done.")]));
    let mut client = host.client().await;
    let project = create(&mut client, orchestrator_params(host.dir.path())).await;
    let uploaded = upload(&mut client, "a.pdf").await;
    let outside = temp_dir();
    let secret = outside.path().join("secret.pdf");
    std::fs::write(&secret, b"secret").unwrap();
    let secret = secret.to_str().unwrap();
    for (upload, path) in [
        (secret, "a.pdf"),
        (uploaded.as_str(), "../a.pdf"),
        (uploaded.as_str(), ".env"),
        (uploaded.as_str(), ""),
    ] {
        let params = ContextAddFileParams {
            project: project.id,
            upload: upload.to_owned(),
            path: path.to_owned(),
        };
        let refused = client.call::<ContextAddFile>(params).await;
        assert_eq!(refused.unwrap_err().code, INVALID_PARAMS, "{path}");
    }

    // One that isn't text is only read in slices.
    let params = ContextAddFileParams {
        project: project.id,
        upload: uploaded,
        path: "a.pdf".to_owned(),
    };
    let added = client.call::<ContextAddFile>(params).await.unwrap().file;
    let read = client
        .call::<ContextRead>(ContextReadParams {
            project: project.id,
            path: added.path.clone(),
        })
        .await
        .unwrap_err();
    assert_eq!(read.code, INVALID_PARAMS);
    assert!(read.message.contains("context/readBytes"), "{read:?}");
    let folder = host.dir.path().join("context").join(project.id.to_string());
    let long = folder.join("files/long.txt");
    std::fs::write(&long, "a".repeat(512 * 1024 + 1)).unwrap();
    let read = client
        .call::<ContextRead>(ContextReadParams {
            project: project.id,
            path: "files/long.txt".to_owned(),
        })
        .await;
    assert_eq!(read.unwrap_err().code, INVALID_PARAMS);
}

/// 0111: a session keeps the system prompt it started with, so a brief the user changes after that
/// goes ahead of their next message, once.
#[tokio::test]
async fn a_brief_changed_while_an_orchestrator_is_idle_goes_with_the_next_message() {
    let script = vec![
        init("orchestrator-1"),
        end_turn("Planned."),
        Step::AwaitFollowUp,
        end_turn("On it."),
        Step::AwaitFollowUp,
        end_turn("Noted."),
        Step::AwaitFollowUp,
        end_turn("Done."),
        Step::Hang,
    ];
    let host = Host::start(temp_dir(), fake(script));
    let (mut client, project) = host.orchestrator_client().await;
    let scope = MemoryScope::Orchestrator { id: project.id };
    let brief = |content: &str| write(scope, "brief.md", content, None);
    client
        .call::<MemoryWrite>(brief("Ship by May."))
        .await
        .unwrap();
    let run = plan(&mut client, project.id).await;
    until(&mut client, updated_to(AgentStatus::Completed)).await;

    client
        .call::<MemoryWrite>(brief("Ship by June."))
        .await
        .unwrap();
    let mut heard = Vec::new();
    // A command has to come first in its message, so the note waits for the next one.
    for text in ["/goal Ship it.", "Carry on.", "And now?"] {
        client
            .call::<AgentSend>(send_params(run.id, TurnId::generate(), text))
            .await
            .unwrap();
        let events = until(&mut client, updated_to(AgentStatus::Completed)).await;
        heard.extend(items(&events).into_iter().filter_map(|item| match item {
            AgentOutputItem::Text { text, .. } => Some(text),
            _ => None,
        }));
    }
    let [goal, first, second] = heard.as_slice() else {
        panic!("{heard:?}");
    };
    assert_eq!(goal, "/goal Ship it.");
    assert!(first.contains("Ship by June."), "{first}");
    assert!(first.ends_with("Carry on."), "{first}");
    assert_eq!(second, "And now?");
    host.server.stop().await;
}
