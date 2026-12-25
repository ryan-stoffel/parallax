//! Framing, cancellation, and connections that end in the middle of things.

use std::time::Duration;

use parallax_protocol::framing::MAX_FRAME_BYTES;
use parallax_protocol::jsonrpc::{
    CancelRequestParams, INVALID_REQUEST, PARSE_ERROR, REQUEST_CANCELLED,
};
use parallax_protocol::methods::{
    AccessGet, AccessMerge, CancelRequest, HostHealth, OrchestratorCreate, OrchestratorList,
};
use parallax_protocol::{
    AccessGetParams, AccessMergeParams, AccessState, HostHealthParams, OrchestratorCreateResult,
    OrchestratorListParams, QueueStats,
};
use tokio::time::{Instant, sleep};

use crate::support::{Client, InProcess, PATIENCE, Plxd, WriteLock, create_params, temp_dir};

// Long enough for a request to reach the store's thread, which takes microseconds.
const SETTLE: Duration = Duration::from_millis(300);

#[tokio::test]
async fn a_cancelled_request_gets_exactly_one_answer_and_started_work_finishes() {
    let dir = temp_dir();
    let plxd = Plxd::start(dir.path()).await;
    let mut client = Client::ready(&plxd.socket).await;
    // plxd's start-up jobs go first: one still to run would wait on the lock ahead of the create.
    let before = settled(&mut client).await;
    let lock = WriteLock::take(dir.path());

    // The create starts and waits for SQLite's lock; the second create queues behind it. Lists
    // read on their own thread (PLX-457), so only a write can queue here.
    let params = create_params(dir.path(), "parallax");
    let create = client.send::<OrchestratorCreate>(params.clone()).await;
    let deadline = Instant::now() + PATIENCE;
    loop {
        let queue = store_queue(&mut client).await;
        if queue.jobs > before && queue.queued == 0 {
            break;
        }
        assert!(Instant::now() < deadline, "the create never started");
        sleep(Duration::from_millis(10)).await;
    }
    let queued = client
        .send::<OrchestratorCreate>(create_params(dir.path(), "queued"))
        .await;
    client
        .notify::<CancelRequest>(CancelRequestParams { id: queued.clone() })
        .await;
    let cancelled = client.response().await;
    assert_eq!(cancelled.id, Some(queued));
    assert_eq!(cancelled.result.unwrap_err().code, REQUEST_CANCELLED);

    // Cancelling the create, which already started, doesn't stop it.
    client
        .notify::<CancelRequest>(CancelRequestParams { id: create.clone() })
        .await;
    client.stays_quiet(SETTLE).await;
    lock.release();
    let finished = client.response().await;
    assert_eq!(finished.id, Some(create));
    let created: OrchestratorCreateResult = finished.into_result().unwrap();
    assert_eq!(created.orchestrator.id, params.id);

    // A cancel for a request that was already answered is ignored.
    client
        .notify::<CancelRequest>(CancelRequestParams { id: 1.into() })
        .await;
    let listed = client
        .call::<OrchestratorList>(OrchestratorListParams {})
        .await
        .unwrap();
    assert_eq!(listed.orchestrators, [created.orchestrator]);
}

/// The store's started jobs once plxd's start-up jobs are done: nothing queued and none started
/// over [`SETTLE`]. Background tasks start theirs as plxd starts, which on a busy runner can be
/// after the socket is up.
async fn settled(client: &mut Client) -> u64 {
    let deadline = Instant::now() + PATIENCE;
    let mut last = store_queue(client).await;
    loop {
        sleep(SETTLE).await;
        let now = store_queue(client).await;
        if now.queued == 0 && now.jobs == last.jobs {
            return now.jobs;
        }
        assert!(
            Instant::now() < deadline,
            "plxd's start-up jobs never settled"
        );
        last = now;
    }
}

/// The store's job queue, from `host/health`.
async fn store_queue(client: &mut Client) -> QueueStats {
    client
        .call::<HostHealth>(HostHealthParams {})
        .await
        .unwrap()
        .queues
        .expect("plxd reports its queues")
        .store
}

