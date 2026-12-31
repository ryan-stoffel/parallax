# Parallax Relay

A Cloudflare Worker with Durable Objects that lets a user's devices reach their plxd from anywhere, gives plxd's webhooks a public URL, and carries push notifications ([0068](../docs/decisions/0068-relay.md)). It passes plxd's own TLS between client and host, so it never reads a thread.

- `src/index.ts` routes requests and checks Clerk tokens (`src/clerk.ts`, on `packages/clerk-verify`).
- `src/host.ts` is one host: its registration, plxd's connection, client streams, and held webhooks.
- `src/user.ts` is one user: their hosts, the hosts that left their account, push devices, and request budget. `src/push.ts` sends pushes through APNs.
- `src/turn.ts` gets credentials for Cloudflare's TURN server, for the accounts it's on for, and `src/meter.ts` stops them before they cost anything ([UDP relay](#udp-relay)).
- `src/deletion.ts` takes Clerk's `user.deleted` webhook, which has the relay delete what it keeps for that account ([Deleted accounts](#deleted-accounts)).
- `src/log.ts` writes the log lines that say why a connection closed, and how to read them. Only staging keeps them in Workers Logs: Cloudflare adds the request's URL to each line, and production's URLs carry tokens (PLX-1678).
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

Two computers with no direct path can run their session over Cloudflare's TURN server ([0118](../docs/decisions/0118-udp-relay-route.md)). It takes five Worker secrets. Without all of them nobody gets the route, and every session works as before:

- `TURN_KEY_ID` and `TURN_KEY_API_TOKEN`: a TURN key's id and API token.
- `TURN_ACCOUNT_ID` and `TURN_USAGE_TOKEN`: the Cloudflare account's id, and an API token that reads its analytics and nothing else. The relay counts what the route used with them.
- `TURN_USERS`: the Clerk user ids of the accounts that get it, separated by commas. Production lists only Ryan's account, and not the probe's test account. **Do the [checks on real use](#checks-on-real-use) before adding more.**

#### Limits

Once a minute the Worker reads what Cloudflare counted, and stops the route at either limit until there's room again (0118 has how). When the schedule doesn't run, the meter's own alarm does the same. New sessions then use the relay as before, and those on the route are back on it within about 5 minutes, with no error. Two optional vars set the limits, in GB of 1,000,000,000 bytes, counting both directions:

| Var | Default | Covers |
| --- | --- | --- |
| `TURN_MONTHLY_GB` | 900 | All accounts together, in any 31 days in a row. Cloudflare gives 1,000 GB a month free |
| `TURN_DAILY_GB` | 0.5 | One account's computers together, in a UTC day |

To change one, set it under the top level's `[vars]` in `wrangler.toml` and deploy. Each credential holds 15 GB of the month back, so `TURN_MONTHLY_GB` also sets how many can have the route at once: 60 credentials by default, which is about 40 lasting sessions, and none under 15. One account gets at most 12 of them, a fair share per account. Keep `TURN_DAILY_GB` at 1 or less, since above that the count can pass `TURN_MONTHLY_GB` (0118). A raised one counts for an account already past it from the next day. A value that isn't a number above 0 turns the route off. Raising `TURN_MONTHLY_GB` past 1,000 can cost money.

To see where it stands, run this and wait up to a minute. Production keeps no logs, so it shows only lines from now on. It needs `wrangler login`, since the deploy token above can't do it:

```sh
corepack pnpm exec wrangler tail --env="" --search turn_usage
```

- `route` is `open`, or `closed` with `why`: `monthly_limit`, or `unread` when Cloudflare's count couldn't be read. A line with `"where":"turn_usage"` then says why in `message`.
- `month_gb` is what was used in 31 days, and `month_limit_gb` its limit.
- `accounts_past_day` is how many accounts are past `day_limit_gb` today.
- `credentials` is how many work, `credentials_room` how many there's room for, and `revoked` how many this reading ended.

#### Set up

Ryan sets it up once in production, in the same deploy as the code, because each `wrangler secret put` deploys a version of its own and drops every connection:

1. Deploy `site/` first ([its README](../site/README.md)), so that the privacy policy covers the route before any account has it. Without the secrets nothing goes to `turn.cloudflare.com`, so neither the merge nor a nightly has to wait for this.
2. In the Cloudflare dashboard, open Realtime, then TURN Server, and create a key for production. Its API token shows only once. Don't reuse staging's key.
3. Create the token that reads the count: My Profile > API Tokens > Create Token > Create Custom Token. Name it `parallax-relay-turn-usage`.
   - Permissions: one row only, Account > Account Analytics > Read.
   - Account Resources: Include, then only your account.
   - Client IP Address Filtering: leave it empty, since the relay's address changes.
   - TTL: leave it empty. A token that ends closes the route until it's replaced.

   Its value shows only once. Keep it in your password manager, since step 7 clears it here and the [checks on real use](#checks-on-real-use) need it again. It can read all of the account's analytics and change nothing.
4. In Clerk's production instance, open Users and copy your user id, which starts with `user_`.
5. Do step 2 of [Deleted accounts](#deleted-accounts) up to its `read` lines. Its last line also sets the account id for the next steps. Then run these four lines one at a time, and paste each value. They show nothing.

   ```sh
   read -rs "TURN_ID?TURN key id: "
   read -rs "TURN_TOKEN?TURN API token: "
   read -rs "TURN_USAGE?Analytics token: "
   read -rs "TURN_ACCOUNTS?Your Clerk user id: "
   ```

6. Check that the token can read what the relay asks for, before a deploy drops every connection:

   ```sh
   printf 'header = "Authorization: Bearer %s"' "$TURN_USAGE" | curl -s -K - https://api.cloudflare.com/client/v4/graphql --json '{"query":"{ viewer { accounts(filter: { accountTag: \"'$CLOUDFLARE_ACCOUNT_ID'\" }) { settings { callsTurnUsageAdaptiveGroups { enabled maxDuration notOlderThan maxPageSize } } } } }"}'
   ```

   Deploy only if it says `"enabled":true`, `maxDuration` and `notOlderThan` of at least 2678400 (31 days, in seconds), and `maxPageSize` of at least 10000. With less, every reading fails and the route never opens, so the code has to ask for less at a time first. An error means the token or its permission is wrong.
7. Deploy with all of them, in place of the deploy command above. It deploys nothing when a value doesn't look right. If it fails, run step 5's four lines again first.

   ```sh
   if [[ -n $TURN_ID && -n $TURN_TOKEN && -n $TURN_USAGE && -n $CLOUDFLARE_ACCOUNT_ID && $TURN_ACCOUNTS == user_* ]]; then printf '{"TURN_KEY_ID":"%s","TURN_KEY_API_TOKEN":"%s","TURN_ACCOUNT_ID":"%s","TURN_USAGE_TOKEN":"%s","TURN_USERS":"%s"}' "$TURN_ID" "$TURN_TOKEN" "$CLOUDFLARE_ACCOUNT_ID" "$TURN_USAGE" "$TURN_ACCOUNTS" | corepack pnpm exec wrangler deploy --env="" --secrets-file /dev/stdin; else echo "Not deployed: a value is missing, or the user id doesn't start with user_"; fi
   unset TURN_ID TURN_TOKEN TURN_USAGE TURN_ACCOUNTS
   curl -s -o /dev/null -w '%{http_code}\n' https://relay.parallax.codes/v1/hosts
   ```

   The last line should print `401`. Later deploys keep the secrets.
8. Check that it counts. Run the `wrangler tail` command under [Limits](#limits). Within a minute it should show `"route":"open"`. After the first deploy with a schedule, Cloudflare can take 15 minutes to start it, and until then nobody gets the route. Note its `month_gb`, which already counts what staging's tests used. Then use the route, while nothing on staging does: open a thread on another computer, and wait until the app shows "Fast route through Parallax Connect". Within about 2 minutes `month_gb` has to rise above the figure you noted, and keep rising while you use the thread. **If it doesn't rise, the count doesn't work, and nothing would stop the route at its limits.** Turn it off as below.
9. In the Cloudflare dashboard, open Manage Account > Billing > Billable Usage, select Create budget alert, and set it to $1, or a little over what the account's usage costs in a normal month. It only sends an email, and it doesn't depend on this code.

To turn the route off for everyone, run `corepack pnpm exec wrangler secret delete TURN_USERS --env=""`. Like a deploy, that drops every connection, and the sessions come back without the route. Two other ways:

- `corepack pnpm exec wrangler deploy --env="" --var TURN_MONTHLY_GB:0`, on the commit that is deployed, also revokes the credentials in use. The next deploy without it turns the route on again.
- Deleting the TURN key in the dashboard needs none of this code. Its credentials stop working [soon after, though not at once](https://developers.cloudflare.com/realtime/turn/generate-credentials/#replace-a-hexadecimal-turn-key). When another key replaces it, a session can still get a credential of the old one for up to 7 minutes, and uses the WebSocket meanwhile.

**When a deploy of the relay goes wrong**, for any reason, `wrangler rollback` can't go back past the first deploy that has `TurnMeter`, since [Cloudflare refuses that](https://developers.cloudflare.com/workers/versions-and-deployments/rollbacks/) once a Durable Object class was added. Don't deploy an older commit either. Deploy a fix that keeps `wrangler.toml`'s `v3` migration, the `TURN_METER` binding, and the `TurnMeter` class: revert the change that broke it on top of the current commit.

#### Checks on real use

Do these before `TURN_USERS` lists anyone else in production. They need the analytics token, so nobody has done them yet:

1. **How far behind the count runs.** On staging, send 100 MB between two computers on the route at a known time, and follow `corepack pnpm exec wrangler tail --env staging --search turn_usage`. `month_gb` should show it in under 30 s plus the minute between readings.
2. **Which direction Cloudflare charges for.** After a day of real use, compare the two sums below for that day with the Realtime line under Manage Account > Billing > Billable Usage. If only one is there, a later change can count that one alone. In a new shell, first do step 2 of [Deleted accounts](#deleted-accounts) up to its `read` lines, which sets the account id. Then run this line alone, and paste the analytics token from your password manager:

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

On staging the same five secrets go in with `wrangler secret put <name> --env staging`, before the deploy. Delete them there once the test is done. Staging counts the whole Cloudflare account's use, production's included, and limits only its own sessions. `scripts/e2e.mjs` needs none: with `PLXD_TEST_TURN` set it plays Cloudflare's API itself.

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
