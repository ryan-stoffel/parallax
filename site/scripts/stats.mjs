#!/usr/bin/env node
// Shows how many times the site's download links were used (PLX-1991), on a page only this computer can open:
//
//     corepack pnpm stats
//
// It asks the database that worker/tally.js adds to, through wrangler, with the Cloudflare login that a deploy
// uses, and never sees that login itself. The page is served on 127.0.0.1 until Ctrl+C, and asks again each time
// it's reloaded. Nothing is saved.
import { execFile, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { childEnv } from "../../relay/scripts/staging-target.mjs";
import { FILES } from "../worker/download.js";

const site = dirname(dirname(fileURLToPath(import.meta.url)));
const DATABASE = "parallax-downloads"; // wrangler.toml's
const QUERY = "SELECT day, system, count FROM downloads ORDER BY day";
const DAY = 86_400_000;
const NAMES = { mac: "macOS", windows: "Windows", "windows-arm64": "Windows on Arm", linux: "Linux", "linux-arm64": "Linux on Arm" };

/** What to do about an error of wrangler's, going by its words. */
export function advice(words) {
  if (/couldn't find|not found|7404/i.test(words)) return "There's no database yet. The first deploy to production makes it.";
  if (/logged in|wrangler login|non-interactive|necessary to set a CLOUDFLARE_API_TOKEN/i.test(words)) return "You aren't signed in to Cloudflare here. Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID as for a deploy, or run corepack pnpm exec wrangler login. Then start this again.";
  if (/authentication error|not authorized|10000|7403|403/i.test(words)) return "This Cloudflare login can't read the database. An API token needs Account > D1 > Edit, or Read for this page alone.";
  return "Cloudflare didn't give the numbers. Reload the page to ask again.";
}

/** The database's rows, from wrangler. `where` is a test's: `--local`, and where that is. */
export const ask = (where = ["--remote"], env = childEnv(process.env)) => new Promise((done, fail) => {
  const command = ["d1", "execute", DATABASE, ...where, "--json", "--config", join(site, "wrangler.toml"), "--env=", "--command", QUERY];
  execFile(join(site, "node_modules", ".bin", "wrangler"), command, { cwd: site, env, timeout: 60_000 }, (error, out, err) => {
    try {
      if (!error) return done(JSON.parse(out).flatMap(({ results }) => results));
    } catch {
      // Not what was asked for. The words below say what it is.
    }
    // The Worker makes the table with the first download.
    if (/no such table/.test(out + err)) return done([]);
    fail(new Error(advice(`${out}${err}${error?.message ?? ""}`)));
  });
});

/** Totals of `rows` up to the day (UTC) of `now`: for each system, all of them together, and each of the last 30 days. */
export function totals(rows, now) {
  const day = (ago) => new Date(now - ago * DAY).toISOString().slice(0, 10);
  const since = [day(0), day(6), day(29), ""]; // today, 7 days, 30 days, all time
  const good = rows.filter(({ day, count }) => /^\d{4}-\d\d-\d\d$/.test(day) && Number.isSafeInteger(count) && count > 0);
  const sum = (some) => some.reduce((total, { count }) => total + count, 0);
  const spans = (some) => since.map((from) => sum(some.filter((row) => row.day >= from)));
  const systems = [...new Set([...Object.keys(FILES), ...good.map(({ system }) => system)])];
  return {
    all: spans(good),
    systems: systems.map((system) => ({ name: NAMES[system] ?? system, spans: spans(good.filter((row) => row.system === system)) })),
    days: Array.from({ length: 30 }, (_, i) => day(29 - i)).map((date) => {
      const those = good.filter((row) => row.day === date);
      return { date, count: sum(those), systems: systems.map((system) => sum(those.filter((row) => row.system === system))) };
    }),
    first: good.map((row) => row.day).sort()[0],
  };
}

const escaped = (text) => String(text).replace(/[&<>"]/g, (sign) => `&#${sign.charCodeAt()};`);
const number = (count) => count.toLocaleString("en-US");
const named = (date) => new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const SPANS = ["Today", "7 days", "30 days", "All time"];

/** The last 30 days as bars. A pointer on a day shows its number, and the table below has them all. */
function chart(days) {
  const [wide, high, foot] = [900, 200, 26];
  const top = Math.max(...days.map(({ count }) => count), 1);
  const step = wide / days.length;
  const bars = days.map(({ date, count }, i) => {
    const [x, tall] = [i * step, count ? Math.max((count / top) * (high - 28), 4) : 0];
    const at = Math.min(Math.max(x + step / 2, 46), wide - 46);
    return `<g><rect class="hit" x="${x}" y="0" width="${step}" height="${high}"/>${count ? `<path d="M${x + 4} ${high}v${4 - tall}q0 -4 4 -4h${step - 16}q4 0 4 4v${tall - 4}z"/>` : ""}<text class="said" x="${at}" y="16">${named(date)}: ${number(count)}</text>${i % 7 === 1 ? `<text x="${x + step / 2}" y="${high + foot - 6}">${named(date)}</text>` : ""}</g>`;
  });
  return `<svg viewBox="0 0 ${wide} ${high + foot}" role="img" aria-label="Downloads on each of the last 30 days. The table below has the numbers."><line x1="0" x2="${wide}" y1="${high}" y2="${high}"/>${bars.join("")}</svg>`;
}

const table = (name, heads, rows) => `<div class="wide"><table><caption class="sr">${name}</caption><thead><tr>${heads.map((head) => `<th scope="col">${escaped(head)}</th>`).join("")}</tr></thead><tbody>${rows.map(([first, ...others]) => `<tr><th scope="row">${escaped(first)}</th>${others.map((count) => `<td${count ? "" : ' class="none"'}>${number(count)}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;

const shell = (body) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Downloads · Parallax</title>
    <link rel="icon" href="/mark.svg" type="image/svg+xml">
    <link rel="stylesheet" href="/site.css">
    <link rel="stylesheet" href="/stats.css">
  </head>
  <body>
    <main>
      <p class="brand"><img src="/mark-dark.svg" alt="" width="24" height="24">Parallax</p>
      <h1>Downloads</h1>
      ${body}
    </main>
  </body>
</html>
`;

/** The page, for `rows` of the database. */
export function page(rows, now) {
  const { all, systems, days, first } = totals(rows, now);
  return shell(`<p class="lead">Clicks on a download link, not installs or people. Someone who clicks twice counts twice, and a script can add to the number. Days are in UTC.</p>
      <dl class="tiles">${SPANS.map((span, i) => `<div><dt>${span}</dt><dd>${number(all[i])}</dd></div>`).join("")}</dl>
      <h2>Last 30 days</h2>
      ${chart(days)}
      <h2>By system</h2>
      ${table("Downloads by system", ["System", ...SPANS], systems.map(({ name, spans }) => [name, ...spans]))}
      <h2>By day</h2>
      ${table("Downloads by day", ["Day", "All", ...systems.map(({ name }) => name)], days.toReversed().map(({ date, count, systems: each }) => [named(date), count, ...each]))}
      <p class="small">${first ? `The first one counted was on ${first}.` : "None is counted yet."} Downloads straight from GitHub and the app's own updates aren't counted. Visits are in <a href="https://dash.cloudflare.com/?to=/:account/web-analytics" rel="noreferrer">Cloudflare's Web Analytics</a>. Only this computer can open this page.</p>`);
}

const HEADERS = {
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src 'self'; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "Cross-Origin-Resource-Policy": "same-origin",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};
const PIECES = {
  "/site.css": ["assets/css/site.css", "text/css"],
  "/stats.css": ["scripts/stats.css", "text/css"],
  "/assets/sora.woff2": ["assets/sora.woff2", "font/woff2"],
  "/mark.svg": ["public/mark.svg", "image/svg+xml"],
  "/mark-dark.svg": ["public/mark-dark.svg", "image/svg+xml"],
};

/** Serves the page on 127.0.0.1, at a port that is free, and gives its address. */
export async function serve(rows = ask, now = Date.now) {
  let asking;
  const server = createServer(async (request, response) => {
    const say = (status, type, body) => response.writeHead(status, { ...HEADERS, "Content-Type": type }).end(request.method === "HEAD" ? undefined : body);
    // Another site's name can be made to lead here, and a browser would then let that site read the page.
    if (request.headers.host !== `127.0.0.1:${server.address().port}`) return say(421, "text/plain", "Open this at 127.0.0.1.\n");
    if (request.method !== "GET" && request.method !== "HEAD") return say(405, "text/plain", "This page only shows numbers.\n");
    if (Object.hasOwn(PIECES, request.url)) return say(200, PIECES[request.url][1], readFileSync(join(site, PIECES[request.url][0])));
    if (request.url !== "/") return say(404, "text/plain", "There is nothing here.\n");
    try {
      // Requests that come while wrangler is asking share its answer.
      asking ??= rows().finally(() => (asking = undefined));
      say(200, "text/html; charset=utf-8", page(await asking, now()));
    } catch (error) {
      say(502, "text/html; charset=utf-8", shell(`<p class="lead">${escaped(error.message)}</p>`));
    }
  });
  await new Promise((done, fail) => server.once("error", fail).listen(0, "127.0.0.1", done));
  return { server, address: `http://127.0.0.1:${server.address().port}/` };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { address } = await serve();
  console.log(`Downloads: ${address}\nCtrl+C stops it.`);
  process.on("SIGINT", () => process.exit(0));
  const [open, ...before] = { darwin: ["open"], win32: ["cmd", "/c", "start", ""] }[process.platform] ?? ["xdg-open"];
  // Without a browser to open, the address above is enough.
  spawn(open, [...before, address], { stdio: "ignore" }).on("error", () => {});
}
