// How t3-compare.mjs and relay-probe.mjs --routes talk to a T3 server: a ticket, a WebSocket, and
// `server.probe` on it (PLX-1167, PLX-1994). No error quotes what the server sent.
import http from "node:http";
import https from "node:https";

/** Posts for a ticket on a new connection, with no keep-alive to reuse. */
export function ticket(base, token) {
  const url = new URL("/api/auth/websocket-ticket/rpc", base);
  const headers = { authorization: `Bearer ${token}`, "content-length": 0 };
  return new Promise((resolve, reject) => {
    const sent = (url.protocol === "https:" ? https : http).request(url, { method: "POST", agent: false, headers }, (response) => {
      let body = "";
      response.on("data", (chunk) => (body += chunk));
      response.on("end", () => {
        if (response.statusCode !== 200) return reject(new Error(`the ticket answered ${response.statusCode}`));
        // JSON.parse's error quotes the text it read, which could be part of a ticket.
        try {
          resolve(JSON.parse(body).ticket);
        } catch {
          reject(new Error("the ticket's answer wasn't JSON"));
        }
      });
    });
    sent.on("error", reject);
    sent.end();
  });
}

/** One socket, routing each RPC answer and chunk to its request. */
export function openSocket(base, wsTicket) {
  const url = new URL("/ws", base);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  url.searchParams.set("wsTicket", wsTicket);
  url.searchParams.set("orchestrationProtocol", "2");
  url.searchParams.set("clientSurface", "web");
  const socket = new WebSocket(url);
  const waiting = new Map();
  let nextId = 1;
  socket.addEventListener("message", ({ data }) => {
    try {
      for (const message of [JSON.parse(data)].flat()) {
        if (message._tag === "Ping") socket.send(JSON.stringify({ _tag: "Pong" }));
        const answer = waiting.get(message.requestId);
        if (!answer) continue;
        if (message._tag === "Chunk") socket.send(JSON.stringify({ _tag: "Ack", requestId: message.requestId }));
        answer(message);
      }
    } catch {
      // A frame this can't read fails whatever is waiting, with nothing from the frame in the error.
      for (const answer of waiting.values()) answer({ _tag: "Exit" });
      socket.close();
    }
  });
  const call = (tag, onMessage) => {
    const id = String(nextId++);
    waiting.set(id, onMessage);
    socket.send(JSON.stringify({ _tag: "Request", id, tag, payload: {}, headers: [] }));
  };
  const opened = new Promise((resolve, reject) => {
    socket.addEventListener("open", resolve, { once: true });
    socket.addEventListener("error", () => reject(new Error("the socket failed")), { once: true });
  });
  return { socket, call, opened };
}

/** One round trip: T3's `server.probe`, on an open socket. */
export const probe = (session) =>
  new Promise((resolve, reject) =>
    session.call("server.probe", ({ _tag, exit }) => {
      if (_tag !== "Exit") return;
      if (exit?._tag === "Success") resolve();
      else reject(new Error("server.probe failed"));
    }),
  );
