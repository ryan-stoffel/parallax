import { BrowserWindow, session, type Session, type WebContents } from "electron";
import { randomUUID } from "node:crypto";
import { parse, serialize, type DefaultTreeAdapterTypes } from "parse5";

import type { Connection } from "./connection";

export const previewSessions = new WeakSet<Session>();

/** The preview has its own origin and no app preload, browser session or network access. */
export function previewPath(url: string, method: string, origin: string): string | undefined {
  if (method !== "GET" || !url.startsWith(origin + "/")) return;
  const parsed = new URL(url);
  if (parsed.pathname.startsWith("//")) return;
  return parsed.pathname + parsed.search;
}

/** Chromium can issue DNS prefetches before webRequest or CSP sees them. Keep only
 * stylesheet links, with scripting off as in the destination window. */
export function previewHtml(html: string): string {
  const page = parse(html, { scriptingEnabled: false });
  const pending: DefaultTreeAdapterTypes.ParentNode[] = [page];
  while (pending.length) {
    const parent = pending.pop()!;
    parent.childNodes = parent.childNodes.filter((child) => {
      if (!("tagName" in child)) return true;
      if (
        child.tagName === "link" &&
        !child.attrs.some((a) => a.name === "rel" && a.value.toLowerCase() === "stylesheet")
      )
        return false;
      if (child.tagName === "meta" && child.attrs.some((a) => a.name === "http-equiv"))
        return false;
      pending.push(child);
      if ("content" in child) pending.push(child.content);
      return true;
    });
  }
  return serialize(page, { scriptingEnabled: false });
}

export async function openPreviewTunnel(
  sender: WebContents,
  host: Connection,
  id: string,
  trusted: () => Promise<boolean>,
): Promise<boolean> {
  if (!(await trusted())) return false;
  const status = await host.request("preview/share", { action: "status" });
  if ("error" in status || status.result.preview?.id !== id) return false;
  const { remainingMs } = status.result.preview;
  const parent = BrowserWindow.fromWebContents(sender);
  if (!parent || !(remainingMs > 0 && remainingMs <= 900000)) return false;

  const partition = "preview-" + randomUUID();
  const origin = "plx-preview://" + partition;
  const isolated = session.fromPartition(partition, { cache: false });
  // The custom scheme uses IPC only. No Chromium network request, including speculative
  // connections, needs to leave the isolated session.
  isolated.enableNetworkEmulation({ offline: true });
  previewSessions.add(isolated);
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, reply) => reply(false));
  isolated.on("will-download", (event) => event.preventDefault());
  isolated.webRequest.onBeforeRequest((request, reply) => {
    reply({ cancel: !previewPath(request.url, request.method, origin) });
  });
  isolated.protocol.handle("plx-preview", async (request) => {
    const path = previewPath(request.url, request.method, origin);
    if (!path || !(await trusted())) return Response.error();
    const result = await host.request("preview/fetch", { id, path });
    if ("error" in result) return Response.error();
    const bytes = Buffer.from(result.result.data, "base64");
    let mediaType = result.result.mediaType;
    let body: string | Uint8Array<ArrayBuffer> = bytes;
    // Only HTML can be displayed as a document. Normalize its encoding before parsing.
    if (path === "/" && !/^text\/html(?:;|$)/i.test(mediaType)) return Response.error();
    if (/^text\/html(?:;|$)/i.test(mediaType)) {
      try {
        const charset = mediaType.match(/; charset=([a-z0-9._+-]+)$/i)?.[1];
        body = previewHtml(new TextDecoder(charset).decode(bytes));
        mediaType = "text/html; charset=utf-8";
      } catch {
        return Response.error();
      }
    }
    return new Response(body, {
      headers: {
        "Content-Type": mediaType,
        "X-Content-Type-Options": "nosniff",
        "X-DNS-Prefetch-Control": "off",
        "Cache-Control": "no-store",
        "Content-Security-Policy":
          "default-src 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; sandbox allow-same-origin",
      },
    });
  });

  const win = new BrowserWindow({
    ...(process.platform !== "darwin" && { parent }),
    show: false,
    webPreferences: {
      session: isolated,
      sandbox: true,
      nodeIntegration: false,
      contextIsolation: true,
      javascript: false,
      webSecurity: true,
      devTools: false,
      spellcheck: false,
    },
  });
  win.setMenu(null);
  win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  win.webContents.on("will-navigate", (event) => event.preventDefault());
  const close = () => {
    if (!win.isDestroyed()) win.destroy();
  };
  const expiry = setTimeout(close, remainingMs);
  sender.once("destroyed", close);
  win.once("closed", () => {
    sender.off("destroyed", close);
    clearTimeout(expiry);
    isolated.protocol.unhandle("plx-preview");
  });
  try {
    await win.loadURL(origin + "/");
    if (win.isDestroyed()) return false;
    win.show();
    return true;
  } catch {
    close();
    return false;
  }
}
