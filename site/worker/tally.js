// How many times a download link sent a browser to a file: one total for each day and system, in a D1
// database that only Ryan's own Cloudflare login can read (scripts/stats.mjs). The day, the system, and the
// number are all that is kept. Nothing says who asked, or when in the day.
const ADD = "INSERT INTO downloads (day, system, count) VALUES (?1, ?2, 1) ON CONFLICT (day, system) DO UPDATE SET count = count + 1";
const TABLE = "CREATE TABLE IF NOT EXISTS downloads (day TEXT NOT NULL, system TEXT NOT NULL, count INTEGER NOT NULL, PRIMARY KEY (day, system)) STRICT, WITHOUT ROWID";

// Every browser says it's Mozilla. So do many bots, but most of them add what they are or a link about it.
const BROWSER = /^Mozilla\//;
const BOT = /bot|crawl|spider|slurp|preview|headless|lighthouse|compatible;|https?:/i;
const AHEAD = ["Sec-Purpose", "Purpose", "X-Purpose", "X-Moz"];

/** Whether a request is a browser that someone sent to a download, going by what it says of itself. */
export function counts({ method, headers }) {
  const agent = headers.get("User-Agent") ?? "";
  // A browser may ask for a link before anyone presses it.
  const ahead = AHEAD.some((name) => /prefetch|prerender|preview/i.test(headers.get(name) ?? ""));
  return method === "GET" && BROWSER.test(agent) && !BOT.test(agent) && !ahead;
}

/** Adds one to the total of `system` for the day (UTC) of `now`. It never throws: a download goes on without it. */
export async function add(database, system, now) {
  try {
    const one = database.prepare(ADD).bind(new Date(now).toISOString().slice(0, 10), system);
    try {
      await one.run();
    } catch (error) {
      // The very first makes the table, so a deploy has no step for it. After any other failure, the total
      // may have been added to, so it isn't tried again.
      if (!/no such table/.test(error.message)) throw error;
      await database.batch([database.prepare(TABLE), one]);
    }
  } catch {
    // No database, or it's down or past its limit. One download goes uncounted.
  }
}
