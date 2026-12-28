# parallax.codes

The home page (PLX-1931), the documentation (PLX-1948), and the public pages both app stores ask for (PLX-1648): the privacy policy, support, and how to delete an account. A Cloudflare Worker that serves static files, with one small script for the download links and one for GitHub's counts, and a database of how many downloads there were, apart from the relay's Worker (`relay/`) and the hosted client's (`app.parallax.codes`, [0108](../docs/decisions/0108-hosted-browser-client-guest-links.md)).

| Path | File | Used by |
| --- | --- | --- |
| `/` | `public/index.html` | Anyone who visits `parallax.codes` |
| `/docs`, `/docs/<section>`, `/docs/<section>/<page>` | `docs/`, built by `docs-build/` into `public/docs.html` and `public/docs/` | Every page's header |
| `/privacy` | `public/privacy.html` | App Store Connect and Play Console's privacy policy URL, the phone app's About page, Clerk's sign-up page |
| `/support` | `public/support.html` | App Store Connect's support URL, the phone app's About page |
| `/delete-account` | `public/delete-account.html` | Play Console's account deletion URL |
| `/download`, `/download/<system>` | `worker/download.js`, and `public/download.html` | The home page's download buttons |
| `/licenses`, `/licenses.txt` | `public/licenses.html`, `public/licenses.txt` | The footer on every page |
| `/counts` | `worker/counts.js` | The GitHub button on every page |

