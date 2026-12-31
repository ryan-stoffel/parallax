import {
  Agent,
  createServer,
  request as send,
  type ClientRequest,
  type ClientRequestArgs,
  type IncomingMessage,
  type ServerResponse,
} from "node:http";
import type { AddressInfo, Socket } from "node:net";
import { pipeline, type Duplex } from "node:stream";

import { isLoopback } from "../preload/bridge";
import { connectPublic, type Resolve } from "./publicAddress";

// How the side panel's browser reaches another computer's localhost sites (PLX-1993, 0117): a proxy
// on 127.0.0.1 alone, which needs a password only this app has.

/** A connection to a site. Node's http calls `ref` as it uses one again. */
type Site = Duplex & { ref(): unknown };

/** Connects to a port on the other computer. */
export type Open = (port: number) => Promise<Site>;

/** Cookies are sent to every port of localhost, so dev servers' can add up past Node's 16 KB. */
const maxHeaderSize = 64 * 1024;

/**
 * How long a site's connection waits for the next request. Node's servers close theirs after 5 s,
 * and a request sent as one closes is lost.
 */
const REUSE_MS = 4000;

/**
 * Opens connections for http, and keeps each a while for the next request to the same host and port,
 * as a browser does: opening one takes a trip to the other computer. A site may only speak when
 * asked. What it says between an answer's end and the next request ends its connection. What's still
 * on its way when the next request goes out can't be told from that one's answer, here or in a
 * browser. A connection that carried a request's body isn't kept: a site may answer without reading
 * it.
 */
class PortAgent extends Agent {
  /** When each connection that waits is given up. */
  private readonly timers = new WeakMap<Duplex, NodeJS.Timeout>();
  /** What stops listening to each connection between two requests. */
  private readonly unheard = new WeakMap<Duplex, () => void>();
  /** The connections that carried a request's body. */
  private readonly spent = new WeakSet<Duplex>();

  constructor(private readonly open: (hostname: string, port: number) => Promise<Site>) {
    super({ keepAlive: true });
  }

  override createConnection(
    options: ClientRequestArgs,
    done?: (error: Error | null, site: Duplex) => void,
  ): undefined {
    this.open(options.host!, Number(options.port)).then(
      (site) => {
        // Node's http takes its own handler off between two requests, and an error that nothing
        // handles ends the app. Whoever uses the connection hears of its end anyway.
        site.on("error", () => {});
        done?.(null, site);
      },
      (error: Error) => done?.(error, undefined as never),
    );
  }

  // Not Node's own, which sets options that only a TCP socket has.
  override keepSocketAlive(site: Duplex): boolean {
    if (this.spent.has(site)) return false;
    this.timers.set(
      site,
      setTimeout(() => site.destroy(), REUSE_MS),
    );
    return true;
  }

  /**
   * Listens for what the site says once `answer` is whole, though the browser may still read it.
   * `asked` is the browser's request, and `onward` the one to the site.
   */
  hear(answer: IncomingMessage, asked: IncomingMessage, onward: ClientRequest): void {
    const site = answer.socket;
    const { "content-length": length = "0", "transfer-encoding": chunked } = asked.headers;
    if (chunked !== undefined || Number(length) !== 0) {
      this.spent.add(site);
      // Node's http stops passing this on once the answer is whole, though the body may still be on
      // its way, and a browser sends all of it before it reads the answer.
      site.on("drain", () => onward.emit("drain"));
    }
    const said = () => {
      if (answer.complete) site.destroy();
    };
    // Before http's own, for which these bytes may be the answer's last.
    site.prependListener("data", said);
    this.unheard.set(site, () => site.off("data", said));
  }

  override reuseSocket(site: Duplex, request: ClientRequest): void {
    clearTimeout(this.timers.get(site));
    this.unheard.get(site)?.();
    super.reuseSocket(site, request);
  }
}

// Between the browser and here, so not the site's to see, nor its to send on.
const hop = new Set([
  "connection",
  "keep-alive",
  "proxy-authenticate",
  "proxy-authorization",
  "proxy-connection",
]);

