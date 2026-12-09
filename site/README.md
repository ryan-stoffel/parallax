# parallax.codes

The public pages both app stores ask for (PLX-1648): the privacy policy, support, and how to delete an account. A Cloudflare Worker with static assets and no script, apart from the relay's Worker (`relay/`) and the hosted client's (`app.parallax.codes`, [0108](../docs/decisions/0108-hosted-browser-client-guest-links.md)).

| Path | File | Used by |
| --- | --- | --- |
| `/privacy` | `public/privacy.html` | App Store Connect and Play Console's privacy policy URL, the phone app's About page, Clerk's sign-up page |
| `/support` | `public/support.html` | App Store Connect's support URL, the phone app's About page |
| `/delete-account` | `public/delete-account.html` | Play Console's account deletion URL |

- `public/` is everything the site serves. The pages are plain HTML with one stylesheet, `site.css`, in the app's colors (`apps/mobile/src/theme.ts`). They run no script, set no cookie, and load nothing from another origin.
- `public/_headers` sets every response's headers: a CSP of `default-src 'none'` that allows only the site's own stylesheet, images, and font, plus HSTS and the rest.
- `wrangler.toml` is the deploy config: production at the top level and `[env.staging]`.
- An email address goes between `<!--email_off-->` and `<!--/email_off-->`. Without them Cloudflare's Email Address Obfuscation, on by default, shows `[email protected]` and adds a script to decode it, which the CSP blocks.
- `test/pages.test.mjs` checks that no page has script or inline style, that pages load only their own files, that every local link resolves, and that every email address has those comments.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm dev       # http://localhost:8787
```

## The privacy policy is a description of the code

`privacy.html` says what the relay stores, what the phone and the browser client keep, and what the desktop app sends. A change to any of those changes the page in the same pull request: `relay/src/user.ts` and `relay/src/host.ts` (what the relay stores), `relay/wrangler.toml`'s `[observability]` (production keeps no log lines), `relay/src/push.ts` (what a push carries), `apps/desktop/src/main/telemetry.ts` (usage events), the phone app's permissions in `apps/mobile/app.json`, `apps/desktop/src/renderer/hosted/` and the renderer's `localStorage` (what the browser client and the guest page keep in a browser), `daemon/src/server/remote/guest.rs` (what a guest link shows and keeps), and `web/` (what serves them).

## TODOs before production

A fact only Ryan can give shows on the page as an orange `TODO (Ryan)` mark, so none goes live unnoticed. List them:

```sh
grep -n 'class="todo"' public/*.html
```

Production isn't ready until that prints nothing.

## Staging

`parallax-site-staging` is a second Worker on its `workers.dev` URL, with no route on `parallax.codes`. Agents may deploy to it. Deploy with this one command, from `site/`, on a computer where `wrangler` is logged in to the account:

```sh
corepack pnpm deploy:staging
```

`scripts/deploy-staging.mjs` takes no arguments and passes none to wrangler. It gives wrangler only a short list of your shell's variables and no `.env` file, and it deploys only when wrangler's own dry run names the staging Worker. Its guards are the relay's (`relay/scripts/staging-target.mjs`).

## Deploy

Production is Ryan's to deploy, by hand. No workflow deploys it, and agents don't.

`parallax.codes` is already a zone on the Cloudflare account. `wrangler.toml` routes the apex to the Worker as a custom domain, and the deploy creates its DNS record and certificate. The apex has no DNS record today, so nothing is replaced.

Done before the first deploy, on December 9, 2026 (PLX-1670). The pages depend on each, so a change to one means changing the page:

- [x] No TODO is left on the pages.
- [x] The relay is deployed with the code that deletes a deleted account's data, and its Clerk webhooks are set up and tested, as `relay/README.md`'s Deleted accounts says.
- [x] **PostHog discards the IP address.** In project 674045, Settings > Project > IP data capture configuration, "Discard client IP data" is on since December 9, 2026. Events sent before then can hold an address.
- [x] **PostHog keeps events for 1 year.** That is the Free plan's [retention](https://posthog.com/docs/data/events-retention). A paid plan's default is 2 years or more, so an upgrade means changing the page.
- [x] **`support@parallax.codes` reaches Ryan.** Cloudflare Email Routing on `parallax.codes` forwards it to Ryan's Gmail inbox.
- [x] **No visitor or relay logs.** Workers Logs are off for production `parallax-relay` (PLX-1678), `parallax-web`, and this Worker. The zone has no Logpush job, and Web Analytics is off for `parallax.codes` and `app.parallax.codes`.
- [ ] **PostHog's data processing agreement is signed.** The page says PostHog works under one. Ryan was signing it on December 9, 2026.

What's left is Ryan's: confirm the agreement above, deploy, then set the privacy policy URL in Clerk.

1. Deploy and check, with the API token `relay/README.md`'s Deploy describes, whose four permissions cover this Worker too:

```sh
export CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account id>
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm exec wrangler deploy --env=""
curl -s -o /dev/null -w '%{http_code}\n' https://parallax.codes/privacy
curl -sI https://parallax.codes/privacy | grep -i content-security-policy
```

The first `curl` should print `200`, and the second the CSP from `public/_headers`.

2. Set Clerk's production instance's privacy policy URL to `https://parallax.codes/privacy`, so the sign-up page shows it.

The three URLs above go to App Store Connect and Play Console when the phone app is submitted.