- `public/` is everything the site serves. The pages are plain HTML, dark in both color schemes. `public/assets` is all that the pages load, and only `pnpm build` writes there: see [Loading and caching](#loading-and-caching). The stylesheets, pictures, screens, models, and font that go in it are in `assets/`. Every page has `site.css`, with the colors, type, buttons, header, and footer, and runs `site.js`, which keeps the GitHub button's numbers. The home page adds `home.css` and the scripts below. The documentation adds `text.css`, with the type, lists, tables, and contents list of a long page, and `docs.css`. The pages made for reading add `text.css` and `read.css`. Each of those has a picture of the home page's keys at its head, `assets/pieces/*.webp`, and loads no model. No page sets a cookie. The only thing one loads from another origin is the script of Cloudflare's Web Analytics: see [Visits and downloads](#visits-and-downloads).
- `parts.mjs` has what every page shares: `head(path)`, `header(path)`, and `footer(path)`. `pnpm build` puts them in each page in `public/`, between comments such as `<!--header-->` and `<!--/header-->`, so change them there and not in a page. A page that something else builds calls the same functions with its own path, and needs an element with `id="main"`. The header marks the link to that path, or to the section it is in.
- `build.mjs` also fills `<!--contents-->` with a list of the page's own `h2` headings, on the privacy policy and the account deletion page, and `<!--notices-->` with the licenses. The list is links in a `<details>` that a wide screen always shows open. `read.js`, which only those two pages run, moves a light along it to the section being read. The documentation's pages have the same list, from `docs-build/`, and `docs.js` has the same script in it.
- `worker/` is the site's only code on Cloudflare. A link to `/download` goes by the browser's User-Agent, and one to `/download/mac`, `windows`, `windows-arm64`, `linux`, or `linux-arm64` by its name. The script finds the newest nightly on GitHub that has a file for that system, and redirects the browser there. It keeps which file that is for five minutes, and asks GitHub a second time if a request fails. A Mac gets a nightly 15 minutes after its release last changed, and the one before until then: Apple notarizes the dmg after it's published, and nothing on the release says when that's done. The script logs nothing, stores nothing about the visitor, adds one to a count (`worker/tally.js`), and puts no part of a request in a URL. If GitHub doesn't answer, it gives the last file it found, for up to a day, and with none it sends the browser to the releases page. To offer stable releases instead, change what `NIGHTLY` matches.
- `worker/counts.js` answers `/counts` with the repository's stars and forks, as in `{"stars":4,"forks":1}`. The script asks GitHub's API. Without a token that answers 60 requests an hour for each address, and Cloudflare's addresses are shared, so when it refuses, the script reads the same two numbers from the repository's public page and leaves the API alone for half an hour. It keeps the counts for two minutes. After that, whoever asks next waits 0.8 seconds at most for new ones, then gets the last ones while GitHub's answer is kept for the next request. Requests that come at once share one question to GitHub. When GitHub gives none, the script sends the last ones it had, for up to a week, and asks again a minute later. A failure never replaces counts that are kept. With none at all it answers 204, and the button shows no numbers. Each Cloudflare data center keeps its own, and may drop them sooner. Nothing of a visitor's request is in what it asks or keeps.
- Every request to `/counts` or `/download` counts toward the Cloudflare account's daily Worker requests, which the relay uses too. The other files don't, except an address that has none. So a page asks for the counts when it loads, then after 1, 2, 4, and 8 minutes, and every 10 minutes from there: 147 times in a day for a tab that stays visible. A digit that changed rolls over. A hidden tab doesn't ask, and one that is shown again asks at once if its counts are two minutes old or its next time has passed. A browser uses an answer again for two minutes, so the next page usually sends nothing.
- `src/` is the pages' script. `pnpm build` bundles it into `public/assets`: `site.js`, which every page runs, `read.js`, for the contents list, `docs.js`, which runs the documentation, `home.js`, which sets up the download buttons and checks that the browser can draw the models, and `stage.js`, which draws them, with [three.js](https://threejs.org) and each scene in a file of its own. All are committed, so a deploy needs no build. They store nothing and send nothing about the visitor, and the privacy policy says so. The licenses of what the site has from others, such as three.js, the font, and the logos, are served as `/licenses` and `/licenses.txt`. The build writes both from `NOTICES` in `build.mjs`, so add to it with anything new.
- `public/_headers` sets every response's headers: a CSP of `default-src 'none'` that allows only the site's own scripts, stylesheets, images, font, and models, plus HSTS and the rest. On `parallax.codes` alone it also allows the script of Web Analytics and the address it reports to. It also lets a browser keep what is in `/assets` for good.
- `wrangler.toml` is the deploy config: production at the top level and `[env.staging]`.
- An email address goes between `<!--email_off-->` and `<!--/email_off-->`. Without them Cloudflare's Email Address Obfuscation, on by default, shows `[email protected]` and adds a script to decode it, which the CSP blocks.
- `test/pages.test.mjs` checks that each page runs only its own scripts, that they are what `src/` builds, that each page has `parts.mjs`'s header and footer as they are now, that every address and anchor that the stores and apps link to is still there, that each reading page has its picture and no 3D, that a contents list has the page's headings and marks the one being read, that `src/` uses nothing that stores or sends, that input draws a frame even with motion reduced, that the footer's keys take their code and nothing else, that no page has an inline script, handler, or style, that pages and stylesheets load only the site's own files and Web Analytics, which pages have that, and the exact CSP with and without it, that the download buttons know each system, that the terminal's commands are the main README's, that every local link, model, and screen resolves, that the first screen asks for little and for no model a browser can't draw, that each file in `/assets` has the hash of what it holds in its name, and that every email address has those comments. `test/models.test.mjs` checks that the packed models are Blender's, that the light is the one Blender renders, and that the packed font has the letters the site sets. `test/failures.test.mjs` runs `stage.js` and `terminal.js` with files that fail, never come, or come late. `test/docs.test.mjs` checks the documentation's build and search. `test/download.test.mjs` and `test/counts.test.mjs` check the Worker's scripts against made-up answers from GitHub, and `test/worker.test.mjs` that each address reaches its own script, and that no browser keeps the answer that a file is missing. `test/tally.test.mjs` checks what the count of downloads keeps, and that a download goes on without it, and `test/stats.test.mjs` the page that shows it.

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm build     # after a change to src/, assets/, docs/, docs-build/, or parts.mjs
corepack pnpm test
corepack pnpm dev       # http://localhost:8787
```

## The documentation

The text is Markdown in `docs/`, a folder for each section. `docs/threads/composer.md` is served at `/docs/threads/composer`, and a section's `index.md` at `/docs/threads`. `pnpm build` turns it into plain HTML, which is committed. A page reads in full with script off.

To add a page:

1. Write `docs/<section>/<page>.md`. It starts with three lines, all required. `sources` lists the code that proves the page, and isn't shown:

   ```text
   ---
   title: The message box
   description: One plain sentence, for the search and link previews.
   sources: [apps/desktop/src/renderer/Composer.tsx]
   ---
   ```

2. Add its name to `pages` in the section's `section.json`, where the sidebar should have it. `index` goes first. A new section also needs a place in `GROUPS`, in `docs-build/docs.mjs`.
3. Run `corepack pnpm build` and `corepack pnpm test`, and commit `public/` with the text.

A page has paragraphs, `##` and `###` headings, lists, tables, links, `**bold**`, `*italics*`, inline code, `<kbd>` for keys, code blocks marked `sh`, `powershell`, `json`, `toml`, or `text`, and callouts: `> [!NOTE]`, `> [!TIP]`, `> [!WARNING]`. In a table, write a pipe as `\|`, in code too. Link to another page by its address, such as `/docs/computers/connect#in-a-terminal`. A heading's anchor is its text in lowercase, with hyphens for spaces and no other punctuation.

The build stops, and lists every problem with its file and line, on: a link to a page or heading that isn't there, on the rest of this site too; a link that isn't to this site, `https`, or `mailto`; missing front matter; a page that `section.json` doesn't list, or lists without a file; two headings with one anchor; a `###` with no `##` above it; any other HTML; and anything else the format lacks. `docs-build/markdown.mjs` is the parser. It is small and our own, because the format is narrow and a page must be refused rather than come out wrong, and it adds no package.

- `docs-build/docs.mjs` reads the sections and checks them, `page.mjs` lays a page out, and `home.mjs` is the docs' home, with the first steps and the tasks it names. What the home says has to be true of the app, like the home page's claims, and the build stops if a page it links to is gone.
- `src/docs.js` runs the search, the contents beside a page, and the copy buttons. `/`, or Cmd or Ctrl and K, opens the search. It reads `search.json`, which the build writes, the first time someone uses it. What is typed stays in the browser. `src/search.js` finds and ranks: small words such as "how" and "my" never rule a page out, and the closest places follow those that have every other word. When a common question doesn't find its page, put its words in the page's description or a heading, not in the code; `test/docs.test.mjs` has a list of such questions. `src/find.js` shows what is found.
- `src/deck.js` draws the keyboard on the docs' home, from the same models as the home page's keys. Keys go down as you type, and the ones that lead on to a word in the docs are lit. The picture for when it can't draw is `assets/art/deck.webp`, which `node art/stills.mjs http://localhost:8787 deck` takes again.

## The home page's claims

Everything the home page says has to be true of the app today: no award, quote, or user count, and no store badge until the phone app is in a store. The only star count is the live one on the GitHub button, which comes from GitHub: never write one into a page. The app's screens are captures of version 1, which is still being built, and one line in the footer says so. The orchestrator, the diff, and the phones show made-up data, and the same line says some do. The other laptop screens show Ryan's real threads, most of them from building Parallax. Don't repeat their timings as claims. The phone app doesn't draw an orchestrator's own chat yet (PLX-1938), so the page doesn't show or describe that.

The merged pull request count in the counter is a number with a date. To update it, change the four digits, their label, and the date below them in `index.html` together:

```sh
gh api -X GET search/issues -f q='repo:ryan-stoffel/parallax is:pr is:merged' --jq .total_count
```

## The home page's models

Every object on the page is a model, drawn live. `art/models.py` builds most of them with Blender's Python module and writes `art/models/*.glb.gz`, and with them `studio.hdr`, a small render of the softboxes that light every scene. `shapes.py` has the shapes they are made of, and `marks.py` reads the logos from `apps/desktop/src/renderer/logos.tsx`. The laptop, the servers, and the small desktop have a script each in `art/machines/`, with their real sizes, a hinge, and named ports that the page joins cables to. No model has a maker's logo. The Python scripts need Python 3.13 with `bpy`, `numpy`, `Pillow`, and `fonttools`, in a virtual environment outside the repo:

```sh
python art/models.py              # all of them
python art/models.py keys chip    # some: keys phone cards chip counter light
python art/machines/laptop.py     # or server.py, mini.py
node art/pack.mjs                 # then this, for the page's files
```

The page doesn't download those files. `art/pack.mjs` packs each into `assets/models/*.bin`, a fifth of the size, with the same triangles and normals and every point within 0.0003 of a key's width. A file has only what one scene needs. `src/unpack.js` opens it in plain script, because the CSP allows no WebAssembly, and so no Draco. The page doesn't download `studio.hdr` either: `src/room.js` draws the same softboxes. When you change `studio` in `models.py`, change them there too, and a test compares the two.

The globe's land is `assets/models/land.bin`, a list of evenly spaced points, which `node art/land.mjs <ne_110m_land.geojson>` picks from Natural Earth's public domain map. The script has the map's source, commit, and hash. The globe names no place, and its stops are nobody's real location.

- `src/stage.js` draws them on one canvas that covers the screen and follows the scroll, one view per section, and only what is on screen and moving. `src/scenes.js` lists the scenes and where each goes, and `src/needs.js` the models each is made of. `src/materials.js` has the surfaces, `src/laptop.js` what several scenes share about the laptop, and `src/code.js` and `src/encore.js` what typing a certain word at the footer's keys does. The other files have a scene or a few each.
- The laptop's and phones' screens are `assets/screens/*.avif`. To replace them, put new captures in a folder under the names in `art/screens.py` and run `python art/screens.py <folder>`. To add a phone, add its screen there and to `LANES` in `src/things.js`.
- With script off, without WebGL, when the browser drops the canvas, or until a scene is ready, its section shows a picture of the model from `assets/art`. A scene that is ready while the reader looks at its picture starts as the picture is, with `late()`, so the switch doesn't show. After a change to a scene, take them again: run `corepack pnpm dev`, then `CHROME=<path to Chrome> node art/stills.mjs`. It prints where the hero's keys are, which `home.css` repeats as `.k-*`. Then build.
- The pictures at the head of the reading pages are the same keys, set out in `art/pieces.js`. To change one, run `corepack pnpm dev`, then `CHROME=<path to Chrome> node art/pieces.mjs`, and build.
- Under `prefers-reduced-motion` the models are drawn and hold still.

## Loading and caching

The page's text and the hero's picture come first, then its model, then everything else.

- `home.js` is small. `src/start.js` asks for three.js, the first scene's code, and, once the browser has shown it can draw them, that scene's models, all at once. On a phone that is about 300 KB, with the page itself.
- `src/stage.js` then gets the other scenes ready one at a time, the nearest to the reader first, when each is about a screen away. In between, and only on a fast connection without Save-Data, it brings the files of those farther on.
- The terminal pop-up's laptop comes when a reader points at, focuses, or touches its button. If it isn't ready half a second after the press, the pop-up shows its command in a plain frame, and the laptop is there the next time.
- A scene that fails, or takes longer than 8 seconds, gets the class `kept`: its picture stays, with what goes with it, such as the hero's cable and the notification over the phones. One that comes late still takes over. After a failure the other scenes go on loading ahead. While one is only slow, each of the others waits until the reader reaches it. If `home.js` or `stage.js` never runs, `home.css` shows the same after 8 seconds.
- The other sections' pictures are lazy, and wait until the first scene is there or the reader scrolls.
- `assets/sora.woff2` is Sora with only the ASCII letters, which `node art/font.mjs` makes from `art/sora/sora-500.ttf`.

Every file in `public/assets` has a hash of what it holds in its name, such as `hero.1a2b3c4d.webp`. `public/_headers` lets a browser keep it for a year without asking, so a second visit asks only for the page itself, the icon, and the counts. The pages, `mark.svg`, `mark-dark.svg`, and `licenses.txt` keep their plain names, because others link to them, and a browser checks each of them every time.

A deploy never mixes old and new files: a page names the exact files it was built with, and a changed file has another name. Write the plain name in a page, a stylesheet, or `parts.mjs`, as in `/assets/art/hero.webp`, and the build puts the hash in. In `src/`, `files["keys.bin"]` from `src/files.js` gives an address.

For a few seconds after a deploy, some of Cloudflare's servers still have the old version. A new page can then ask one of them for a file it doesn't have yet, such as its stylesheet, and goes without it until the reader reloads. Such an answer isn't kept (see below), so a reload is enough. After a deploy, wait a little before you check the site.

A tab that is open during a deploy may ask for a file that is gone. The section then keeps its picture. The Worker answers with `no-store`, so the browser doesn't keep that answer. Cloudflare's own 404 page would have the year that `_headers` gives everything in `/assets`, which is why `not_found_handling` in `wrangler.toml` is `none`.

## Visits and downloads

**Visits** are in the Cloudflare dashboard, under Web Analytics. The snippet is `VISITS` in `parts.mjs`, with a public token. It's on every page but two: the account deletion page, since a visit there says something about a person, and the 404 page, whose address can be anything. It differs from Cloudflare's in three ways: `async`, so the page's own scripts never wait for it, `fetchpriority="low"`, and `"spa": false`, without which a jump to a heading counts as another page view. A browser loads it only on `parallax.codes`, because `public/_headers` allows it nowhere else, so staging and `pnpm dev` add nothing. The site sends no referrer, even within itself, and Cloudflare counts a page view as a visit when it didn't come from the same site, so expect about as many visits as page views.

**Downloads** are counted by `worker/tally.js` in a D1 database, `parallax-downloads`: one row for each day (UTC) and system, with a number, and nothing else. A browser that `/download` or `/download/<system>` sends to a file adds one. These don't count: `HEAD`, a User-Agent that isn't a browser's or names a bot, a browser that fetches the link ahead of a click, a phone that gets the download page, and the redirect to the releases page when GitHub doesn't answer. The count is of clicks, not installs or people, and a script that says it's a browser can raise it. It is written after the answer is sent, so it never delays a download, and a failure is dropped. To see it, on the computer you deploy from:

```sh
export CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account id>
corepack pnpm stats
```

`scripts/stats.mjs` asks the database through `wrangler` and opens a page at `127.0.0.1` with the totals. Only that computer can open it, it says nothing of the token, and Ctrl+C stops it. Reload the page for new numbers. After `corepack pnpm exec wrangler login` it needs no token.

## The privacy policy is a description of the code

`privacy.html` says what this website runs, what the relay stores, what the phone and the browser client keep, and what the desktop app sends. A change to any of those changes the page in the same pull request: `src/` (the website's scripts), `VISITS` in `parts.mjs` (its visit counts), `worker/` (its download links, their count, and its star and fork counts), `relay/src/user.ts` and `relay/src/host.ts` (what the relay stores), `relay/wrangler.toml`'s `[observability]` (production keeps no log lines), `relay/src/push.ts` (what a push carries), `apps/desktop/src/main/telemetry.ts` (usage events), the phone app's permissions in `apps/mobile/app.json`, `apps/desktop/src/renderer/hosted/` and the renderer's `localStorage` (what the browser client and the guest page keep in a browser), `daemon/src/server/remote/guest.rs` (what a guest link shows and keeps), and `web/` (what serves them).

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
- [x] **PostHog discards the IP address.** In project 674045, Settings > Project > IP data capture configuration, "Discard client IP data" is on since December 9, 2026. Events sent on or before December 9, 2026 can hold an address.
- [x] **PostHog keeps events for 1 year.** That is the Free plan's [retention](https://posthog.com/docs/data/events-retention). A paid plan's default is 2 years or more, so an upgrade means changing the page.
- [x] **`support@parallax.codes` reaches Ryan.** Cloudflare Email Routing on `parallax.codes` forwards it to Ryan's Gmail inbox.
- [x] **No visitor or relay logs.** Workers Logs are off for production `parallax-relay` (PLX-1678), `parallax-web`, and this Worker. The zone has no Logpush job.
- [x] **Web Analytics is on for `parallax.codes` alone**, as "Enable with JS Snippet installation", so Cloudflare adds no script itself (PLX-1991). It's off for `app.parallax.codes`, whose page promises no analytics.
- [x] **PostHog's data processing agreement is signed.** The page says PostHog works under one. Ryan signed it on December 9, 2026.

What's left is Ryan's: deploy, then set the privacy policy URL in Clerk.

1. Deploy and check, with the API token `relay/README.md`'s Deploy describes, with one permission more than its four: Account > D1 > Edit. The first deploy makes the database by its name, and later ones find it. The Worker makes its table with the first download. Without that permission the deploy stops with an error about `database_id`, and the live site stays as it was:

```sh
export CLOUDFLARE_API_TOKEN=<token> CLOUDFLARE_ACCOUNT_ID=<account id>
corepack pnpm install --frozen-lockfile
corepack pnpm test
corepack pnpm exec wrangler deploy --env=""
curl -s -o /dev/null -w '%{http_code}\n' https://parallax.codes/privacy
curl -sI https://parallax.codes/privacy | grep -i content-security-policy
```

The first `curl` should print `200`, and the second the CSP from `public/_headers`, with `cloudflareinsights.com` in it.

Then open `https://parallax.codes` in a browser with no ad blocker. In its network panel, the request to `cloudflareinsights.com/cdn-cgi/rum` should answer 204, and Web Analytics should show the visit within minutes. Cloudflare's [FAQ](https://developers.cloudflare.com/web-analytics/faq/) says that it needs a `Referer` header, and that it's changing to need only `Origin`. This site sends only `Origin`. If no visit shows, that is the likely reason.

2. Set Clerk's production instance's privacy policy URL to `https://parallax.codes/privacy`, so the sign-up page shows it.

The three URLs above go to App Store Connect and Play Console when the phone app is submitted.