/** `raw`'s headers in their order, case, and repeats, without the hop's own. */
const passedOn = (raw: string[]) =>
  raw.flatMap((name, i) => (i % 2 || hop.has(name.toLowerCase()) ? [] : [name, raw[i + 1]!]));

/** Node refuses to send some bytes that it reads, in a url, a header, or a status line. */
const orEnd = (socket: Duplex, step: () => void) => {
  try {
    step();
  } catch {
    socket.destroy();
  }
};

/**
 * Asks the site for what the browser asked and answers with what it says, as it says it. When the
 * site can't be reached, the browser's connection ends with no answer, as a stopped server's does,
 * so a page that waits for its server to come back, as Vite's does, keeps waiting.
 */
function relay(
  agent: PortAgent,
  { hostname, port, pathname, search }: URL,
  request: IncomingMessage,
  response: ServerResponse,
): void {
  orEnd(request.socket, () => {
    const onward = send({
      agent,
      host: hostname,
      port: Number(port || 80),
      path: pathname + search,
      method: request.method,
      headers: passedOn(request.rawHeaders),
      maxHeaderSize,
    });
    // Once there's an answer, only one that breaks off ends the browser's connection, below.
    onward.on("error", () => response.headersSent || request.socket.destroy());
    onward.on("response", (answer) => {
      agent.hear(answer, request, onward);
      orEnd(request.socket, () => {
        response.sendDate = false;
        const headers = passedOn(answer.rawHeaders);
        response.writeHead(answer.statusCode!, answer.statusMessage, headers);
        // An event stream's page waits for these before the first event.
        response.flushHeaders();
        pipeline(answer, response, () => {});
      });
    });
    // The browser's connection, since a response is done once a site answered early, though the
    // browser may still be sending.
    const gone = () => onward.destroy();
    request.socket.on("close", gone);
    request.pipe(onward);
    onward.on("close", () => {
      request.socket.off("close", gone);
      // What a site that answered and left didn't take, which the browser sends before it reads.
      request.resume();
    });
  });
}

/** Carries bytes both ways until either side is done. */
const join = (browser: Duplex, site: Duplex) => pipeline(browser, site, browser, () => {});

/**
 * Starts an HTTP proxy whose loopback is the other computer's, for requests with `login`
 * (`user:password`). It's the only way out of the session that uses it, so besides that computer's
 * ports its pages reach public addresses alone, and nothing on this computer or its networks. Any
 * program or page on this computer can connect to it, and gets nothing without the login.
 */
export async function startProxy(open: Open, resolve: Resolve, login: string) {
  const reach = (hostname: string, port: number) =>
    isLoopback(hostname) ? open(port) : connectPublic(resolve, hostname, port);
  const agent = new PortAgent(reach);
  const expected = `Basic ${Buffer.from(login).toString("base64")}`;
  const known = (request: IncomingMessage) => request.headers["proxy-authorization"] === expected;
  // A large upload over a slow route may take longer than Node's five minutes.
  const server = createServer({ maxHeaderSize, requestTimeout: 0 }, (request, response) => {
    if (!known(request)) {
      response.writeHead(407, { "Proxy-Authenticate": 'Basic realm="Parallax"' }).end();
      return;
    }
    const url = URL.parse(request.url ?? "");
    if (url?.protocol !== "http:") return request.socket.destroy();
    relay(agent, url, request, response);
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  // Chromium's way through a proxy for wss, https, and ws alike.
  server.on("connect", (request: IncomingMessage, browser: Socket, head: Buffer) => {
    browser.on("error", () => {});
    if (!known(request))
      return browser.end(
        'HTTP/1.1 407 Proxy Authentication Required\r\nProxy-Authenticate: Basic realm="Parallax"\r\nContent-Length: 0\r\n\r\n',
      );
    const url = URL.parse(`http://${request.url}`);
    const refuse = () => browser.end("HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\n\r\n");
    if (!url) return refuse();
    reach(url.hostname, Number(url.port || 80)).then((site) => {
      browser.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      site.write(head);
      join(browser, site);
    }, refuse);
  });
  // Chromium closes the connections it no longer wants.
  server.keepAliveTimeout = 0;
  await new Promise<void>((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  return { port: (server.address() as AddressInfo).port };
}
