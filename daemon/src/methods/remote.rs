//! `remote/pair`, `remote/sessions`, and `remote/revoke` (PLX-641, 0065): pairing codes and the
//! sessions of clients paired with this host. And `relay/register`, `relay/sign` (PLX-1146),
//! `relay/hosts`, `relay/remove` (PLX-652, 0068), `relay/hostsChanged` (PLX-2016), `relay/check`
//! (PLX-1356), `relay/pushKey` (0100), and `relay/move` (PLX-1465). And `relay/id` and `access/*`
//! (0091): who may sign in with the account.
//!
//! Each method that saves who may use this computer runs detached from the request
//! ([`Context::detached`]), so once a change is saved, the sessions it ends are ended and the
//! account's other computers are told, whatever becomes of the connection that asked.

use std::future::Future;
use std::sync::Arc;

use parallax_protocol::jsonrpc::ErrorObject;
use parallax_protocol::{
    AccessApproveParams, AccessForgetHostParams, AccessGetParams, AccessMergeParams,
    AccessRemoveParams, AccessRequestParams, AccessSetReadOnlyParams, AccessSetupCodeParams,
    AccessSetupCodeResult, AccessState, AccountProof, RelayCheckParams, RelayCheckResult,
    RelayHostsChangedParams, RelayHostsChangedResult, RelayHostsParams, RelayHostsResult,
    RelayIdParams, RelayIdResult, RelayMoveParams, RelayMoveResult, RelayPushKeyParams,
    RelayPushKeyResult, RelayRegisterParams, RelayRemoveParams, RelaySignParams, RelaySignResult,
    RemotePairParams, RemotePairResult, RemoteRevokeParams, RemoteSessionsParams,
    RemoteSessionsResult,
};
use tokio_util::sync::CancellationToken;

use super::Context;
use crate::server::remote::access;
use crate::server::{Daemon, remote};

/// `remote/pair`: a new one-time code, which replaces any earlier one.
pub(crate) async fn pair(
    context: &Context,
    _: RemotePairParams,
) -> Result<RemotePairResult, ErrorObject> {
    let (code, expires) = remote::new_pairing(&context.daemon)
        .await
        .map_err(ErrorObject::invalid_params)?;
    Ok(RemotePairResult {
        code: crate::remote::format_code(&code),
        expires_at: expires.to_string(),
        name: remote::host_name(&context.daemon).await,
        addresses: remote::routes(&context.daemon).await,
    })
}

/// `remote/sessions`.
pub(crate) async fn sessions(
    context: &Context,
    _: RemoteSessionsParams,
) -> Result<RemoteSessionsResult, ErrorObject> {
    let sessions = remote::sessions(&context.daemon, &context.cancel).await?;
    Ok(remote::listed_with_status(&context.daemon, sessions))
}

/// `remote/revoke`, detached.
pub(crate) async fn revoke(
    context: &Context,
    params: RemoteRevokeParams,
) -> Result<RemoteSessionsResult, ErrorObject> {
    let cancel = context.cancel.clone();
    let sessions = context
        .detached(|daemon| async move { remote::revoke(&daemon, &cancel, params.id).await })
        .await?;
    Ok(remote::listed_with_status(&context.daemon, sessions))
}

/// `relay/register`: registers this host with the relay under the token's user, and answers with
/// the status, as `remote/sessions` does.
pub(crate) async fn register_relay(
    context: &Context,
    params: RelayRegisterParams,
) -> Result<RemoteSessionsResult, ErrorObject> {
    crate::relay::register(&context.daemon, &params.token, params.signed).await?;
    sessions(context, RemoteSessionsParams {}).await
}

/// `relay/sign`: this host's relay registration, signed over a token's hash (PLX-1146). Detached,
/// since it may change this host's account.
pub(crate) async fn relay_sign(
    context: &Context,
    params: RelaySignParams,
) -> Result<RelaySignResult, ErrorObject> {
    context
        .detached(|daemon| async move {
            let user = params.user_id.as_deref().filter(|user| !user.is_empty());
            let issuer = params.issuer.as_deref();
            crate::relay::sign(&daemon, &params.token_hash, user, issuer)
                .await
                .map_err(ErrorObject::invalid_params)
        })
        .await
}

