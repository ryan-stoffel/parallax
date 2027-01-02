# Parallax Relay

A Cloudflare Worker with Durable Objects that lets a user's devices reach their plxd from anywhere, gives plxd's webhooks a public URL, and carries push notifications ([0068](../docs/decisions/0068-relay.md)). It passes plxd's own TLS between client and host, so it never reads a thread.

- `src/index.ts` routes requests and checks Clerk tokens (`src/clerk.ts`, on `packages/clerk-verify`).
- `src/host.ts` is one host: its registration, plxd's connection, client streams, held webhooks, and the plxds it tells when it comes or goes (PLX-2016).
- `src/user.ts` is one user: their hosts, the hosts that left their account, push devices, and request budget. `src/push.ts` sends pushes through APNs.
- `src/turn.ts` gets credentials for Cloudflare's TURN server, for any account, and `src/meter.ts` stops them at their limits ([UDP relay](#udp-relay)).
- `src/deletion.ts` takes Clerk's `user.deleted` webhook, which has the relay delete what it keeps for that account ([Deleted accounts](#deleted-accounts)).
- `src/log.ts` writes the log lines that say why a connection closed, and how to read them, with the id of a client's try at connecting where it sent one (PLX-1996). Only staging keeps them in Workers Logs: Cloudflare adds the request's URL to each line, and production's URLs carry tokens (PLX-1678).
- `wrangler.toml` is the deploy config: production at the top level, `[env.dev]` for `pnpm dev`, and `[env.staging]` ([Staging](#staging)).

## Local

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm check        # type-check
corepack pnpm test         # the Worker's tests, in Miniflare, with a local JWKS
corepack pnpm dev          # wrangler dev --env dev on :8787, against Clerk's production and development instances
node scripts/e2e.mjs       # plxd's relay test (daemon/tests/server/relay.rs) against wrangler dev
```

Point a plxd at a local relay with `PLXD_RELAY_URL=http://127.0.0.1:8787`. Plain HTTP works only to loopback.

## Staging

`https://parallax-relay-staging.stoffel-thomas-ryan.workers.dev` is a second Worker, `parallax-relay-staging`, on the same Cloudflare account (PLX-1495). It is for what only shows on real Cloudflare, such as where objects run and how long one holds messages behind a storage write. It has its own Durable Objects and rate-limit namespace, so it shares no storage with production, and no route on `parallax.codes`.

Agents may deploy to it and measure it without asking. It serves one account: its `ALLOWED_USERS` secret holds the relay probe's test account's Clerk user id, and every other account, Ryan's included, gets `403 user_not_allowed`. `REQUIRE_ALLOWED_USERS` in `[env.staging.vars]` is what makes the relay read that secret. With it, a missing or empty secret refuses everyone, so deleting the secret can't open staging. Without it, as on production, the relay ignores `ALLOWED_USERS`, so the secret landing on production by mistake locks nobody out.

Deploy with this one command, from `relay/`, on a computer where `wrangler` is logged in to the account:

```sh
corepack pnpm deploy:staging
```

Then check it answers, which should print `401`:

```sh
curl -s -o /dev/null -w '%{http_code}\n' https://parallax-relay-staging.stoffel-thomas-ryan.workers.dev/v1/hosts
```

`scripts/deploy-staging.mjs` takes no arguments and passes none to wrangler. It gives wrangler only a short list of your shell's variables and no `.env` file, since wrangler reads some variables as where to deploy. It stops unless `[env.staging]` is still that Worker with no route and with `REQUIRE_ALLOWED_USERS`, wrangler's own dry run says the deploy goes to `parallax-relay-staging`, `ALLOWED_USERS` is set, and the type-check and tests pass. Then it prints the URL and the version id. Agents deploy with nothing else: never `wrangler deploy` on its own, and never `--env=""`, which are production. A staging deploy drops only staging's connections, so it needs no quiet time.

Measure it with the relay probe, dispatched on your branch with `relay=staging` and a nightly's tag. Check first that no Relay probe run is in progress or waiting: they run one at a time because they share the test account's refresh token, and GitHub keeps only one waiting run, so a new one replaces it.

```sh
gh workflow run relay-probe.yml --ref <branch> -f relay=staging -f tag=<nightly tag>
gh run watch <run id> --interval 300
gh run download <run id> --name relay-probe --dir relay-probe
```

The job summary and `relay-probe.md` have the checks and the medians. A manual run also passes `--timings`, so `relay-probe.json` has `metrics.stages`: one list per timed connect, each entry a stage's `kind`, name, and `ms`. A `connect-timing` stage is plxd's, and its `ms` is the time since the dial started when plxd reached it, so a step's cost is the difference from the stage before. A `connect-server-timing` stage is the relay's own time in one step of the connect request, such as `auth`, `host_open`, and `stream_join`, except `spare`, which is 1 when the connect took a waiting spare stream. The middle value of each stage across the connects:

```sh
jq -r '[.metrics.stages[][]] | group_by(.kind + " " + .stage)[] | "\(.[0].kind) \(.[0].stage) \(map(.ms) | sort | .[length / 2 | floor]) ms"' relay-probe/relay-probe.json
```

Dispatch the same command with `relay=production` for production's stages to compare. The schedule and each nightly's run can't pick a relay, so they test production and keep no stages.

Set once, before the first deploy, and again only if the test account changes. The id goes from the repo variable to the secret without being printed or written anywhere:

```sh
gh variable get PROBE_CLERK_USER_ID --repo ryan-stoffel/parallax | corepack pnpm exec wrangler secret put ALLOWED_USERS --env staging
```

## Deploy

Production is Ryan's to deploy, by hand. No workflow deploys it, and agents don't. He deploys it once these exist:

1. **The domain.** `parallax.codes` is registered through Cloudflare Registrar, so it is already a zone on the account. `wrangler.toml` routes `relay.parallax.codes` to the Worker as a custom domain, and the deploy creates its DNS record and certificate.
2. **A Cloudflare API token**: My Profile > API Tokens > Create Token > Create Custom Token, not the "Edit Cloudflare Workers" template, which adds KV, R2, Pages, and Tail. Give it exactly these four permissions: Account > Workers Scripts > Edit, Account > Account Settings > Read, Zone > Workers Routes > Edit, and Zone > DNS > Edit. Under Account Resources include only Ryan's account, under Zone Resources only `parallax.codes`, and set an expiry. Durable Objects need the Workers Paid plan.
3. **The account id**, from the Cloudflare dashboard's Workers & Pages overview.
4. **Clerk's instances** (0067). The top level of `wrangler.toml` sets both, production first:
   - `CLERK_ISSUER`: `https://clerk.parallax.codes,https://adjusted-mastodon-8705.clerk.accounts.dev`.
   - `CLERK_JWKS_URL`: each issuer's `/.well-known/jwks.json`, in the same order.
   - `CLERK_CLIENT_IDS`: the desktop OAuth application's client id on each, in the same order: `mp9Q72aAbB0LC83O,SXDueyOLOJ2v4Vmq`.
   - `CLERK_HOSTED_CLIENT_IDS`: the hosted browser client's OAuth application (0108) on each instance, in the same order: `0WKpwzdJpSLpzrrw` ("Parallax Web") on production and none on development. Its tokens count only on `GET /v1/hosts` and `POST /v1/hosts/<id>/tickets`, and their tickets open streams marked `hosted`. Staging adds `ogA2kPLnrMcCNsws` ("Parallax Web Staging") on development, and that id goes only in staging's.
   - `HOSTED_CLIENT_ORIGINS`: `https://app.parallax.codes`, the only origin those two routes and `POST /v1/hosts/<id>/guest-tickets` answer with CORS. Staging adds its own client's origin.
   - `CLERK_AUTHORIZED_PARTIES` isn't set: the web client's origins, comma-separated, once there is one. Unset, browsers' session tokens are refused. The mobile app's carry no origin and pass.

   A token is checked against the instance its `iss` names and only that instance's client ids. Several client ids for one instance are separated by spaces. The apps sign in to production, and the development instance stays for computers that haven't moved to it yet (PLX-1465). Remove it from `wrangler.toml` only once they have, the probe's account is on production (PLX-1457), and a stable release carries both.

### When to deploy

Deploy less often, and at a quiet time. A deploy drops every connection: each client stream ends, and so does each plxd's connection to the relay. Under `wrangler dev`, a client was back 1 to 3 s after a code reload, and reloads less than a minute apart took longer as plxd's backoff grew (0091). So batch relay changes into one deploy rather than shipping each as it merges. A relay change the apps depend on still goes out before the app that needs it.

### Commands

From `relay/`, with the values filled in. These have no `#` comments, because zsh doesn't treat a pasted `#` as a comment, and `curl` would take the words after it as more URLs.

```sh
export CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account id>
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm exec wrangler deploy --env=""
curl -s -o /dev/null -w '%{http_code}\n' https://relay.parallax.codes/v1/hosts
```

The last line should print `401`. Add `--var CLERK_AUTHORIZED_PARTIES:<origins>` to the deploy once a web client exists.

A deploy applies any new migration in `wrangler.toml`. A later change to a class's storage adds a migration rather than editing an old one.

Push needs the APNs auth key (`.p8`, Sandbox & Production), its key id, and the team id, as Worker secrets. Without them pushes only log. After the first deploy:

```sh
corepack pnpm exec wrangler secret put APNS_KEY --env="" < AuthKey_<key id>.p8
corepack pnpm exec wrangler secret put APNS_KEY_ID --env=""
corepack pnpm exec wrangler secret put APNS_TEAM_ID --env=""
```

Android push needs the JSON key of a service account in the Firebase project `parallax-codes` that has only the role Firebase Cloud Messaging API Admin, `relay-fcm` (PLX-1556). Without it Android pushes only log:

```sh
corepack pnpm exec wrangler secret put FCM_SERVICE_ACCOUNT --env="" < relay-fcm.json
```

### UDP relay

Two computers with no direct path can run their session over Cloudflare's TURN server ([0118](../docs/decisions/0118-udp-relay-route.md)). Every account gets it, a new one too. It takes four Worker secrets, and without all of them nobody gets the route, and every session works as before:

- `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`: a TURN key's id and API token.
- `TURN_ACCOUNT_ID` and `TURN_USAGE_TOKEN`: the Cloudflare account's id, and an API token that reads its analytics and nothing else. The relay counts what the route used with them.

#### Limits

Once a minute the Worker reads what Cloudflare counted, and stops the route at either limit until there's room again (0118 has how). When the schedule doesn't run, the meter's own alarm does the same. New sessions then use the relay as before, and those on the route are back on it within about 5 minutes, with no error. Two optional vars set the limits, in GB of 1,000,000,000 bytes, counting both directions:

| Var | Default | Covers |
| --- | --- | --- |
| `TURN_MONTHLY_GB` | 900 | All accounts together, in any 31 days in a row. Cloudflare gives 1,000 GB a month free |
| `TURN_DAILY_GB` | 0.5 | One account's computers together, in a UTC day |

To change one, set it under the top level's `[vars]` in `wrangler.toml` and deploy. Each credential holds 21 GB of the month back, so `TURN_MONTHLY_GB` also sets how many can have the route at once: 42 credentials by default, which is about 28 lasting sessions, and none under 21. One account gets at most 12 of them, a fair share per account. While all are taken, other sessions stay on the relay as before, and ask again by themselves. A raised `TURN_DAILY_GB` counts for an account already past it from the next day. A value that isn't a number above 0 turns the route off. Raising `TURN_MONTHLY_GB` past 1,000 can cost money.

To see where it stands and how full it got, run this at any time and wait up to a minute. It needs `wrangler login`, since the deploy token above can't do it:

```sh
corepack pnpm exec wrangler tail --env="" --search turn_usage
```

Each minute it prints a line for now:

- `route` is `open`, or `closed` with `why`: `monthly_limit`, or `unread` when Cloudflare's count couldn't be read. A line with `"where":"turn_usage"` then says why in `message`.
- `month_gb` is what was used in 31 days, and `month_limit_gb` its limit.
- `accounts_past_day` is how many accounts are past `day_limit_gb` today.
- `places_used` is how many of the `places` are taken, 42 when most of the month is left. A credential takes one until 6 minutes after its end, or after it was due to end when it's revoked. While `places_used` is at or above `places`, sessions are turned away and stay on the relay. It can be above, since `places` falls as the month fills up.
- `credentials` is how many work now, and `revoked` how many this reading ended.

Under it is a table of the last 31 days, the newest first. The meter keeps it, since production keeps no logs. It counts for all accounts together, and nothing in it is about one account:

```
 UTC day     most places      refused           GB
 2027-01-20           38            3        12.40
 2027-01-19           31            0         9.75
```

- `most places` is the most that were taken at once.
- `refused` is how often a session asked for a place and there was none. The same session asks again, 8 times in its first hour, so fewer sessions than that were refused. When the relay is deployed, up to 99 of a day's refusals can be lost once it has over 100.
- `GB` is what was used that day, both directions together.

**The relay also emails `support@parallax.codes`, which reaches Ryan, before the route is regularly full.** It sends the same table on a day whose `most places` reaches three quarters of the places, 32 of 42, and at most once a day. Nothing breaks when the route is full. More places take a higher `TURN_MONTHLY_GB`. Past 1,000 that can cost money, and the 100 between the default and there are 0118's margin. When the email can't be sent, a line with `"where":"turn_notice"` says why. The relay tries three times a day at most, a minute or more apart, since an email that arrived can still answer with an error. Staging's says "(staging)" in its subject.

#### Set up

Ryan sets it up once in production, in the same deploy as the code, because each `wrangler secret put` deploys a version of its own and drops every connection:

1. Deploy `site/` first ([its README](../site/README.md)), so that the privacy policy covers the route before accounts have it. Without the secrets nothing goes to `turn.cloudflare.com`, so neither the merge nor a nightly has to wait for this.
2. In the Cloudflare dashboard, open Realtime, then TURN Server, and create a key for production. Its API token shows only once. Don't reuse staging's key.
3. Create the token that reads the count: My Profile > API Tokens > Create Token > Create Custom Token. Name it `parallax-relay-turn-usage`.
   - Permissions: one row only, Account > Account Analytics > Read.
   - Account Resources: Include, then only your account.
   - Client IP Address Filtering: leave it empty, since the relay's address changes.
   - TTL: leave it empty. A token that ends closes the route until it's replaced.

   Its value shows only once. Keep it in your password manager, since step 6 clears it here, and the [checks on real use](#checks-on-real-use) and [turning the route on again](#turn-it-off) need it. It can read all of the account's analytics and change nothing.
4. Do step 2 of [Deleted accounts](#deleted-accounts) up to its `read` lines. Its last line also sets the account id for the next steps. Then run these three lines one at a time, and paste each value. They show nothing.

   ```sh
   read -rs "TURN_ID?TURN key id: "
   read -rs "TURN_TOKEN?TURN API token: "
   read -rs "TURN_USAGE?Analytics token: "
   ```

5. Check that the token can read what the relay asks for, before a deploy drops every connection:

   ```sh
   printf 'header = "Authorization: Bearer %s"' "$TURN_USAGE" | curl -s -K - https://api.cloudflare.com/client/v4/graphql --json '{"query":"{ viewer { accounts(filter: { accountTag: \"'$CLOUDFLARE_ACCOUNT_ID'\" }) { settings { callsTurnUsageAdaptiveGroups { enabled maxDuration notOlderThan maxPageSize } } } } }"}'
   ```

   Deploy only if it says `"enabled":true`, `maxDuration` and `notOlderThan` of at least 2678400 (31 days, in seconds), and `maxPageSize` of at least 10000. With less, every reading fails and the route never opens, so the code has to ask for less at a time first. An error means the token or its permission is wrong.
6. Deploy with all of them, in place of the deploy command above. It deploys nothing when a value is missing. If it fails, run step 4's three lines again first.

   ```sh
   if [[ -n $TURN_ID && -n $TURN_TOKEN && -n $TURN_USAGE && -n $CLOUDFLARE_ACCOUNT_ID ]]; then printf '{"TURN_KEY_ID":"%s","TURN_KEY_API_TOKEN":"%s","TURN_ACCOUNT_ID":"%s","TURN_USAGE_TOKEN":"%s"}' "$TURN_ID" "$TURN_TOKEN" "$CLOUDFLARE_ACCOUNT_ID" "$TURN_USAGE" | corepack pnpm exec wrangler deploy --env="" --secrets-file /dev/stdin; else echo "Not deployed: a value is missing"; fi
   unset TURN_ID TURN_TOKEN TURN_USAGE
   curl -s -o /dev/null -w '%{http_code}\n' https://relay.parallax.codes/v1/hosts
   ```

   The last line should print `401`. Later deploys keep the secrets. If Cloudflare refuses the deploy because of its email binding, remove the first `[[send_email]]` block from `wrangler.toml` and deploy without it. The route works the same, and the relay sends no email.
7. Run the `wrangler tail` command under [Limits](#limits). Within a minute it should show `"route":"open"`. After the first deploy with a schedule, Cloudflare can take 15 minutes to start it, and until then nobody gets the route. **From then on every account has it, so do the first [check on real use](#checks-on-real-use) now.**
8. In the Cloudflare dashboard, open Manage Account > Billing > Billable Usage, select Create budget alert, and set it to $1, or a little over what the account's usage costs in a normal month. It only sends an email, and it doesn't depend on this code.
9. Check that the relay's [email](#limits) can reach you. This sends one from the same address, and needs `wrangler login`:

   ```sh
   corepack pnpm exec wrangler email sending send --from relay@parallax.codes --to support@parallax.codes --subject "Parallax Relay test" --text "The relay can email you."
   ```

   - If it says that the domain can't send, open Compute > Email Service > Email Sending in the Cloudflare dashboard. When `parallax.codes` isn't listed there, select Onboard Domain and choose it.
   - If it says that the login isn't allowed to, run `unset CLOUDFLARE_API_TOKEN`, since the deploy token can't send, then `corepack pnpm exec wrangler login` again.

#### Turn it off

This turns the route off for everyone:

```sh
corepack pnpm exec wrangler secret delete TURN_USAGE_TOKEN --env=""
```

It asks for a `y`. Like a deploy, it drops every connection, and the sessions come back without the route. Once that version runs, the relay gives out no more credentials, and it revokes the ones that still work within about 3 minutes, which is why the TURN key's own two secrets have to stay. To turn the route on again, run `corepack pnpm exec wrangler secret put TURN_USAGE_TOKEN --env=""` and paste the analytics token from your password manager.

Two other ways:

- `corepack pnpm exec wrangler deploy --env="" --var TURN_MONTHLY_GB:0`, on the commit that is deployed, also revokes the credentials in use. The next deploy without it turns the route on again.
- Deleting the TURN key in the dashboard needs none of this code. Its credentials stop working [soon after, though not at once](https://developers.cloudflare.com/realtime/turn/generate-credentials/#replace-a-hexadecimal-turn-key). When another key replaces it, a session can still get a credential of the old one for up to 7 minutes, and uses the WebSocket meanwhile.

**When a deploy of the relay goes wrong**, for any reason, `wrangler rollback` can't go back past the first deploy that has `TurnMeter`, since [Cloudflare refuses that](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) once a Durable Object class was added. Don't deploy an older commit either. Deploy a fix that keeps `wrangler.toml`'s `v3` migration, the `TURN_METER` binding, and the `TurnMeter` class: revert the change that broke it on top of the current commit.

#### Checks on real use

The limits rest on both of these. The first was done on 2027-01-01, with what it showed in 0118, and nobody has done the second yet. Do the first again right after a deploy that changes how the relay counts, or that turns the route on, and [turn it off](#turn-it-off) when a check says so:

1. **How far behind the count runs, at once.** Follow the `wrangler tail` command under [Limits](#limits) and note `month_gb`, which also counts other accounts and what staging's tests used. In the app, open a thread on another computer that has no direct path to this one, and wait until the app shows "Fast route through Parallax Connect". Attach a file of about 100 MB to a message, send it, and note when the upload is done. If the app doesn't show the fast route any more then, part of the file went over the relay and isn't in `month_gb`, so start again.
   - `month_gb` should be about 0.14 higher within 4 minutes: up to 3 until Cloudflare counts it, and the minute between readings. 100 MB counts as 0.138 GB, since a file goes as base64.
   - **Turn the route off if it isn't after 5 minutes, or never rises.** Then the relay sees use too late to stop it where 0118 says, or not at all. Put what you saw in a Linear issue. Before the route goes on again, `UNCOUNTED` in `src/meter.ts` has to hold back more for each credential, or the count has to be mended.
2. **Which direction Cloudflare charges for, after a day.** Compare the two sums below for that day with the Realtime line under Manage Account > Billing > Billable Usage. `egressBytes` is what the TURN server sent to the hosts, and `ingressBytes` what it got from them.
   - If the line is `egressBytes` alone, all is as 0118 has it, and a later change can count only that.
   - If it's both together, the route can stay on, since the limits already count both. Write it in 0118, because the most that the app as it ships can send when no revoke works is then 1,071 GB, about $4.
   - **Turn the route off if the line is more than both together, or shows a charge.** Then Cloudflare charges for something that the relay doesn't count.

   In a new shell, first do step 2 of [Deleted accounts](#deleted-accounts) up to its `read` lines, which sets the account id. Then run this line alone, and paste the analytics token from your password manager:

   ```sh
   read -rs "TURN_USAGE?Analytics token: "
   ```

   Then, with the day in both places:

   ```sh
   printf 'header = "Authorization: Bearer %s"' "$TURN_USAGE" | curl -s -K - https://api.cloudflare.com/client/v4/graphql --json '{"query":"{ viewer { accounts(filter: { accountTag: \"'$CLOUDFLARE_ACCOUNT_ID'\" }) { callsTurnUsageAdaptiveGroups(limit: 1, filter: { date_geq: \"<YYYY-MM-DD>\", date_leq: \"<YYYY-MM-DD>\" }) { sum { egressBytes ingressBytes } } } } }"}'
   unset TURN_USAGE
   ```

How soon a revoked credential stops was measured on 2026-12-31: 20 to 286 s in 28 tries, and 10 to 115 s after a credential's own end (0118). `TAIL` in `src/meter.ts` allows 6 minutes for either.

#### On staging

On staging the same four secrets go in with `wrangler secret put <name> --env staging`, before the deploy. Delete them there once the test is done. Staging counts the whole Cloudflare account's use, production's included, and limits only its own sessions. It sends the same email as production, marked as staging's, when its own places are nearly full. `scripts/e2e.mjs` needs none: with `PLXD_TEST_TURN` set it plays Cloudflare's API itself.

### Deleted accounts

Clerk tells the relay that a user is deleted with its `user.deleted` webhook, to `POST /v1/clerk/webhook` (PLX-1612). The relay checks Svix's signature and refuses one whose timestamp is over 5 minutes off. Then it deletes the account's device tokens, its host list and removed list, and everything it keeps for each host, and closes the hosts' connections, as Remove does. It keeps one flag on the account's object for 25 hours, so an access token issued before the deletion, which lasts up to a day, can't add anything back. Then an alarm deletes the flag. Raising an access token's lifetime in Clerk past a day needs a longer flag first (`TOMBSTONE_LIFETIME` in `src/user.ts`).

`CLERK_WEBHOOK_SECRETS` is one Worker secret that holds each instance's signing secret, in `CLERK_ISSUER`'s order, comma-separated. The place decides which instance a secret speaks for, so it can only delete that instance's accounts. One secret alone is production's. `whsec_...,whsec_...` adds the development instance's, and a leading comma sets only that. When `CLERK_ISSUER` changes, change this with it. Without the secret, the relay refuses every webhook. Staging has none, and shares no storage with production.

Each endpoint's URL names its instance in `?instance=`. The relay answers 401 when another instance's secret matched, so two secrets in the wrong order fail Clerk's test instead of deleting from the wrong instance.

Ryan sets it up once, on both instances (PLX-1672). The endpoints come first, because Clerk shows a signing secret only then. Then one deploy carries the code and both secrets together. Don't use `wrangler secret put` for it: that makes and deploys a version of its own, so it drops every connection a second time. Until the deploy, Clerk's webhooks get an error and Svix retries each for about 27 hours, so deploy within a day of step 1.

1. In the Clerk dashboard, open Webhooks and select Add Endpoint, once on each instance. Subscribe each to `user.deleted` only, and create it. Each has its own Signing Secret, which step 2 asks for.
   - Production: `https://relay.parallax.codes/v1/clerk/webhook?instance=clerk.parallax.codes`
   - Development: `https://relay.parallax.codes/v1/clerk/webhook?instance=adjusted-mastodon-8705.clerk.accounts.dev`
2. In zsh, in `relay/` on the commit to deploy, run these in order. Step 3's wrangler reads a pipe and can't ask anything, so it needs a working login, the account, and an install that's already done. The first line has wrangler use its own login rather than a token left in the shell. The last line, the `export`, takes the account from that login, which has one. It prints nothing when it worked. If it prints an error, after the tests' last lines, run `corepack pnpm exec wrangler login` and start again.

   ```sh
   unset CLOUDFLARE_API_TOKEN
   corepack pnpm install --frozen-lockfile
   corepack pnpm test
   export CLOUDFLARE_ACCOUNT_ID="$(corepack pnpm exec wrangler whoami --json | node -p 'JSON.parse(require("fs").readFileSync(0, "utf8")).accounts[0].id')"
   ```

   Then run this line alone, paste the production instance's secret, and press Return. It shows nothing, and the secret doesn't go into the shell's history.

   ```sh
   read -rs "CLERK_PRODUCTION?Production signing secret: "
   ```

   Do the same with this line and the development instance's secret.

   ```sh
   read -rs "CLERK_DEVELOPMENT?Development signing secret: "
   ```

3. Deploy with both, in place of the deploy command above. The `printf` writes them in `CLERK_ISSUER`'s order, production first. When either doesn't start with `whsec_`, or both are the same, it deploys nothing and says so. Then run step 2's two `read` lines again.

   ```sh
   if [[ $CLERK_PRODUCTION == whsec_* && $CLERK_DEVELOPMENT == whsec_* && $CLERK_PRODUCTION != "$CLERK_DEVELOPMENT" ]]; then printf '{"CLERK_WEBHOOK_SECRETS":"%s,%s"}' "$CLERK_PRODUCTION" "$CLERK_DEVELOPMENT" | corepack pnpm exec wrangler deploy --env="" --secrets-file /dev/stdin; else echo "Not deployed: paste two different secrets that start with whsec_"; fi
   unset CLERK_PRODUCTION CLERK_DEVELOPMENT
   curl -s -o /dev/null -w '%{http_code}\n' https://relay.parallax.codes/v1/clerk/webhook
   ```

   The last line should print `405`, which says this code is live: a relay from before it prints `401`. It says nothing about the secrets. Only step 4 proves those. Later deploys keep them, with the plain deploy command.
4. Test each endpoint. In Clerk, on the production instance, open the endpoint's Testing tab, pick `user.deleted`, and select Send Example. Its status should be Succeeded. Then do the same on the development instance. Each deletes an example user who has nothing on the relay. If one Failed with 401, its secret is wrong or the two are swapped. Run steps 2 and 3 again, which deploys again.

Svix retries a webhook that failed, and each retry finishes what's left. If all of them failed, the flag and the host list stay, a host that failed keeps its registration, and the relay logs `account_deletion_unfinished` after 25 hours, a line only staging keeps. In production, look for the message under Failed in the endpoint's Message Attempts, and replay it from there.

Code from before this ignores the flag, and its alarm can be lost: in Miniflare it ran with no handler and was gone. After a rollback to it and the next deploy of this code, replay in Clerk, on each instance, the `user.deleted` messages from the day before the rollback onward. Each replay deletes what an old token added and sets the alarm again.

Workers reach APNs over HTTP/2 in production, but not under `wrangler dev` on macOS (cloudflare/workerd#4841), so test a real push against the deployed relay.

### Spending limits

Cloudflare can stop a product for the whole account at a monthly amount you choose ([spend management](https://developers.cloudflare.com/billing/manage/spend-management/)). The relay uses two such products. In the dashboard, open Billing, then Spend Management. For Workers, and again for Durable Objects, choose Edit the spending limit, enter Monthly limit (USD), save it, and check that it says On.

Neither limit is an exact maximum. Cloudflare counts use and starts the block some time after the limit is reached, says itself that a limit doesn't guarantee a maximum invoice, and keeps charging for what's stored. Neither covers the UDP relay, which has limits of its own, above.

| Limit | What stops | What the relay answers |
| --- | --- | --- |
| [Workers](https://developers.cloudflare.com/workers/platform/spend-management/) | Every Worker on the account, such as the relay and the site's download links. Files served without a Worker, as the browser client's are, still load. | Nothing. Cloudflare answers error 1103 in its place. |
| [Durable Objects](https://developers.cloudflare.com/durable-objects/platform/spend-management/) | New calls to an object, and in one that runs, SQL reads and writes and new alarms. Nearly every route needs an object. Alarms already set wait for the block to end, and one over 7 days late is dropped. | `500 {"error":"paused"}` with a `Retry-After` |

Error 1103 only means that Cloudflare blocks the account's Workers, and a limit is one cause. If Connect says it's paused and neither limit was reached in Spend Management, ask Cloudflare's support. Its docs give no HTTP status for the error, so every client goes by the code in the body. [Cloudflare's sample](https://www.cloudflare.com/cdn-cgi/error/1103) is an HTTP 500 with the text `error code: 1103`. A page can't read that answer, so the browser client takes it that the relay is paused when it can read Cloudflare's own `/cdn-cgi/trace` at the relay's address and not the relay's refusal.

At either, the apps, the browser client, `plxd`, and `plx` say that Parallax Connect is paused, and that work on this computer and on the same network continues. Each asks the relay again after a random 5 to 10 minutes, except a browser's first connect to a computer, which needs a new sign-in and so waits for the user.

Parallax closes no open connection between an app and a computer, and Cloudflare documents that the Durable Objects limit doesn't block messages on open WebSockets. It doesn't say so of the Workers limit. In the relay's tests a stream goes on when its storage and its calls fail at once. A write that fails later resets the stream's object, which ends that connection, and only a real limit can show whether that happens. A computer's own link to the relay can drop too, and the connections through the relay outlive it.

Raise the limit or turn it off to end the block, which takes a few minutes. Otherwise it ends with the next billing period. If it lasted more than a day, open each Clerk endpoint's failed messages and replay them, since Svix stops retrying after about 27 hours and a deleted account's data would otherwise stay.
