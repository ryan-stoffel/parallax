// What host-proof.mjs makes of each host's output. Every host must pass every gate, and every client
// of each delay must make all its calls. Cargo also passes a test that did less, or never ran, so
// that has to fail here (PLX-1886).

/** The gates in order, as daemon/tests/server/relay/host_proof.rs names them. */
export const GATES = ["pairing", "first client", "wrong pin", "final response", "carrier replacement",
  "clients", "idle admin", "nothing held", "no client failed", "revocation", "redial", "done"];
/** Each delay's pairs of clients, one client per route, and the calls each client makes. */
export const PAIRS = 30, ROUTES = ["legacy", "candidate"], CALLS = 50;

/** The clients in pairs `first` up to, not including, `end`. */
export const clientsOf = (first, end) => Array.from({ length: end - first }, (_, i) => first + i)
  .flatMap(pair => ROUTES.map(route => `pair ${pair} ${route}`));

const parsed = json => { try { return JSON.parse(json); } catch { return {}; } };
const some = names => names.slice(0, 6).join(", ") + (names.length > 6 ? `, and ${names.length - 6} more` : "");

export class Host {
  gates = [];
  /** Why each client that ended failed, or null when it passed. */
  clients = new Map();
  /** Where the host first panicked, and its message. A client's panic comes with its result. */
  panic = [];
  /** What the host and its relay held `before` its clients and `after` them, by name. */
  held = {};
  /** The `dials` the proof made, and what its relay counted against each of its limits. */
  limits = {};

  constructor(delay, number, first, end) {
    Object.assign(this, { name: `${delay} ms, host ${number}`, delay, number, first, end });
  }

  /** Reads one line of the host's output. */
  read(line) {
    if (this.panic.length === 1) this.panic.push(line.trim());
    if (!this.panic.length && line.includes(" panicked at ") && !line.includes("::client_attempt'")) this.panic.push(line.trim());
    const [, kind, rest] = line.match(/^host-proof (gate|sample|held|limits) (.+)$/) ?? [];
    if (kind === "gate") this.gates.push(rest);
    if (kind === "sample") this.sample(rest);
    if (kind === "held" || kind === "limits") this[kind] = parsed(rest);
  }

  sample(json) {
    try {
      const { pair, sample } = JSON.parse(json);
      const client = `pair ${pair} ${ROUTES[Number(sample.candidate)]}`;
      const calls = sample.healthMs?.length ?? 0;
      const failure = sample.failure ?? (calls === CALLS ? null : `made ${calls} of ${CALLS} calls`);
      this.clients.set(client, this.clients.has(client) ? "ran twice" : failure);
    } catch {
      this.clients.set("with an unreadable result", json.slice(0, 200));
    }
  }

  /** What the host still held once its clients were gone, as a line, or none. It goes above every
   *  other failure, since a leak can be why a client or a gate failed. */
  leaks() {
    const { before, after } = this.held;
    const changed = Object.keys(before ?? {}).filter(name => after[name] !== before[name]);
    if (!changed.length) return [];
    return [`${this.name} LEAKED: ${changed.map(name => `${name} ${after[name]}, not ${before[name]}`).join("; ")}`];
  }

  /** Why this host didn't pass, a line for each reason, naming the host and the gate or client.
   *  `ended` is its exit code, or says why it was stopped. */
  failures(ended) {
    const reasons = [];
    const skipped = GATES.filter(gate => !this.gates.includes(gate));
    if (ended !== 0) {
      const how = typeof ended === "number" ? `exit code ${ended}` : ended;
      reasons.push(`failed at gate "${this.gates.at(-1) ?? "none yet"}": ${[how, ...this.panic].join(" | ")}`);
    } else if (skipped.length) {
      reasons.push(`never ran gate ${skipped.map(gate => `"${gate}"`).join(", ")}`);
    } else if (this.gates.join() !== GATES.join()) {
      reasons.push(`ran its gates as: ${this.gates.join(", ")}`);
    }
    const { dials, ...limits } = this.limits;
    for (const [name, { fullest, limit }] of Object.entries(limits))
      if (fullest > limit) reasons.push(`had ${fullest} ${name} in a minute, and its relay refuses more than ${limit}`);
    // A dial opens one stream, and a few may open another on a slow runner. PLX-1605 had every
    // candidate do so.
    if (limits.opens?.all > dials * 1.25) reasons.push(`opened ${limits.opens.all} streams for ${dials} dials`);
    if (!dials && ended === 0 && this.gates.includes("nothing held")) reasons.push("never said what its relay counted");
    for (const [client, failure] of this.clients) if (failure) reasons.push(`client ${client}: ${failure.replace(/\s+/g, " ")}`);
    const silent = clientsOf(this.first, this.end).filter(client => !this.clients.has(client));
    // A host that failed before its clients started says so above.
    if (silent.length && (ended === 0 || this.gates.includes("clients")))
      reasons.push(`has no result from ${silent.length} clients: ${some(silent)}`);
    return reasons.map(reason => `${this.name} ${reason}`);
  }
}

/** The clients of `delays` that no host in `hosts` was given, a line for each delay with any. */
export function ungiven(delays, hosts) {
  return delays.flatMap(delay => {
    const given = new Set(hosts.filter(host => host.delay === delay).flatMap(host => clientsOf(host.first, host.end)));
    const missing = clientsOf(0, PAIRS).filter(client => !given.has(client));
    return missing.length ? [`${delay} ms has ${missing.length} clients no host runs: ${some(missing)}`] : [];
  });
}

/** Prints `text` as the last lines and ends this process, whatever still runs. It waits until they're
 *  written, since `process.exit` alone drops what a slow pipe hasn't taken yet. */
export const finish = (text, code) => process.stdout.write(`${text}\n`, () => process.exit(code));
