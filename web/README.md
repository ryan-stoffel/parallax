# app.parallax.codes

The hosted browser client's Worker ([0108](../docs/decisions/0108-hosted-browser-client-guest-links.md)): `parallax-web`, a Cloudflare Worker with static assets and no script, apart from the relay's Worker (`relay/`) and the site's (`site/`). It serves the client's built files and its manifest, and nothing else.

- `apps/desktop`'s `corepack pnpm build:hosted` writes the production build to `dist/` and the staging build to `dist-staging/` (PLX-1619). Both are ignored by git.
- `scripts/finish.mjs <production|staging>` finishes a build for its Worker: it writes `_headers` and `_redirects` from `builds.mjs`, fails when a file is over Workers' 25 MiB, the build is over 20,000 files, or a file a browser keeps can't be ([Caching](#caching)), and writes `manifest.sha256`, every file's SHA-256, which the site serves at `/manifest.sha256`.
- `builds.mjs` holds every response's headers. The `Content-Security-Policy` is the build's own `hostedCsp` (`apps/desktop/src/renderer/hosted/builds.ts`), which is also the page's meta tag, never a copy. The rest are 0108's: HSTS, `nosniff`, `no-referrer`, COOP and CORP `same-origin`, and a `Permissions-Policy` that turns off the camera, microphone, and the rest the client doesn't use. It also holds `Cache-Control`, the one header that differs by path.
- `wrangler.toml` is the deploy config: production at the top level, on `app.parallax.codes` with no `workers.dev` URL, and `[env.staging]`. A path serves only the file at exactly that path (`html_handling = "none"`), so an added `oauth/callback.html` or `g.html` isn't served at `/oauth/callback` or `/g`. The one explicit route is `/g` and `/g/`, a guest link's page (PLX-1622), which `_redirects` serves from `guest.html` with a 200. Every other path, `/` and `/oauth/callback` among them, serves `index.html`.
- `scripts/check-live.mjs <production|staging>` checks every header on the live page, OAuth callback, guest page (`/g` and `/g/`), manifest, the files the pages name in their tags, a script they don't, a `.wasm`, and paths with no file, that a browser keeps only the files it should ([Caching](#caching)), and that each page path serves the page the live manifest lists for it.
- `test/` checks `wrangler.toml`, the headers, and, for each finished build, that `_headers`' CSP is its page's meta CSP, that a browser keeps only files whose hash every browser checks, and that its manifest is current. CI's hosted job builds, finishes, and tests both.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm dev       # http://localhost:8787, serving dist-staging
```

## Size

A build is about 72 MB in about 400 files, most of it the voice model (17 MB, the largest file) and the renderer's fonts and 3D assets. Workers static assets allow 25 MiB a file and 20,000 files on the Free plan, with no limit on the total, so it fits. `finish.mjs` fails a build that doesn't.

## Caching

A browser keeps a few files for a week without asking again (`Cache-Control: public, max-age=604800, immutable`), `cachedFiles` in `builds.mjs`: each page's own `script`, and the stylesheet both pages name. The page can't start without them. Their names hold a hash of their content and their tags the SHA-384, which every browser checks on those two tags, so a kept copy is never the wrong version. `finish.mjs` reads the tags from the finished pages and writes each file a rule of its own in `_headers`. It fails the build when one of the files is missing or has no content hash in its name, or when `_headers` would hold more than Cloudflare's 100 rules.

Everything else keeps Cloudflare's default, `public, max-age=0, must-revalidate`, which has a browser ask again. Safari can still reuse a script from memory in a tab that stays open:

- The pages, so a withdrawn release is gone on the next load.
- The scripts a page names in a `modulepreload` link, such as `renderer-*.js` and `AgentChat-*.js`. Safari ignores the hash on that link, so a copy kept from a tampered deploy would run there. Loading them with `script` tags ahead of the page's own doesn't fix it: Safari refuses the file there, and can still run it for the script that imports it (seen in Safari 27.0.1's engine).
- The chunks the app loads with `import()`, which checks no hash, the fonts, and the `.wasm`.
- A path with no file, which answers with `index.html` and a 200. A rule for `/assets/*` would have a browser keep that page under a script's name.

A tampered deploy can swap one of the kept files under the same name. Once the release is back, a browser that holds the swapped copy blocks it, since the page lists the real file's SHA-384. The page then stays blank, or unstyled if it was the stylesheet, until the copy expires or the user reloads past the cache (Shift and reload). That's why the files are kept a week and not a year. A tampered deploy sends its own headers, so it can also have a browser keep any file for longer, as it could before.

## Staging

`parallax-web-staging` is a second Worker on `https://parallax-web-staging.stoffel-thomas-ryan.workers.dev`, with no route on `parallax.codes`. Its build signs in through Clerk's development instance with its own OAuth application, "Parallax Web Staging" (`ogA2kPLnrMcCNsws`), and reaches the relay's staging Worker. That client id is only in the staging relay's `CLERK_HOSTED_CLIENT_IDS` and test plxds, never in the production relay's or plxd's built-in ids, since agents deploy unreviewed code here.

Agents may deploy to it, with this one command from `web/`, on a computer where `wrangler` is logged in to the account and `packages/relay-tls` is built (`npm run build` there):

```sh
corepack pnpm deploy:staging
```

`scripts/deploy-staging.mjs` takes no arguments and passes none to wrangler. It gives wrangler and the build only a short list of your shell's variables and no `.env` file. It builds the staging client from this checkout, finishes and tests it, and deploys only when wrangler's own dry run names `parallax-web-staging`. Then it checks every header on the live URL. Its guards are the relay's (`relay/scripts/staging-target.mjs`). Agents deploy with nothing else: never `wrangler deploy` on its own, and never `--env=""`, which are production.

## Deploy

Production is Ryan's to deploy, by hand, from the files of a release he names. No workflow deploys it, and agents don't.

`release.yml` builds the production client once per release, from the release's commit, and attaches `parallax-web-<version>.tar.gz` and its manifest, `parallax-web-<version>.sha256`. The release's `SHA256SUMS` lists both, and each file in the archive as `web/dist/<path>`.

1. `parallax.codes` is already a zone on the Cloudflare account. `wrangler.toml` routes `app.parallax.codes` to the Worker as a custom domain, and the deploy creates its DNS record and certificate.
2. **The API token.** My Profile > API Tokens > Create Token > Create Custom Token, with exactly these four permissions: Account > Workers Scripts > Edit, Account > Account Settings > Read, Zone > Workers Routes > Edit, and Zone > DNS > Edit. Under Account Resources include only Ryan's account, under Zone Resources only `parallax.codes`, and set an expiry. It's the token `relay/README.md` describes, and it covers this Worker too.
3. **What that token can't be narrowed to.** Cloudflare's Workers Scripts permission covers every Worker on its account and can't be limited to one script. So a token that deploys staging on the production account can deploy `parallax-web` too, and the token agents use for `pnpm deploy:staging` can replace the client every browser user runs. The fix is Ryan's call 3 on [PLX-1607](https://linear.app/ryanstoffel/issue/PLX-1607) (0108's "Ryan's calls"): move both staging Workers to a second Cloudflare account and give agents a token for that account only. The staging `workers.dev` URL and its OAuth redirect change with the account.
4. In the zone's settings, keep off anything that rewrites HTML on the way out, such as Email Address Obfuscation and Rocket Loader. They would change `index.html` from the release's and add script the CSP blocks.

The commands, from `web/` in a clean checkout, with the values filled in. `<tag>` is the release, such as `v2612.10101.10000`, and `<version>` is the same without the `v`. The checkout moves to the release's commit first, so `wrangler.toml` and the headers `check-live.mjs` expects are the release's. These have no `#` comments, because zsh doesn't treat a pasted `#` as a comment.

```sh
export CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account id>
git fetch --tags origin && git checkout --detach <tag>
rm -rf release dist && mkdir dist
gh release download <tag> --repo ryan-stoffel/parallax --pattern 'parallax-web-*' --pattern SHA256SUMS --dir release
(cd release && shasum -a 256 -c --ignore-missing SHA256SUMS)
tar -xzf release/parallax-web-<version>.tar.gz -C dist
cmp dist/manifest.sha256 release/parallax-web-<version>.sha256
(cd dist && shasum -a 256 -c manifest.sha256)
corepack pnpm install --frozen-lockfile
corepack pnpm exec wrangler deploy --env=""
node scripts/check-live.mjs production
node ../packages/plx/bin/plx.mjs web verify --release <tag>
```

The first `shasum` should print `OK` for the archive and the manifest, the second `OK` for every file, and `cmp` nothing. `check-live.mjs` should end with "Every path on https://app.parallax.codes sends the production build's 7 headers", and `plx web verify` with "all N paths match". Anyone can run `plx web verify` later. Without `--release` it checks against the release whose manifest the site serves, among the newest 30 and the newest stable, so it works before and after a deploy. It fetches every listed file and the pages a browser lands on, which must be the release's `guest.html` at `/g` and `/g/` and its `index.html` at `/`, `/oauth/callback`, and a random path, and checks each page's CSP header against its own meta CSP and every other response's against `index.html`'s. When the site serves a release other than the newest stable, as after a rollback, it says so. It detects a swap after the fact, when someone runs it, doesn't stop one, and sees an added file only at the paths it fetches.
