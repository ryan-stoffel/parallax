import { t } from "i18next";
import { RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";

import type { SharedPreview, RemoteSession } from "../../protocol/generated/protocol";
import { useRealConnections } from "../ConnectionStatus";
import { localId, type Host } from "../hosts";
import { AccessRow, card } from "./connectionParts";
import { outlineButton, primaryButton, rowField } from "./parts";

export function PreviewTunnel({
  hosts,
  published,
  sessions,
}: {
  hosts: Host[];
  published: boolean;
  sessions: RemoteSession[];
}) {
  const computers = hosts.filter(({ id }) => id === localId || id.startsWith("account:"));
  const states = useRealConnections(computers.map(({ id }) => id));
  const [refresh, setRefresh] = useState(0);
  if (!states.some((s) => s?.status === "connected" && s.capabilities["previewTunnel"]))
    return null;
  return (
    <div className={card}>
      {computers.map(({ id, name }, index) => {
        const state = states[index];
        if (state?.status !== "connected" || !state.capabilities["previewTunnel"]) return null;
        return (
          <PreviewRow
            key={id}
            id={id}
            name={name}
            published={published}
            sessions={sessions}
            refresh={refresh}
            reload={() => setRefresh((n) => n + 1)}
          />
        );
      })}
    </div>
  );
}

function PreviewRow({
  id,
  name,
  published,
  sessions,
  refresh,
  reload,
}: {
  id: string;
  name: string;
  published: boolean;
  sessions: RemoteSession[];
  refresh: number;
  reload: () => void;
}) {
  const local = id === localId;
  const [sessionId, setSessionId] = useState("");
  const eligible = sessions.filter((s) => s.canPreview && !s.readOnly);
  const [port, setPort] = useState("");
  const [preview, setPreview] = useState<SharedPreview>();
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void window.parallax.request(id, "preview/share", { action: "status" }).then((answer) => {
      if (!current) return;
      setFailed("error" in answer);
      setPreview("result" in answer ? answer.result.preview : undefined);
    });
    return () => {
      current = false;
    };
  }, [id, refresh, published]);

  useEffect(() => {
    if (!preview) return;
    const timer = setTimeout(() => setPreview(undefined), preview.remainingMs);
    return () => clearTimeout(timer);
  }, [preview]);

  async function change() {
    setBusy(true);
    try {
      if (!local) {
        if (preview) setFailed(!(await window.parallax.openPreviewTunnel(id, preview.id)));
        return;
      }
      const answer = await window.parallax.request(
        localId,
        "preview/share",
        preview ? { action: "stop" } : { action: "start", port: Number(port), sessionId },
      );
      setFailed("error" in answer);
      if ("result" in answer) setPreview(answer.result.preview);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }

  if (!local && !preview) return null;
  const valid =
    eligible.some((s) => s.id === sessionId) &&
    /^\d{4,5}$/.test(port) &&
    Number(port) >= 1024 &&
    Number(port) <= 65535;
  return (
    <AccessRow
      title={local ? t("Preview tunnel") : name}
      description={
        local &&
        (published
          ? t(
              "Choose a computer running Parallax Desktop. Share a static site for 15 minutes with scripts disabled.",
            )
          : t("Needs Parallax Connect"))
      }
      status={failed && <span className="block text-meta text-amber-500">{t("Unavailable")}</span>}
    >
      <div className="flex flex-wrap items-center gap-2">
        {local && published && (
          <select
            className={rowField.replace("w-56", "w-44")}
            disabled={!!preview || busy}
            aria-label={t("Device")}
            value={preview?.sessionId ?? sessionId}
            onChange={(e) => setSessionId(e.target.value)}
          >
            <option value="" disabled>
              {t("Device")}
            </option>
            {eligible.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {new Date(s.createdAt).toLocaleString()} · {s.id.slice(0, 8)}
              </option>
            ))}
          </select>
        )}
        {preview ? (
          <span className="font-mono text-meta">127.0.0.1:{preview.port}</span>
        ) : (
          published && (
            <label className="flex items-center gap-1 font-mono text-meta">
              127.0.0.1:
              <input
                className={rowField.replace("w-56", "w-20")}
                aria-label={t("Port")}
                placeholder="5173"
                inputMode="numeric"
                maxLength={5}
                value={port}
                onChange={(e) => setPort(e.target.value)}
              />
            </label>
          )
        )}
        {(published || preview) && (
          <button
            className={preview ? outlineButton : primaryButton}
            disabled={busy || (!preview && !valid)}
            onClick={() => void change()}
          >
            {local ? (preview ? t("Stop") : t("Share")) : t("Open")}
          </button>
        )}
        {local && (
          <button
            className={outlineButton}
            disabled={busy}
            onClick={reload}
            aria-label={t("Refresh")}
            title={t("Refresh")}
          >
            <RefreshCw />
          </button>
        )}
      </div>
    </AccessRow>
  );
}