/// `relay/move`: moves this host to the same user's production account (PLX-1465), detached, so a
/// dropped connection doesn't stop it between the relay and this host's record.
pub(crate) async fn relay_move(
    context: &Context,
    params: RelayMoveParams,
) -> Result<RelayMoveResult, ErrorObject> {
    context
        .detached(|daemon| async move {
            crate::relay::moving::run(&daemon, &params.token, &params.from).await?;
            Ok(RelayMoveResult {})
        })
        .await
}

/// `relay/id`: this host's relay id and its routes, as its descriptor reports them, with what shows
/// the id is its own when the client sent a challenge.
pub(crate) async fn relay_id(
    context: &Context,
    params: RelayIdParams,
) -> Result<RelayIdResult, ErrorObject> {
    let challenge = params.challenge.as_deref();
    if challenge.is_some_and(|challenge| !(16..=128).contains(&challenge.len())) {
        return Err(ErrorObject::invalid_params(
            "a challenge has 16 to 128 characters",
        ));
    }
    let key = remote::host_key(&context.daemon)
        .await
        .map_err(|e| ErrorObject::internal_error(e.to_string()))?;
    Ok(RelayIdResult {
        host_id: key.host_id(),
        routes: remote::routes(&context.daemon).await,
        signed: challenge
            .zip(key.signer())
            .map(|(challenge, key)| crate::remote::sign_challenge(&key, challenge)),
    })
}

/// `relay/pushKey`: this host's relay id and the key it seals pushes with (0100). A session that
/// can read threads can read what the key opens, so any session may ask.
pub(crate) async fn relay_push_key(
    context: &Context,
    _: RelayPushKeyParams,
) -> Result<RelayPushKeyResult, ErrorObject> {
    let daemon = &context.daemon;
    let internal = |e: std::io::Error| ErrorObject::internal_error(e.to_string());
    let host_key = remote::host_key(daemon).await.map_err(internal)?;
    let data_dir = daemon.data_dir.root().to_owned();
    let push_key = tokio::task::spawn_blocking(move || crate::remote::push_key(&data_dir))
        .await
        .map_err(ErrorObject::internal_error)?
        .map_err(internal)?;
    Ok(RelayPushKeyResult {
        host_id: host_key.host_id(),
        key: crate::remote::base64url(&push_key),
    })
}

/// `access/get`. The apps cancel a wait that takes long and ask again, so a cancel ends it. Left
/// waiting, each would hold one of the connection's `max_requests_in_flight`.
pub(crate) async fn access_get(
    context: &Context,
    params: AccessGetParams,
) -> Result<AccessState, ErrorObject> {
    let mut state = tokio::select! {
        () = context.cancel.cancelled() => return Err(ErrorObject::request_cancelled()),
        state = access::state(&context.daemon, params.after, &context.stopped_reading) => state?,
    };
    // It can't answer a request, so it gets neither the request's code nor a prompt for it.
    if context.read_only {
        state.pending = None;
        state.setup_approved = None;
    }
    Ok(state)
}

/// The state after a change, at once.
async fn access_now(context: &Context) -> Result<AccessState, ErrorObject> {
    access::state(&context.daemon, None, &CancellationToken::new()).await
}

/// Runs `change`, which saves who may use this computer, detached. A cancel, which `change` gets as
/// its token, only skips one that hasn't started. Answers with the state after it.
async fn change_access<F>(
    context: &Context,
    change: impl FnOnce(Arc<Daemon>, CancellationToken) -> F,
) -> Result<AccessState, ErrorObject>
where
    F: Future<Output = Result<(), ErrorObject>> + Send + 'static,
{
    let cancel = context.cancel.clone();
    context.detached(|daemon| change(daemon, cancel)).await?;
    access_now(context).await
}

/// `access/merge`.
pub(crate) async fn access_merge(
    context: &Context,
    params: AccessMergeParams,
) -> Result<AccessState, ErrorObject> {
    change_access(context, |daemon, cancel| async move {
        access::merge(&daemon, &cancel, params).await
    })
    .await
}

/// `access/approve`.
pub(crate) async fn access_approve(
    context: &Context,
    params: AccessApproveParams,
) -> Result<AccessState, ErrorObject> {
    let AccessApproveParams { request, read_only } = params;
    change_access(context, |daemon, cancel| async move {
        access::approve(&daemon, &cancel, &request, read_only).await
    })
    .await
}

/// `access/deny`.
pub(crate) async fn access_deny(
    context: &Context,
    params: AccessRequestParams,
) -> Result<AccessState, ErrorObject> {
    access::deny(&context.daemon, &params.request)?;
    access_now(context).await
}

