---
title: Webhooks
description: Start an agent from a web request, use the request in the prompt, and check that the sender is genuine.
sources: [daemon/src/schedules.rs, daemon/src/schedules/webhook.rs, daemon/src/server/remote.rs, relay/src/index.ts, relay/src/host.ts, daemon/src/mcp/triggers.rs, daemon/src/keystore.rs, apps/desktop/src/renderer/settings/LanSettings.tsx]
---

A webhook is a web address that another service calls when something happens. In Parallax, a webhook task sends a prompt to an agent each time its address is called. Use one to react to a release, a failed deploy, a new support ticket, or anything else that can send a web request.

A webhook task is a scheduled task with a different trigger, so [Schedules](/docs/automation/schedules) applies too: where each run goes, and how to pause and delete it.

## Create one

1. Decide who sends the request. A service on the internet needs the address that Parallax Connect gives you. A device on your own network can use a local address. See [Which address to use](#which-address-to-use).
2. Ask an agent:

   ```text
   Create a webhook that starts a fresh thread for each request. The sender is a
   GitHub release event. Write release notes for {{body.release.tag_name}} from
   the commits since the last tag.
   ```

3. If the sender signs its requests, say so. The agent then asks you for the signing secret in a private card. Don't paste it into the chat. See [Signed webhooks](#signed-webhooks).
4. Copy the address from the agent's answer, or from **Settings > Schedules**, into the other service.

> [!WARNING]
> Anyone who has the address can start your agent, unless the webhook is signed. The address holds a random token, so treat it like a password. Each request starts a run, which uses your plan or API credit. To replace a leaked address, delete the task and create a new one.

## Use the request in the prompt

The agent sees nothing of the request unless the prompt asks for it. Placeholders in double braces are filled in from each request:

| Placeholder | What it becomes |
| --- | --- |
| `{{body.action}}` | A field of a JSON or form-encoded body |
| `{{body.release.tag_name}}` | A field inside another |
| `{{body.commits.0.message}}` | An item of a list, counted from 0 |
| `{{body}}` | The whole body, as it was sent |
| `{{headers.x-github-event}}` | One header, in any letter case |
| `{{headers}}` | All headers, as JSON |
| `{{query.source}}` | One parameter from the address |
| `{{query}}` | All parameters, as JSON |
| `{{request}}` | The method, path, parameters, headers, and body |

Text and numbers appear as they are, and objects and lists as JSON. A placeholder with no value becomes empty. There are no conditions, loops, or filters.

`{{request}}`, `{{headers}}`, and `{{query}}` replace the value of anything that looks like a credential with `[redacted]`. That is every header or parameter whose name contains `token`, `secret`, `signature`, `key`, `password`, or `auth`, and cookies. Naming one yourself, as in `{{headers.authorization}}`, gives its real value to the agent. The body is never redacted.

A finished prompt over 64 KiB is cut off at that size.

> [!WARNING]
> Whatever a sender writes in the request becomes part of a message to your agent. If strangers can write that text, as in the title of a public issue, they can try to give your agent instructions. Name only the fields you need, sign the webhook, and use a thread that asks before it acts.

## Which address to use

| Sender | Address | What it needs |
| --- | --- | --- |
| A service on the internet | A public `https` address | Parallax Connect on the computer, and **Webhooks** turned on |
| A device on your network | `https://`, the computer's network address and port, then `/api/hooks/` and the rest of the path | **Network access** turned on |

For a public address, open **Settings > Sharing & access** on the computer that runs the task. Parallax Connect must say **Connected**, and the **Webhooks** switch below it must be on. It's on unless you turned it off. See [Parallax Connect](/docs/computers/connect).

**Settings > Schedules** shows the address that works now. If it shows only a path that starts with `/api/hooks/`, the computer can't be reached by either route yet.

A local address uses a certificate that the computer made for itself. A sender that checks certificates refuses it unless you turn that check off.

## Signed webhooks

Many services sign each request with a secret that you and they share. Parallax then runs the task only if the signature matches, so knowing the address isn't enough.

Parallax checks an HMAC-SHA256 signature of the exact body. It needs four things:

| Setting | Meaning | For GitHub |
| --- | --- | --- |
| Header | The header that carries the signature | `x-hub-signature-256` |
| Encoding | `hex` or `base64` | `hex` |
| Prefix | Text in front of the signature, or nothing | `sha256=` |
| Secret | The shared secret | You make it up, and enter it in both places |

For GitHub:

1. Ask the agent for a webhook that is signed by GitHub. It shows a card for the secret. Enter a long random value and keep a copy.
2. In the repository on GitHub, open **Settings**, then **Webhooks**, and add a webhook.
3. Paste the public address as the payload URL, choose `application/json` as the content type, and enter the same secret.
4. Choose the events to send.

For another service, give the agent the header, the encoding, and the prefix from that service's documentation.

The secret is kept in the macOS Keychain, or in the Secret Service on Linux, and Parallax doesn't give it to the agent. Pausing the task or changing its prompt keeps the secret.

Some services also sign a timestamp or an id along with the body. Parallax signs only the body, so those signatures never match.

> [!NOTE]
> Signed webhooks don't work on Windows, because Parallax has nowhere to keep the secret there yet. Unsigned ones do.

## Test it

Without a signature:

```sh
curl -X POST 'PASTE_THE_ADDRESS_HERE' \
  -H 'content-type: application/json' \
  -d '{"action":"published","release":{"tag_name":"v1.2.0"}}'
```

With a signature in GitHub's format:

```sh
url='PASTE_THE_ADDRESS_HERE'
secret='the-secret-you-entered'
body='{"action":"published","release":{"tag_name":"v1.2.0"}}'
signature=$(printf '%s' "$body" | openssl dgst -sha256 -hmac "$secret" | sed 's/^.* //')

curl -X POST "$url" \
  -H 'content-type: application/json' \
  -H "x-hub-signature-256: sha256=$signature" \
  --data-raw "$body"
```

Add `-k` to `curl` for a local address, so that it accepts the computer's own certificate.

This runs the task for real.

## What the sender gets back

| Status | Answer | Meaning |
| --- | --- | --- |
| 202 | `{"deliveryId":"…"}` | Accepted, and the prompt is on its way |
| 202 | `{"queued":true}` | The computer didn't answer. Parallax Connect keeps the request and delivers it later |
| 401 | `invalid_signature` | The signature is missing or doesn't match |
| 404 | `hook_not_found` | The address is wrong, or the task was deleted |
| 409 | `hook_disabled` | The task is paused, or no longer a webhook |
| 408 | `request_timeout` | The body took longer than 10 seconds to arrive |
| 413 | `payload_too_large` or `body_too_large` | The body is over 1 MiB |
| 429 | `rate_limited` | Too many requests, or too many deliveries waiting |
| 500 | `internal_error` | Something went wrong on the computer |
| 503 | `keychain_unavailable` | The computer can't read the signing secret, for example because its keychain is locked |
| 503 | `webhooks_disabled` | The **Webhooks** switch is off on the computer |
| 503 | `inbox_full` | Parallax Connect holds as many requests as it can for this webhook or this computer |

A public address accepts `GET`, `POST`, `PUT`, and `PATCH`, and answers 405 to anything else.

The answer arrives before the agent does its work. A sender can't wait for the agent's result.

## When the computer is asleep or offline

Requests to a public address are kept by Parallax Connect for up to 24 hours and delivered in order once the computer is back. A new request that comes in then goes straight to the computer, so it can arrive before the held ones. Up to 100 requests are kept for one webhook, and 1,000 requests or 50 MiB for one computer.

Only a held request is tried again: after 10 seconds, then with longer waits of up to 10 minutes. A request that is delivered again doesn't run the task twice.

If the computer is online and answers with an error, such as 429 or 503, the sender gets that answer and nothing is kept. The sender has to try again.

A signature is checked by your computer, not by Parallax Connect. A held request with a bad signature gets a 202 at first and is dropped later.

Requests to a local address are lost while the computer is off.

## Limits

| Limit | Value |
| --- | --- |
| Requests for one webhook | 60 a minute, badly signed ones included |
| Requests for one computer through Parallax Connect | 600 a minute |
| Requests from one sender address to one computer through Parallax Connect | 120 a minute |
| Deliveries of one webhook task that Parallax hasn't handed to a thread yet | 20 |
| Body | 1 MiB |
| Finished prompt | 64 KiB |
| Time a request is held while the computer is away | 24 hours |

## Problems

| Problem | Try this |
| --- | --- |
| Settings shows only a path, not an address | Set up Parallax Connect, or turn on **Network access** |
| Every signed request gets a 401 | Check the header, the encoding, the prefix, and the secret. Some services sign a changed body, or sign more than the body |
| The agent says the request had no data | The prompt has no placeholder, so ask the agent to add one. Or an agent ran the task by hand, which sends the prompt with its placeholders unfilled. Send a real request instead |
| A field is empty | Put `{{request}}` in the prompt for one run and look at what arrives |
| The agent couldn't make a signed webhook | On Linux, a Secret Service such as GNOME Keyring or KeePassXC must be installed and unlocked. On Windows it isn't possible |