/// The apps keep one `access/get` waiting, and cancel it and ask again when it takes long
/// (PLX-1854).
#[tokio::test]
async fn giving_up_on_an_access_wait_frees_its_request_slot() {
    let dir = temp_dir();
    let config = InProcess::config(dir.path());
    let slots = config.max_requests_in_flight;
    let server = InProcess::start(config);
    let mut client = Client::ready(&server.socket).await;
    let version = client
        .call::<AccessGet>(AccessGetParams::default())
        .await
        .unwrap()
        .version;
    let unchanged = AccessGetParams {
        after: Some(version),
    };

    for _ in 0..=slots {
        let wait = client.send::<AccessGet>(unchanged.clone()).await;
        // By the time this is answered, the wait has started.
        client
            .call::<HostHealth>(HostHealthParams {})
            .await
            .unwrap();
        client
            .notify::<CancelRequest>(CancelRequestParams { id: wait.clone() })
            .await;
        let cancelled = client.response().await;
        assert_eq!(cancelled.id, Some(wait));
        assert_eq!(cancelled.result.unwrap_err().code, REQUEST_CANCELLED);
    }

    // The next wait still hears a change.
    let wait = client.send::<AccessGet>(unchanged).await;
    client
        .call::<HostHealth>(HostHealthParams {})
        .await
        .unwrap();
    let key = "k".repeat(43);
    let mut other = Client::ready(&server.socket).await;
    other
        .call::<AccessMerge>(AccessMergeParams {
            approved_clients: vec![key.clone()],
            ..AccessMergeParams::default()
        })
        .await
        .unwrap();
    let heard = client.response().await;
    assert_eq!(heard.id, Some(wait));
    let heard: AccessState = heard.into_result().unwrap();
    assert!(heard.version > version);
    assert_eq!(heard.approved_clients, [key]);

    // A client that closes its side gets the state as it is, and no other answer is left.
    let wait = client
        .send::<AccessGet>(AccessGetParams {
            after: Some(heard.version),
        })
        .await;
    client.close_write().await;
    let last = client.response().await;
    assert_eq!(last.id, Some(wait));
    assert_eq!(last.into_result::<AccessState>().unwrap(), heard);
    assert!(client.closes_within(PATIENCE).await);
}

#[tokio::test]
async fn malformed_lines_are_answered_and_the_connection_stays_open() {
    let dir = temp_dir();
    let plxd = Plxd::start(dir.path()).await;
    let mut client = Client::ready(&plxd.socket).await;

    client.send_raw(b"not json\n").await.unwrap();
    let parse = client.response().await;
    assert_eq!(parse.id, None);
    assert_eq!(parse.result.unwrap_err().code, PARSE_ERROR);

    client
        .send_raw(b"[]\n{\"jsonrpc\":\"2.0\",\"id\":9,\"method\":\"host/health\",\"params\":5}\n")
        .await
        .unwrap();
    for id in [None, Some(9.into())] {
        let invalid = client.response().await;
        assert_eq!(invalid.id, id);
        assert_eq!(invalid.result.unwrap_err().code, INVALID_REQUEST);
    }

    // Responses from the client and unknown notifications are ignored.
    client
        .send_raw(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"result\":{}}\n{\"jsonrpc\":\"2.0\",\"method\":\"$/progress\"}\n")
        .await
        .unwrap();
    client
        .call::<HostHealth>(HostHealthParams {})
        .await
        .unwrap();
}

#[tokio::test]
async fn an_oversized_frame_closes_the_connection() {
    let dir = temp_dir();
    let plxd = Plxd::start(dir.path()).await;
    let mut client = Client::ready(&plxd.socket).await;

    // The server may close before it has read everything, so the write can fail.
    let _ = client.send_raw(&vec![b' '; MAX_FRAME_BYTES + 1]).await;
    assert!(client.closes_within(Duration::from_secs(5)).await);

    let mut other = Client::ready(&plxd.socket).await;
    other.call::<HostHealth>(HostHealthParams {}).await.unwrap();
}

#[tokio::test]
async fn a_client_that_disconnects_mid_request_leaves_the_server_serving() {
    let dir = temp_dir();
    let plxd = Plxd::start(dir.path()).await;

    // Half a frame, then gone.
    let mut partial = Client::ready(&plxd.socket).await;
    partial
        .send_raw(b"{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"host/hea")
        .await
        .unwrap();
    drop(partial);

    // A whole create, then gone before the answer.
    let params = create_params(dir.path(), "parallax");
    let mut hasty = Client::ready(&plxd.socket).await;
    hasty.send::<OrchestratorCreate>(params.clone()).await;
    drop(hasty);

    // The retry with the same id is safe whether or not the first create ran.
    let mut client = Client::ready(&plxd.socket).await;
    let retried = client
        .call::<OrchestratorCreate>(params.clone())
        .await
        .unwrap()
        .orchestrator;
    assert_eq!(retried.id, params.id);
    let listed = client
        .call::<OrchestratorList>(OrchestratorListParams {})
        .await
        .unwrap();
    assert_eq!(listed.orchestrators, [retried]);
    assert_eq!(listed.seq, 1);
    client
        .call::<HostHealth>(HostHealthParams {})
        .await
        .unwrap();
}