/// `access/remove`.
pub(crate) async fn access_remove(
    context: &Context,
    params: AccessRemoveParams,
) -> Result<AccessState, ErrorObject> {
    change_access(context, |daemon, cancel| async move {
        access::remove(&daemon, &cancel, params.thumbprint).await
    })
    .await
}

/// `access/setReadOnly`, detached.
pub(crate) async fn access_set_read_only(
    context: &Context,
    params: AccessSetReadOnlyParams,
) -> Result<RemoteSessionsResult, ErrorObject> {
    let cancel = context.cancel.clone();
    context
        .detached(|daemon| async move { access::set_read_only(&daemon, &cancel, params.id).await })
        .await?;
    sessions(context, RemoteSessionsParams {}).await
}

/// `access/forgetHost`.
pub(crate) async fn access_forget_host(
    context: &Context,
    params: AccessForgetHostParams,
) -> Result<AccessState, ErrorObject> {
    change_access(context, |daemon, cancel| async move {
        access::forget_host(&daemon, &cancel, params.host_id).await
    })
    .await
}

/// `access/prove`.
pub(crate) async fn access_prove(
    context: &Context,
    params: AccountProof,
) -> Result<AccessState, ErrorObject> {
    change_access(context, |daemon, cancel| async move {
        access::prove(&daemon, &cancel, params).await
    })
    .await
}

/// `access/signOut`.
pub(crate) async fn access_sign_out(context: &Context) -> Result<AccessState, ErrorObject> {
    change_access(context, |daemon, cancel| async move {
        access::sign_out(&daemon, &cancel).await
    })
    .await
}

/// `access/setupCode`: a new computer's code, for `plx connect` or the app to show.
pub(crate) async fn access_setup_code(
    context: &Context,
    params: AccessSetupCodeParams,
) -> Result<AccessSetupCodeResult, ErrorObject> {
    if params
        .device
        .as_deref()
        .is_some_and(|device| !crate::remote::is_host_id(device))
    {
        return Err(ErrorObject::invalid_params("not a key thumbprint"));
    }
    let (code, expires) = remote::new_setup_code(&context.daemon, params.device)
        .await
        .map_err(ErrorObject::invalid_params)?;
    Ok(AccessSetupCodeResult {
        code,
        expires_at: expires.to_string(),
    })
}

/// `relay/hosts`: the user's hosts on the relay.
pub(crate) async fn relay_hosts(
    context: &Context,
    params: RelayHostsParams,
) -> Result<RelayHostsResult, ErrorObject> {
    crate::relay::hosts(&context.daemon, &params.token).await
}

/// `relay/hostsChanged`: answers once the relay said the list changed, or the link it says so on was
/// lost, since the list with version `after`. Cancelled as [`access_get`] is.
pub(crate) async fn relay_hosts_changed(
    context: &Context,
    params: RelayHostsChangedParams,
) -> Result<RelayHostsChangedResult, ErrorObject> {
    let mut versions = context.daemon.relay.hosts_version.subscribe();
    tokio::select! {
        () = context.cancel.cancelled() => Err(ErrorObject::request_cancelled()),
        () = context.stopped_reading.cancelled() => Ok(RelayHostsChangedResult {}),
        _ = versions.wait_for(|version| *version != params.after) => Ok(RelayHostsChangedResult {}),
    }
}

/// `relay/check`: a real stream through the relay back to this host, and what failed if it didn't
/// get there. Failing is its answer, so it has no error of its own.
pub(crate) async fn relay_check(
    context: &Context,
    params: RelayCheckParams,
) -> Result<RelayCheckResult, ErrorObject> {
    Ok(crate::relay::check::run(&context.daemon, params.token.as_deref()).await)
}

/// `relay/remove`: removes one of the user's hosts from the relay, and answers with the rest.
pub(crate) async fn relay_remove(
    context: &Context,
    params: RelayRemoveParams,
) -> Result<RelayHostsResult, ErrorObject> {
    crate::relay::remove(&context.daemon, &params.token, &params.host_id)
        .await
        .map_err(ErrorObject::invalid_params)?;
    // It's removed by now, so failing to read the rest can't be reported as failing to remove it.
    Ok(crate::relay::hosts(&context.daemon, &params.token)
        .await
        .unwrap_or_else(|error| {
            tracing::warn!(%error, "removed a host, but couldn't read the rest");
            RelayHostsResult::default()
        }))
}
