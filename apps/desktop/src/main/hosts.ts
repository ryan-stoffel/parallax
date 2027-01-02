import { app, clipboard, ipcMain, net, powerMonitor, shell, type WebContents } from "electron";
import { t } from "i18next";
import { execFile, execFileSync, spawn, type ChildProcess } from "node:child_process";
import { rmSync } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { homedir, hostname, networkInterfaces } from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

import {
  ErrorCodes,
  REQUEST_METHODS,
  type AccessState,
  type AccountProof,
  type CliKind,
  type DeviceStreamParams,
  type GuestLink,
  type RelayCheckResult,
  type RelayHost,
  type RelayHostsResult,
  type RemoteSessionsResult,
} from "../protocol/generated/protocol";
import {
  gatewayIn,
  isLocalRoute,
  LOCAL_NETWORK_SETTINGS,
  localNetworkOf,
  stderrOf,
  type Probe,
} from "./localNetwork";
import {
  HOME_VARS,
  NPM_INSTALLS,
  type AccessPrompt,
  type AccountAccess,
  type AccountMove,
  type ConnectionState,
  type ConnectState,
  type DeviceHost,
  type DeviceIcon,
  iconFor,
  type JoinedDevice,
  type KeyStanding,
  type LocalNetwork,
  withheldMethods,
  type RendererMethod,
  type RevokeAlso,
  type RemovedJoined,
  type RevokedDevice,
  type RpcResponse,
  type ConnectNotice,
  type Outage,
  type SavedHost,
  type SetupCode,
  type SshHost,
  type SubscribeParams,
  type WatchParams,
} from "../preload/bridge";
import { connectLink, guestLink } from "../preload/hostedClient";
import { addedBack, isRemoved, removalsOf } from "../preload/hostRemovals";
import { editRoutes, isRelay, routeList, type RouteEdit } from "../preload/routeList";
import { attemptEnv } from "../protocol/attempt";
import { logLine } from "../protocol/connectionLog";
import { ConnectPause } from "../protocol/connectPause";
import { NEAR_CAP } from "../protocol/relayCap";
import {
  accountId,
  coalesced,
  waitForListener,
  countPairRun,
  directRoutes,
  EXIT_REMOVED,
  EXIT_UNAVAILABLE,
  keyStandingIn,
  lacks,
  listedThoughRemoved,
  mergeListed,
  parseSignIn,
  relayIdOf,
  Routes,
  joinedNotListed,
  listedKey,
  NoticeWatch,
  outageOf,
  relayOffline,
  RelayRest,
  Rest,
  signsAs,
  silentNames,
  tokenIssuer,
  tokenSubject,
  trustedLists,
  unionLists,
  type Lists,
  type SavedAccount,
  isRelayId,
} from "./accountHosts";
import {
  addCommand,
  deviceHostId,
  isDeviceAddress,
  isDeviceIcon,
  isSshUser,
  mergeFound,
  type ConnectProgram,
  type SavedDevice,
} from "./connect";
import type { ProofKeys } from "../preload/accountProof";
import type { Account } from "./account";
import { localWebUrls } from "./localWeb";
import { moveComputers, type Movable } from "./accountMove";
import {
  backoffMs,
  Connection,
  LOCATE_PLXD,
  sshCommand,
  type ConnectionOptions,
} from "./connection";
import { writeConnectionLine } from "./connectionLogFile";
import { closeDeviceStream, openDeviceStream, sendDeviceStream } from "./devices";
import { HostUpdater } from "./hostUpdate";
import { installPlxd } from "./installPlxd";
import { localhostMoved } from "./localhost";
import {
  checkHost,
  isRoute,
  readSettings,
  writeSettings,
  type SavedLan,
  type Settings,
} from "./settings";
import { deriveDestination } from "./remoteOpen";
import { sshConfigHosts, sshSuggestions } from "./sshConfig";
import {
  closeTerminal,
  installCommand,
  isCliKind,
  isInstallable,
  loginCommand,
  hostLogin,
  openTerminal,
  resizeTerminal,
  runInstall,
  writeTerminal,
  type Command,
  type SshTarget,
} from "./terminal";
import {
  dataDir,
  findPlxd,
  plxdVersion,
  refreshCopy,
  replaceServe,
  keepsService,
  serviceNow,
  serviceRuns,
  serviceStep,
} from "./plxd";
import { requestAccepted, type HostUsage } from "./telemetry";
import { isDev, isNightly } from "./updater";
import { anyWindowVisible, broadcast, perWindow } from "./windows";

// With PLX_IPC_STATS set, the subscription messages sent to renderers and their JSON bytes, for
// the load test (PLX-447), which reads `globalThis.ipcStats` through Playwright's `app.evaluate`.
const ipcStats = process.env["PLX_IPC_STATS"]
  ? ((globalThis as { ipcStats?: { messages: number; bytes: number } }).ipcStats = {
      messages: 0,
      bytes: 0,
    })
  : undefined;

// The methods the renderer may call, checked at runtime because the renderer is untrusted. Per
// 0022 it may call any plxd method, so a new protocol method reaches it by default, unless it's
// added to `withheldMethods` (bridge.ts).
const rendererMethods = new Set<string>(REQUEST_METHODS);
for (const method of withheldMethods) rendererMethods.delete(method);

/** Keeps remote hosts' plxd on the app's version (PLX-700). */
let hostUpdater: HostUpdater | undefined;
/** The version Update everything puts each host's plxd on: the app's next release, else its own. */
let targetVersion = () => app.getVersion();
/**
 * How long `host/update` may take: it downloads plxd, about 30 MB, before it answers. A
 * provider's `providers/upgrade` gets as long.
 */
const UPDATE_TIMEOUT_MS = 15 * 60_000;
/**
 * Longer than plxd's own 3 minute wait for a simulator or emulator to boot. Listing them gets as
 * long: a cold Mac's first `simctl` listing can take over 30 seconds.
 */
const DEVICE_TIMEOUT_MS = 4 * 60_000;

/** How long `providers/list` and `providers/save` may take: each probes agents (PLX-901). */
const PROBE_TIMEOUT_MS = 2 * 60_000;

/**
 * How long `repo/clone` may take (PLX-905). plxd stops a clone git makes no progress on for 5
 * minutes, so this only cuts off a huge repository on a slow link.
 */
const CLONE_TIMEOUT_MS = 60 * 60_000;

/**
 * How long `thread/importable` may take: plxd reads each claude.ai Remote Control session through
 * Claude Code, for up to 2 minutes (PLX-1136). `thread/import` gets `repo/clone`'s, as importing
 * one clones its repository when it isn't here. `thread/remoteControlOrigin` gets this one too, as
 * it reads a session from claude.ai the same way (PLX-1143).
 */
const IMPORTABLE_TIMEOUT_MS = 3 * 60_000;

/**
 * How long each step of moving a thread's work may take (PLX-1992): plxd packs or unpacks up to
 * 1 GiB with git, or fetches `origin`, and gives each git command up to 2 minutes.
 */
const MOVE_TIMEOUT_MS = 10 * 60_000;
const MOVE_METHODS = new Set([
  "thread/inspectWork",
  "thread/packWork",
  "repo/hasCommits",
  "thread/receive",
  "thread/finishMove",
  "thread/undoMove",
]);

/**
 * Every host's connection, by host id: `local`, each saved SSH host, each Connect device, and each
 * LAN computer.
 */
const connections = new Map<string, Connection>();
/** Each window's subscriptions, by the key its preload chose. */
const subscriptions = new Map<WebContents, Map<string, () => void>>();

let settings: Settings = { hosts: [] };
/** Why `settings.json` couldn't be read, which blocks saving over it. */
let settingsError: string | undefined;
const settingsFile = () => path.join(app.getPath("userData"), "settings.json");

/**
 * How telemetry reads usage: from this computer and the others on the account (0091), not one
 * only reachable some other way, which may be someone else's. An older plxd answers no claim.
 */
export const hostUsage: HostUsage = {
  hosts: () => [...connections.keys()].filter((id) => id === "local" || id.startsWith("account:")),
  async claim(hostId) {
    const answer = await connections.get(hostId)?.request("usage/report/claim", {});
    return answer && "result" in answer ? answer.result : undefined;
  },
  async release(hostId, claim) {
    const answer = await connections
      .get(hostId)
      ?.request("usage/report/release", { claimId: claim.claimId });
    return !!answer && "result" in answer;
  },
};

/**
 * Connects to the local plxd, as host id `local`, and to every saved SSH host at once, and
 * serves the `window.parallax` calls that reach plxd or edit the hosts. `target` is the version
 * Update everything puts remote hosts' plxd on.
 */
export function startHosts(signedIn: Account | undefined, target: () => string): void {
  account = signedIn;
  setInterval(() => {
    if (anyWindowVisible() && someoneHere()) void lookForNewComputers();
  }, LOOK_MS).unref();
  // Signing in registers every computer this app is connected to (PLX-1146). Signing in to
  // production with a development session kept moves its computers first (PLX-1465).
  account?.onSignIn(async () => {
    pause.end();
    if (account?.move.pending()) await moveAccount();
    else forgetOtherAccount();
    for (const [hostId, connection] of connections)
      if (connection.state.status === "connected") void joinRelay(hostId, true);
    // The account's computers, which a sign-in to another account changes (0091).
    void discoverAccounts();
  });
  account?.onFinish(finished);
  account?.onSignOut(() => void leaveHere());
  targetVersion = target;
  hostUpdater = new HostUpdater({
    // A dev build leaves other computers' plxd alone (0103): they serve Stable and Nightly too, and
    // public releases have no plxd of its version to install.
    packaged: app.isPackaged && !process.env["PLXD_PATH"] && !isDev(app.getVersion()),
    version: app.getVersion(),
    channel: channel(),
    kindOf: (hostId) => (savedHost(hostId) ? "ssh" : runsOnHost(hostId) ? "remote" : undefined),
    states: () => [...connections].map(([id, each]) => [id, each.state]),
    update: async (hostId, version, now) =>
      (await connections
        .get(hostId)
        ?.request("host/update", { version, ...(now && { now }) }, UPDATE_TIMEOUT_MS)) ?? {
        error: {
          code: ErrorCodes.InternalError,
          message: t("That host isn't in Parallax anymore."),
        },
      },
    runningAgents: async (hostId) => {
      const answer = await connections.get(hostId)?.request("host/health", {});
      return answer && "result" in answer ? answer.result.runningAgents : undefined;
    },
    installSsh: (hostId) => installPlxdOn(hostId),
    osOf: async (hostId) => {
      const answer = await connections.get(hostId)?.request("host/version", {});
      return answer && "result" in answer ? answer.result.os : undefined;
    },
    emit: (event) => broadcast("parallax:hostUpdate", event),
  });
  addConnection(
    "local",
    () => {
      const plxd = localPlxd();
      return plxd === undefined ? undefined : [plxd, "attach"];
    },
    { env: () => exitWithApp },
  );
  // Connect on or off, so a `plxd connect on|off` run outside the app is followed too, and an
  // installed service is kept current either way.
  setInterval(() => {
    void refreshConnect().then(() => keepServing());
    lookAtAddresses();
  }, DISCOVERY_MS);
  addresses = ownAddresses();
  try {
    settings = readSettings(settingsFile());
  } catch (error) {
    settingsError = t(
      "Parallax can't use {{file}}, so it won't save over it: {{why}}. Fix or remove the file, then restart Parallax.",
      { file: settingsFile(), why: (error as Error).message.replace(/\.$/, "") },
    );
    console.error(settingsError);
  }
  for (const host of settings.hosts) addSshConnection(host, host.plxdInstalled);
  for (const computer of settings.lan ?? []) addLanConnection(computer);
  for (const each of savedAccounts()) addAccountConnection(each);

  ipcMain.handle("parallax:connect", () => connectState());
  ipcMain.handle("parallax:setConnect", (_event, on: unknown) =>
    typeof on === "boolean" ? setConnect(on) : "invalid setting",
  );
  ipcMain.handle("parallax:devices", () => deviceHosts());
  ipcMain.handle("parallax:saveDevice", (_event, hostId: unknown, look: unknown) =>
    saveDevice(hostId, look),
  );
  ipcMain.handle("parallax:setDeviceEnabled", (_event, hostId: unknown, enabled: unknown) =>
    typeof enabled === "boolean" ? setDeviceEnabled(hostId, enabled) : undefined,
  );
  ipcMain.handle("parallax:removeDevice", (_event, hostId: unknown) => removeDevice(hostId));
  ipcMain.handle("parallax:editRoutes", (_event, hostId: unknown, edit: unknown) =>
    editAccountRoutes(hostId, edit),
  );
  // Settings > Connections and Add computer ask for the account's computers when they open, and
  // the window's focus and the network do too, and `lookForNewComputers` on a timer (0091).
  ipcMain.handle("parallax:discoverAccount", () => discoverAccounts());
  ipcMain.handle("parallax:connectNotice", () => connectNotice());
  ipcMain.handle("parallax:accountMove", () => moveState());
  ipcMain.handle("parallax:relayUsage", () => relayUsage);
  ipcMain.on("parallax:network", (_event, event: unknown) => void networkChanged(event));
  app.on("browser-window-focus", () => lookAgain());
  ipcMain.handle("parallax:enterSetupCode", (_event, hostId: unknown, code: unknown) =>
    enterSetupCode(hostId, code),
  );
  ipcMain.handle("parallax:showSetupCode", () => showSetupCode());
  ipcMain.handle("parallax:askAgain", (_event, hostId: unknown) => {
    const saved = accountOf(hostId);
    if (!saved) return;
    const id = accountId(saved.hostId);
    const step = accountAccess.get(id)?.step;
    if (startingOver || typedOnly.has(id)) return;
    if (step === "ask") return signIn(id);
    // The step left of the sign-in is the user's to skip.
    if (step === "needsCode" || step === "finishSignIn") return compareCodes(id);
  });
  ipcMain.handle("parallax:answerCompare", (_event, hostId: unknown, allow: unknown) =>
    typeof hostId === "string" && typeof allow === "boolean"
      ? answerCompare(hostId, allow)
      : "invalid request",
  );
  ipcMain.handle("parallax:deviceKey", () => deviceKey());
  ipcMain.handle("parallax:keyStanding", () => keyStanding());
  ipcMain.handle("parallax:startOver", () => startOver());
  ipcMain.handle("parallax:localNetwork", () => localNetwork);
  ipcMain.handle("parallax:startServiceNow", () => startServiceNow());
  ipcMain.handle("parallax:openLocalNetworkSettings", () =>
    shell.openExternal(LOCAL_NETWORK_SETTINGS),
  );
  ipcMain.handle("parallax:accessRequests", () => accessRequests());
  ipcMain.handle("parallax:devicesJoined", () => joinedDevices());
  ipcMain.handle("parallax:closeJoined", (_event, ids: unknown) => {
    if (Array.isArray(ids)) closeJoined(ids);
  });
  ipcMain.handle("parallax:removeJoined", (_event, id: unknown) => removeJoined(id));
  ipcMain.handle("parallax:revokeDevice", (_event, id: unknown, also: unknown) =>
    revokeDevice(id, also),
  );
  ipcMain.handle("parallax:makeDeviceReadOnly", (_event, id: unknown) => makeDeviceReadOnly(id));
  ipcMain.handle("parallax:turnOnReach", (_event, hostId: unknown) => turnOnReach(hostId));
  ipcMain.handle(
    "parallax:answerAccess",
    (_event, id: unknown, allow: unknown, readOnly: unknown) =>
      typeof id === "string" &&
      typeof allow === "boolean" &&
      (readOnly === undefined || typeof readOnly === "boolean")
        ? answerAccess(id, allow, readOnly)
        : "invalid request",
  );
  ipcMain.handle("parallax:browserLink", () => browserLink());
  // Only this desktop's local listener. Keep the relay id and relay routes out of the answer.
  ipcMain.handle("parallax:localWebUrls", async () => {
    const own = await connections.get("local")?.request("relay/id", {});
    return own && "result" in own ? localWebUrls(directRoutes(own.result.routes)) : [];
  });
  ipcMain.handle(
    "parallax:shareWithGuest",
    (_event, hostId: unknown, threadId: unknown, canSuggest: unknown) =>
      shareWithGuest(hostId, threadId, canSuggest === true),
  );
  ipcMain.handle("parallax:copyGuestLink", (_event, link: unknown) => copyGuestLink(link));
  ipcMain.handle("parallax:forgetGuestLink", (_event, link: unknown) => {
    if (typeof link === "string") guestSecrets.delete(link);
  });

  ipcMain.handle("parallax:hosts", () => listedHosts(settings));
  ipcMain.handle("parallax:sshSuggestions", () => sshSuggestions(homedir()));
  ipcMain.handle("parallax:saveHost", (_event, input: unknown, id: unknown) => saveHost(input, id));
  ipcMain.handle("parallax:removeHost", (_event, id: unknown) => removeHost(id));
  ipcMain.handle("parallax:installPlxd", (_event, id: unknown) => installPlxdOn(id));
  ipcMain.handle("parallax:discoverLan", () => discoverLan());
  ipcMain.handle("parallax:pairLan", (_event, target: unknown, code: unknown) =>
    pairLan(target, code),
  );
  ipcMain.handle("parallax:localName", () => localName());
  ipcMain.handle("parallax:registerRelay", () => registerRelay());
  ipcMain.handle("parallax:relayHosts", () => relayHosts());
  ipcMain.handle("parallax:checkRelay", () => checkRelay());
  ipcMain.handle("parallax:removeRelayHost", (_event, hostId: unknown) =>
    typeof hostId === "string" ? relayHosts(hostId) : "invalid host",
  );
  ipcMain.handle("parallax:renameLocal", (_event, name: unknown) => {
    if (typeof name !== "string") return "invalid name";
    const label = name
      .replace(/\p{Cc}/gu, "")
      .trim()
      .slice(0, 64);
    const { localName: _old, ...rest } = settings;
    const error = saveSettings(label ? { ...rest, localName: label } : rest);
    if (error) return error;
    broadcast("parallax:localName", localName());
    // Other Connect devices show this computer by its plxd's name (0056).
    if (connectOn !== undefined)
      void connections.get("local")?.request("host/settings/set", { deviceName: label });
    return undefined;
  });

  // Answers `{error}` rather than throwing, so a bad call reads like any failed request.
  ipcMain.handle(
    "parallax:request",
    (_event, hostId: unknown, method: unknown, params: unknown) => {
      if (typeof method !== "string" || !rendererMethods.has(method)) {
        return invalid(ErrorCodes.MethodNotFound, `unknown method: ${String(method)}`);
      }
      const host = typeof hostId === "string" ? connections.get(hostId) : undefined;
      if (!host) return invalid(ErrorCodes.InvalidParams, `unknown host: ${String(hostId)}`);
      // plxd validates the params' shape; they only have to be an object to be sent.
      if (!isObject(params)) return invalid(ErrorCodes.InvalidParams, "params must be an object");
      // A provider's own update downloads it, which can take minutes (PLX-746), and an emulator
      // can take minutes to boot, or a cold Mac's simulators to list (PLX-886). A list or save
      // probes agents, each in steps of up to 20 s, which can pass the usual 30 s. A clone runs
      // until git is done, as may an import, which can clone; listing what to import reads
      // claude.ai's sessions.
      const timeout =
        method === "providers/upgrade"
          ? UPDATE_TIMEOUT_MS
          : method === "device/boot" || method === "device/state"
            ? DEVICE_TIMEOUT_MS
            : method === "providers/list" || method === "providers/save"
              ? PROBE_TIMEOUT_MS
              : method === "repo/clone" || method === "thread/import"
                ? CLONE_TIMEOUT_MS
                : method === "thread/importable" || method === "thread/remoteControlOrigin"
                  ? IMPORTABLE_TIMEOUT_MS
                  : MOVE_METHODS.has(method)
                    ? MOVE_TIMEOUT_MS
                    : undefined;
      return host.request(method as RendererMethod, params as never, timeout).then((answer) => {
        if ("result" in answer) requestAccepted(method, params);
        return answer;
      });
    },
  );

  ipcMain.handle("parallax:subscribe", (event, hostId: unknown, key: unknown, params: unknown) => {
    if (!isObject(params)) throw new Error("params must be an object");
    const { after, project, logId, run, shell } = params;
    if (typeof key !== "string") throw new Error("invalid subscription key");
    if (typeof logId !== "string") throw new Error("logId must be a string");
    if (typeof after !== "number" || !Number.isSafeInteger(after) || after < 0) {
      throw new Error("after must be a non-negative integer");
    }
    if (project !== undefined && typeof project !== "string") throw new Error("invalid project");
    if (run !== undefined && typeof run !== "string") throw new Error("invalid run");
    if (shell !== undefined && typeof shell !== "boolean") throw new Error("invalid shell");
    const host = connection(hostId);
    const sender = event.sender;
    // A reused key replaces its subscription instead of leaking the old one.
    windowSubscriptions(sender).get(key)?.();
    let ended = false;
    const unsubscribe = host.subscribe(
      {
        after,
        logId,
        // plxd refuses `run` and `shell` without it (PLX-455).
        ...(project !== undefined && { project }),
        ...(run !== undefined && { run }),
        ...(shell !== undefined && { shell }),
      } satisfies SubscribeParams,
      (message) => {
        if (message.type !== "event") {
          ended = true;
          windowSubscriptions(sender).delete(key);
        }
        forward(sender, key, message);
      },
    );
    // It ends at once when `logId` is stale.
    if (!ended) windowSubscriptions(sender).set(key, unsubscribe);
  });

  ipcMain.handle("parallax:watch", (event, hostId: unknown, key: unknown, params: unknown) => {
    if (typeof key !== "string") throw new Error("invalid subscription key");
    if (!isObject(params)) throw new Error("params must be an object");
    const { shell, threadId, chat } = params;
    const watched: WatchParams | undefined =
      shell === true
        ? { shell }
        : typeof threadId === "string"
          ? { threadId, ...(chat === true && { chat }) }
          : undefined;
    if (!watched) throw new Error("params must be {shell: true} or {threadId}");
    const host = connection(hostId);
    const sender = event.sender;
    windowSubscriptions(sender).get(key)?.();
    let ended = false;
    const stop = host.watch(watched, (message) => {
      if (message.type === "error") {
        ended = true;
        windowSubscriptions(sender).delete(key);
      }
      forward(sender, key, message);
    });
    if (!ended) windowSubscriptions(sender).set(key, stop);
  });

  ipcMain.handle("parallax:unsubscribe", (event, key: unknown) => {
    const unsubscribe = subscriptions.get(event.sender)?.get(String(key));
    subscriptions.get(event.sender)?.delete(String(key));
    unsubscribe?.();
  });

  ipcMain.handle("parallax:connectionState", (_event, hostId: unknown) => connection(hostId).state);
  ipcMain.handle("parallax:retry", (_event, hostId: unknown) => {
    pause.end();
    connection(hostId).retry();
  });
  ipcMain.handle("parallax:retryHostUpdate", (_event, hostId: unknown) => {
    if (typeof hostId === "string") hostUpdater?.retry(hostId);
  });
  ipcMain.handle("parallax:updateHostNow", async (_event, hostId: unknown) => {
    if (typeof hostId === "string" && connections.has(hostId))
      await hostUpdater?.updateNow(hostId, targetVersion());
  });

  // A window's terminals (terminal.ts), by an id it picks, which plxd runs (PLX-637): a shell in a
  // thread's folder on its host, or on this computer, an SSH host's login, a CLI's or a provider
  // instance's sign-in, or an agent's install by its provider kind. The renderer names the host
  // and the folder, CLI, instance, or kind; only main decides what runs.
  ipcMain.handle(
    "parallax:openTerminal",
    async (event, id: unknown, target: unknown, cols: unknown, rows: unknown) => {
      if (!isTerminalId(id) || !isObject(target) || !isSize(cols) || !isSize(rows)) {
        return "invalid terminal";
      }
      const { hostId, cli, provider, install, path, threadId, terminalId, connect, login } = target;
      if (typeof hostId !== "string") return "invalid terminal";
      if (typeof path === "string") {
        if (threadId !== undefined && typeof threadId !== "string") return "invalid terminal";
        // A thread's script terminal (PLX-650), which plxd started.
        if (
          terminalId !== undefined &&
          !(typeof threadId === "string" && isScriptTerminal(terminalId))
        )
          return "invalid terminal";
        const host = connections.get(hostId);
        if (!host) return t("That host isn't in Parallax anymore.");
        const params = {
          threadId: threadId ?? "",
          terminalId: terminalId ?? id,
          cwd: path,
          cols,
          rows,
        };
        return openTerminal(event.sender, id, host, params);
      }
      let command: Command | string | undefined;
      if (login === true) command = hostLogin(hostId, settings.hosts, settings.ssh);
      else if (isObject(connect)) {
        const { device, user, headless } = connect;
        if (
          hostId === "local" &&
          isDeviceAddress(device) &&
          (user === undefined || isSshUser(user)) &&
          (headless === undefined || typeof headless === "boolean")
        )
          command = addCommand(device, user, channel(), headless === true, connectProgram());
      } else if (isInstallable(install)) command = await installOn(hostId, install);
      else if (isCliKind(cli)) command = await signInCommand(hostId, cli);
      else if (typeof provider === "string")
        command = await providerSignInCommand(hostId, provider);
      if (!command) return "invalid terminal";
      if (typeof command === "string") return command;
      // It runs on this computer, over ssh for an SSH host, or on a LAN, account, or Connect
      // computer's own plxd (0064, 0091), under an id of its own, so an earlier one's last output
      // and exit never reach it.
      const { file: program, args, env = {} } = command;
      const runner = runsOnHost(hostId) ? connections.get(hostId) : connection("local");
      if (!runner) return t("That host isn't in Parallax anymore.");
      return openTerminal(event.sender, id, runner, {
        threadId: "",
        terminalId: `${id}:${randomUUID()}`,
        command: { program, args, env },
        cols,
        rows,
      });
    },
  );
  // An npm install of an agent on a host, with no terminal (PLX-558).
  ipcMain.handle("parallax:install", async (_event, hostId: unknown, kind: unknown) => {
    if (
      typeof hostId !== "string" ||
      typeof kind !== "string" ||
      !Object.hasOwn(NPM_INSTALLS, kind)
    )
      return "invalid install";
    // runInstall runs here; another computer's install opens in a terminal on its own plxd.
    if (runsOnHost(hostId)) return t("On another computer, agents install in a terminal there.");
    return runInstall(await installOn(hostId, kind));
  });
  ipcMain.on("parallax:terminalInput", (event, id: unknown, data: unknown) => {
    if (isTerminalId(id) && typeof data === "string") writeTerminal(event.sender, id, data);
  });
  ipcMain.on("parallax:resizeTerminal", (event, id: unknown, cols: unknown, rows: unknown) => {
    if (isTerminalId(id) && isSize(cols) && isSize(rows))
      resizeTerminal(event.sender, id, cols, rows);
  });
  ipcMain.on("parallax:closeTerminal", (event, id: unknown) => {
    if (isTerminalId(id)) closeTerminal(event.sender, id);
  });
  // A window's device streams (PLX-886), by an id it picks, through its host's plxd.
  ipcMain.handle("parallax:openDeviceStream", (event, hostId: unknown, params: unknown) => {
    if (typeof hostId !== "string" || !isDeviceStreamParams(params)) return "invalid stream";
    const host = connections.get(hostId);
    if (!host) return t("That host isn't in Parallax anymore.");
    return openDeviceStream(event.sender, host, params);
  });
  ipcMain.on("parallax:sendDeviceStream", (event, id: unknown, data: unknown) => {
    if (typeof id === "string" && (typeof data === "string" || data instanceof Uint8Array))
      sendDeviceStream(event.sender, id, data);
  });
  ipcMain.on("parallax:closeDeviceStream", (event, id: unknown) => {
    if (typeof id === "string") closeDeviceStream(event.sender, id);
  });

  powerMonitor.on("resume", () => {
    pause.end();
    for (const each of connections.values()) {
      each.heartbeat();
      each.endRest();
    }
  });
  app.on("will-quit", () => {
    for (const each of connections.values()) each.dispose();
  });
}

/**
 * How a host's command terminals reach it from this computer: an SSH host by its destination.
 * Undefined for `local`, and for a computer whose commands run on its own plxd (`runsOnHost`),
 * so a remote host's command never runs here.
 */
function sshOf(hostId: string): SshTarget | undefined {
  const saved = savedHost(hostId);
  return saved ? { destination: saved.destination, ssh: settings.ssh ?? "ssh" } : undefined;
}

/**
 * What installs an agent of provider kind `kind` on a host, in its shell (main's terminal.ts).
 * Resolves to an error for people.
 */
async function installOn(hostId: string, kind: string): Promise<Command | string> {
  // A host that's gone has no ssh target, and mustn't install here instead.
  const host = connections.get(hostId);
  if (!host) return t("That host isn't in Parallax anymore.");
  const ssh = sshOf(hostId);
  // A remote host's OS decides its shell; this computer's is known.
  const remote = ssh || runsOnHost(hostId);
  const version = remote ? await host.request("host/version", {}) : undefined;
  if (version && "error" in version)
    return t("Parallax couldn't ask the host which OS it runs: {{why}}", {
      why: version.error.message,
    });
  const os = version && "result" in version ? version.result.os : undefined;
  // Another computer runs it on its own plxd, as if local there, with its own shell.
  if (runsOnHost(hostId)) return installCommand(kind, undefined, platformOf(os), {});
  return installCommand(kind, ssh, process.platform, process.env, os);
}

/**
 * What signs in to `cli` on a host: the binary that host's plxd found, which is the one it runs
 * later, reached as the host's connection is. Resolves to an error for people.
 */
async function signInCommand(hostId: string, cli: CliKind): Promise<Command | string> {
  const host = connections.get(hostId);
  if (!host) return t("That host isn't in Parallax anymore.");
  // Decided before asking, so a remote host's path can never run on this computer.
  const ssh = sshOf(hostId);
  const answer = await host.request("accounts/list", {});
  if ("error" in answer)
    return t("Parallax couldn't ask the host where the CLI is: {{why}}", {
      why: answer.error.message,
    });
  const path = answer.result.clis.find((each) => each.cli === cli)?.path;
  if (!path) return t("That CLI isn't installed on this host anymore.");
  return loginCommand(cli, path, ssh, await hostPlatform(hostId));
}

/**
 * What signs in to provider instance `id` on a host: its `login` argv from the host's plxd, run as
 * it is, with its `loginEnv` and its home's variable set, so a second Codex signs in to its own `CODEX_HOME`. A
 * program that's the one plxd found runs from where it found it, as a CLI's sign-in does.
 * Resolves to an error for people.
 */
async function providerSignInCommand(hostId: string, id: string): Promise<Command | string> {
  const host = connections.get(hostId);
  if (!host) return t("That host isn't in Parallax anymore.");
  const ssh = sshOf(hostId);
  const answer = await host.request("providers/list", { refresh: false });
  if ("error" in answer)
    return t("Parallax couldn't ask the host how to sign in: {{why}}", {
      why: answer.error.message,
    });
  const found = answer.result.providers.find((p) => p.instance.id === id);
  if (!found) return t("That provider isn't on this host anymore.");
  const [program, ...args] = found.login ?? [];
  if (!program) return t("That provider has no sign-in on this host.");
  const { kind, home } = found.instance;
  const homeVar = HOME_VARS[kind];
  const env = {
    ...Object.fromEntries((found.loginEnv ?? []).map((v) => [v.name, v.value ?? ""])),
    ...(homeVar && home ? { [homeVar]: home } : {}),
  };
  const own = found.path && /[^/\\]+$/.exec(found.path)?.[0].replace(/\.\w+$/, "") === program;
  const platform = await hostPlatform(hostId);
  return loginCommand(kind, own ? found.path! : program, ssh, platform, args, env);
}

/**
 * This computer's name in Parallax: the user's, else the computer's own. macOS's is the Computer
 * Name in System Settings, such as "macbook"; elsewhere, the host name.
 */
function localName(): string {
  return settings.localName || (computerName ??= readComputerName());
}
let computerName: string | undefined;
function readComputerName(): string {
  if (process.platform === "darwin") {
    try {
      const name = execFileSync("scutil", ["--get", "ComputerName"], { encoding: "utf8" }).trim();
      if (name) return name;
    } catch {
      // Falls back to the host name.
    }
  }
  return hostname().replace(/\.local$/, "");
}

// An html_render page runs its own inline scripts and forms and loads https resources, nothing
// else, and stays sandboxed even if something opens it outside its frame. A form can't send the
// page anywhere.
const renderPolicy = [
  "sandbox allow-scripts allow-forms",
  "form-action 'none'",
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' https:",
  "style-src 'unsafe-inline' https:",
  "img-src data: blob: https:",
  "font-src data: https:",
  "media-src data: blob: https:",
  "connect-src https:",
].join("; ");

/** A URL's path split at `/`, each part decoded, or "" where it doesn't decode. */
const pathParts = (url: string) =>
  (URL.parse(url)?.pathname ?? "").split("/").map((part) => {
    try {
      return decodeURIComponent(part);
    } catch {
      return "";
    }
  });

/**
 * The html_render page or browser recording (PLX-639) at `plx-render://page/<host>/<run>/<id>`,
 * which that host's plxd keeps with the run's images: a page as a document of its own.
 */
export async function renderPage(url: string): Promise<Response> {
  const [, hostId, runId, imageId] = pathParts(url);
  const host = hostId ? connections.get(hostId) : undefined;
  const page =
    host && runId && imageId
      ? await host.request("agent/image", { runId, imageId }).catch(() => undefined)
      : undefined;
  if (!page || "error" in page)
    return new Response(t("That page isn't on this host."), { status: 404 });
  const { mediaType, data } = page.result;
  const body = Buffer.from(data, "base64");
  // A browser recording (PLX-639) is only a video.
  if (mediaType === "video/webm")
    return new Response(body, { headers: { "Content-Type": "video/webm" } });
  if (mediaType !== "text/html")
    return new Response(t("That page isn't on this host."), { status: 404 });
  return new Response(body, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": renderPolicy,
    },
  });
}

/**
 * A Range header's one byte range (PLX-836): `bytes=a-b` and `bytes=a-` as its first byte and, when
 * given, its last, and `bytes=-n` as the last `suffix` bytes. Undefined without a header, and
 * "invalid" for anything else, more than one range included.
 */
function byteRange(
  header: string | null,
): { start: number; end?: number } | { suffix: number } | "invalid" | undefined {
  if (header === null) return undefined;
  const [, from, to] = /^bytes=(\d*)-(\d*)$/.exec(header.trim()) ?? [];
  if (from === undefined || to === undefined) return "invalid";
  if (from === "") return Number(to) > 0 ? { suffix: Number(to) } : "invalid";
  const start = Number(from);
  if (to === "") return { start };
  return Number(to) >= start ? { start, end: Number(to) } : "invalid";
}

// A streamed file's Content-Type, by its extension. Anything else is bytes. An HTML file is one
// the side panel shows in a frame (PLX-1484).
const streamTypes: Record<string, string> = {
  html: "text/html; charset=utf-8",
  htm: "text/html; charset=utf-8",
  mp4: "video/mp4",
  m4v: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
};

/**
 * A file in a run's folder at `plx-file://file/<host>/<run>/<path>`, each part encoded, for a
 * `<video>` that plays while it loads and seeks (PLX-836). It's read from that host's plxd in
 * `agent/file` slices (0074), the path passed as given, so plxd's rules decide what it serves and
 * only that host's runs answer. Only a host of this app's with `fileChunks` serves one. A Range
 * request gets 206 and the bytes it asks for, and one without gets 200 and the whole file, read a
 * slice each time the player wants more, so a player that pauses or seeks away reads no further.
 * Each answer runs to the range's end: Chromium takes a non-http response's length as the file's,
 * so a shorter one would end the video there. An HTML file is served as a page under
 * `renderPolicy`, for the side panel's frame (PLX-1484).
 */
export async function streamFile(url: string, range: string | null): Promise<Response> {
  const refuse = (status: number, why: string) => new Response(why, { status });
  const parts = pathParts(url);
  const [, hostId, runId, filePath] = parts;
  if (parts.length !== 4 || !hostId || !runId || !filePath)
    return refuse(400, t("That isn't a file's address."));
  const host = connections.get(hostId);
  const chunkBytes =
    host?.state.status === "connected"
      ? host.state.capabilities["fileChunks"]?.["chunkBytes"]
      : undefined;
  if (!host || typeof chunkBytes !== "number" || chunkBytes < 1)
    return refuse(404, t("That host can't stream files."));
  const asked = byteRange(range);
  if (asked === "invalid") return refuse(416, t("Parallax reads one byte range at a time."));

  // One read of the file: its size and the bytes asked for, or the refusal to answer with. plxd
  // refuses a path its rules don't serve as invalid params, and a run it doesn't have as its own.
  const read = async (more: { offset: number; length: number } | { sizeOnly: true }) => {
    const answer = await host
      .request("agent/file", { runId, path: filePath, side: "working", ...more })
      .catch(() => undefined);
    if (!answer) return refuse(502, t("The host didn't answer."));
    if ("error" in answer) {
      const { code, message } = answer.error;
      const status =
        code === ErrorCodes.InvalidParams ? 403 : code === ErrorCodes.ParallaxError ? 404 : 502;
      return refuse(status, message);
    }
    const { exists, size, content } = answer.result;
    if (!exists || size === undefined) return refuse(404, t("That file isn't on this host."));
    return { size, bytes: Buffer.from(content ?? "", "base64") };
  };

  let start = 0;
  let last = Infinity;
  if (asked && "suffix" in asked) {
    const stat = await read({ sizeOnly: true });
    if (stat instanceof Response) return stat;
    start = Math.max(0, stat.size - asked.suffix);
  } else if (asked) {
    start = asked.start;
    last = asked.end ?? Infinity;
  }
  const first = await read({ offset: start, length: Math.min(chunkBytes, last - start + 1) });
  if (first instanceof Response) return first;
  const { size } = first;
  if (asked && start >= size)
    return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${size}` } });
  const end = Math.min(last + 1, size);

  let offset = start;
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      const slice =
        offset === start
          ? first
          : await read({ offset, length: Math.min(chunkBytes, end - offset) });
      const bytes = slice instanceof Response ? undefined : slice.bytes.subarray(0, end - offset);
      // A file that shrank, or a host that stopped answering, ends the read short.
      if (!bytes?.length) return controller.error(new Error("The file stopped short."));
      controller.enqueue(bytes);
      offset += bytes.length;
      if (offset >= end) controller.close();
    },
  });
  const extension = /\.([a-z0-9]+)$/i.exec(filePath)?.[1]?.toLowerCase() ?? "";
  return new Response(end > start ? body : null, {
    status: asked ? 206 : 200,
    headers: {
      "Accept-Ranges": "bytes",
      "Content-Type": streamTypes[extension] ?? "application/octet-stream",
      "Content-Length": String(end - start),
      // A page served here, such as a presented HTML file, runs as html_render's do.
      "Content-Security-Policy": renderPolicy,
      ...(asked && { "Content-Range": `bytes ${start}-${end - 1}/${size}` }),
    },
  });
}

/** A saved SSH host by id. Undefined for this computer, `local`, and for an unknown id. */
export const savedHost = (id: string): SshHost | undefined =>
  settings.hosts.find((h) => h.id === id);

/**
 * A dev or test app's (`PLXD_PATH` or `PLXD_FAKE_BACKEND`) `plxd serve` stops when this app exits,
 * even when it's killed (PLX-990), unless `PLXD_EXIT_WITH` already names the process to stop
 * with, as for an e2e test that reopens the app. The installed app's outlives it: it passes an
 * empty one, so a value from the shell that started the app never reaches its `serve`.
 */
const exitWithApp = {
  PLXD_EXIT_WITH:
    process.env["PLXD_PATH"] || process.env["PLXD_FAKE_BACKEND"]
      ? process.env["PLXD_EXIT_WITH"] || String(process.pid)
      : "",
};

/** The local `plxd` binary (plxd.ts). */
const localPlxd = () =>
  findPlxd({
    env: process.env,
    platform: process.platform,
    packaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
  });

/**
 * How many times this launch has replaced the local serve, or failed to: at most twice, so a
 * re-attach to a serve still shutting down gets one more try. After that the app keeps whatever
 * runs, and `keepServing` tries again later. External daemons do not use up these attempts.
 */
let serveChecks = 0;

/**
 * After an update, the local `plxd serve` may still be the previous app's, since attach reuses a
 * running one (0010). A packaged app replaces it when its version differs from the one it runs,
 * older or newer (a move back to Standard), and reconnects (`replaceServe`). With plxd's login
 * service installed, that's the copy's: the copy is refreshed and the service restarted on it once
 * no agents are running. Otherwise it's the bundled plxd's, which attach then starts. Only a serve a
 * packaged Parallax started is replaced, never a dev checkout's or a plxd on PATH. Not on Windows,
 * whose installer stops every process running from the app's folder, `plxd.exe` included.
 */
async function replaceOtherServe(
  running: string,
  runningAgents?: () => Promise<number | undefined>,
): Promise<boolean> {
  const plxd = process.platform === "win32" ? undefined : bundledPlxd();
  if (!plxd) return false;
  try {
    const installed = /^installed: true$/m.test((await serviceStatus(plxd)) ?? "");
    const copy = installed
      ? await refreshCopy(plxd, homedir(), undefined, undefined, copyFolder())
      : undefined;
    const wanted = copy ? copy.version : await plxdVersion(plxd);
    if (wanted !== undefined && wanted !== running && serveChecks >= 2) {
      console.warn(`parallax: kept plxd serve ${running}, not ${wanted}, after two tries`);
      return false;
    }
    const { stopped, why } = await replaceServe(
      dataDir(process.env, process.platform, homedir()),
      running,
      wanted,
      undefined,
      copy && {
        status: async () => {
          const status = (await serviceStatus(plxd)) ?? "";
          const pid = /^pid: (\d+)$/m.exec(status)?.[1];
          return {
            ...(pid && { pid: Number(pid) }),
            ready: /^answers initialize: true$/m.test(status),
          };
        },
        replace: async () => {
          await runPlxd(copy.plxd, "service", "install", "--replace");
        },
      },
      runningAgents,
    );
    console.log(`parallax: ${why}`);
    if (stopped) serveChecks++;
    return stopped;
  } catch (error) {
    // A failure that repeats, such as a full disk for the copy, mustn't keep plxd from connecting.
    if (++serveChecks < 2) throw error;
    console.warn(`parallax: kept plxd serve ${running} after failing to replace it twice:`, error);
    return false;
  }
}

/**
 * Starts a host's connection, replacing any it had. `destination` names an SSH host and `device`
 * a Connect device in its errors.
 */
function addConnection(
  hostId: string,
  command: () => string[] | undefined,
  options: Pick<
    ConnectionOptions,
    | "destination"
    | "device"
    | "lan"
    | "account"
    | "onRoute"
    | "onCarried"
    | "env"
    | "signedOut"
    | "rest"
  > = {},
) {
  const { destination } = options;
  connections.get(hostId)?.dispose();
  const created = new Connection({
    command,
    ...options,
    clientVersion: app.getVersion(),
    ...(hostId === "local" && { replaceDaemon: replaceOtherServe }),
    onState: (state) => {
      // A replaced or removed connection has nothing more to say.
      if (connections.get(hostId) !== created) return;
      // An SSH host without plxd on PATH gets one more try, from where Parallax installs it.
      if (
        destination !== undefined &&
        state.status === "failed" &&
        state.error.exitCode === 127 &&
        !locating.has(hostId)
      ) {
        locating.add(hostId);
        // After `fail` returns, so the new attempt starts from a settled state.
        return queueMicrotask(() => created.retry());
      }
      broadcast("parallax:state", hostId, state);
      hostUpdater?.onState(hostId, state);
      followAccess(hostId, state);
      if (state.status !== "connected") return;
      void joinRelay(hostId);
      if (hostId === "local") {
        // A new local plxd, such as after `host/update` or a service uninstall, is checked again.
        if (serviceState === "done") serviceState = "check";
        void refreshConnect().then(() => keepServing());
      } else if (hostId.startsWith("tailnet:") || hostId.startsWith("account:"))
        void readLook(hostId);
    },
  });
  connections.set(hostId, created);
  created.start();
}

/**
 * SSH hosts that run `LOCATE_PLXD` instead of `plxd attach` from PATH: those the app installed plxd
 * on (`plxdInstalled`, PLX-642), and those where PATH had none, until the app quits or the host's
 * destination changes.
 */
const locating = new Set<string>();

/** Starts an SSH host's connection, with `locate` through `LOCATE_PLXD` from the start. */
function addSshConnection({ id, destination }: SshHost, locate?: boolean): void {
  if (locate) locating.add(id);
  else locating.delete(id);
  addConnection(
    id,
    () => sshCommand(destination, settings.ssh, locating.has(id) ? [LOCATE_PLXD] : undefined),
    { destination },
  );
}

/**
 * `window.parallax.installPlxd`: installs this app's plxd on an SSH host (`installPlxd`), saves
 * that on the host, then reconnects it through `LOCATE_PLXD`, which runs that one first, from now
 * on. Resolves to an error for people.
 */
async function installPlxdOn(id: unknown): Promise<string | undefined> {
  const host = typeof id === "string" ? savedHost(id) : undefined;
  if (!host) return t("That host isn't in Parallax anymore.");
  const error = await installPlxd(host.destination, app.getVersion(), settings.ssh);
  // Removed or edited meanwhile: its connection isn't this one's to restart.
  const now = savedHost(host.id);
  if (error || now?.destination !== host.destination) return error;
  const installed: SshHost = { ...now, plxdInstalled: true };
  addSshConnection(installed, true);
  return saveSettings({
    ...settings,
    hosts: settings.hosts.map((h) => (h === now ? installed : h)),
  });
}

/** `window.parallax.saveHost`. Its input comes from the renderer, so it's checked here. */
function saveHost(input: unknown, id: unknown): string | undefined {
  if (!isObject(input) || typeof input["name"] !== "string") return "invalid host";
  if (typeof input["destination"] !== "string") return "invalid host";
  const checked = checkHost({ name: input["name"], destination: input["destination"] });
  if (typeof checked === "string") return checked;
  const old = settings.hosts.find((h) => h.id === id);
  if (id !== undefined && !old) return t("That host isn't in Parallax anymore.");
  const host: SshHost = {
    id: old?.id ?? randomUUID(),
    ...checked,
    // The plxd Parallax installed is on the old destination's host.
    ...(old?.plxdInstalled && old.destination === checked.destination && { plxdInstalled: true }),
  };
  const hosts = old ? settings.hosts.map((h) => (h === old ? host : h)) : [...settings.hosts, host];
  const error = saveSettings({ ...settings, hosts });
  if (error) return error;
  // A rename keeps the connection; a new destination needs a new one.
  if (old?.destination !== host.destination) addSshConnection(host);
  return undefined;
}

/** `window.parallax.removeHost`, an SSH host or a LAN computer. Resolves to an error for people. */
function removeHost(id: unknown): string | undefined {
  if (typeof id !== "string") return undefined;
  const lan = settings.lan ?? [];
  const isLan = lan.some((c) => lanHostId(c.fingerprint) === id);
  if (!isLan && !settings.hosts.some((h) => h.id === id)) return undefined;
  const error = saveSettings(
    isLan
      ? { ...settings, lan: lan.filter((c) => lanHostId(c.fingerprint) !== id) }
      : { ...settings, hosts: settings.hosts.filter((h) => h.id !== id) },
  );
  if (error) return error;
  connections.get(id)?.dispose();
  connections.delete(id);
  // Its session token and DPoP key go with it.
  if (isLan) {
    const fingerprint = id.slice("lan:".length);
    const dir = dataDir(process.env, process.platform, homedir());
    rmSync(path.join(dir, "remote-hosts", fingerprint), { force: true });
    // So do the tries at it (`daemon/src/attempt.rs`).
    for (const log of [`${fingerprint}.log`, `${fingerprint}.log.1`])
      rmSync(path.join(dir, "logs", "connect", log), { force: true });
  }
  return undefined;
}

/** Writes the settings and tells every window about the hosts. Resolves to an error for people. */
function saveSettings(next: Settings): string | undefined {
  if (settingsError) return settingsError;
  try {
    writeSettings(settingsFile(), next);
  } catch (error) {
    return t("Parallax couldn't save its settings: {{why}}", { why: (error as Error).message });
  }
  settings = next;
  broadcast("parallax:hosts", listedHosts(next));
  return undefined;
}

// Remote pairing on the LAN (PLX-641, 0065): each paired computer is host `lan:<its certificate
// fingerprint>`, reached with `plxd dial --remote`, which pins the certificate and tries its
// routes in order. Its session token and DPoP key stay in the local plxd's data folder.

const lanHostId = (fingerprint: string) => `lan:${fingerprint}`;

/** The saved hosts as the renderer lists them: SSH hosts, then LAN computers. */
const listedHosts = (from: Settings): SavedHost[] => [
  ...from.hosts,
  ...(from.lan ?? []).map(({ fingerprint, name, routes }) => ({
    id: lanHostId(fingerprint),
    name,
    routes,
  })),
];

/** Whether `hostId` is a computer paired on the LAN. */
const isLanHost = (hostId: string) =>
  (settings.lan ?? []).some((c) => lanHostId(c.fingerprint) === hostId);

/**
 * Whether `hostId` is a computer whose commands, such as an agent's install or sign-in, run in
 * its own plxd's terminals (0064): one paired on the LAN, on the account (0091), or on the tailnet.
 */
const runsOnHost = (hostId: string) =>
  isLanHost(hostId) || hostId.startsWith("account:") || hostId.startsWith("tailnet:");

/** A platform for plxd's `host/version` OS, such as `macOS 26.0`, `windows`, or `linux`. */
const platformOf = (os?: string): NodeJS.Platform =>
  /^windows/i.test(os ?? "") ? "win32" : /^macos/i.test(os ?? "") ? "darwin" : "linux";

/** The platform of a computer a command runs on (`runsOnHost`); this computer's otherwise. */
async function hostPlatform(hostId: string): Promise<NodeJS.Platform> {
  if (!runsOnHost(hostId)) return process.platform;
  const answer = await connections.get(hostId)?.request("host/version", {});
  return platformOf(answer && "result" in answer ? answer.result.os : undefined);
}

/** A route's address without its port: `192.168.1.20` for `192.168.1.20:7341`. */
const routeHost = (route: string) =>
  route.startsWith("[")
    ? route.slice(1, route.indexOf("]"))
    : route.split(":").length === 2
      ? route.split(":")[0]!
      : route;

/** The app's connection to a computer other than this one. */
export const remoteConnection = (hostId: string) =>
  hostId === "local" ? undefined : connections.get(hostId);

/** Whether `hostId` is a computer other than this one that this app knows. */
export const isRemoteHost = (hostId: string) => !!savedHost(hostId) || runsOnHost(hostId);

/** The ssh program, as `sshCommand` runs it. */
export const sshProgram = () => settings.ssh ?? "ssh";

/**
 * An account computer's address, for Open in: its own Tailscale IP, or a direct route. It answers
 * over the relay, so a computer offline or taking too long leaves only the route.
 */
async function accountAddress(hostId: string, routes: string[]): Promise<string | undefined> {
  const asked = connections.get(hostId)?.request("connect/devices", {});
  const answer =
    asked &&
    (await Promise.race([
      asked,
      new Promise<undefined>((resolve) => setTimeout(() => resolve(undefined), 2_000)),
    ]));
  const ip = answer && "result" in answer ? answer.result.self?.ip : undefined;
  const route = directRoutes(routes)[0];
  return ip ?? (route && routeHost(route));
}

/**
 * The ssh destination Open in reaches `hostId`'s `folder` at (PLX-1343): the one the user set, a
 * saved host's, else `deriveDestination`'s. Undefined when it can't tell, or for an unknown host.
 */
export async function sshDestinationOf(
  hostId: string,
  folder: string,
): Promise<string | undefined> {
  const set = settings.sshDestinations?.[hostId];
  if (set) return set;
  const saved = savedHost(hostId);
  if (saved) return saved.destination;
  if (!runsOnHost(hostId)) return undefined;
  const device = savedDevices().find((d) => deviceHostId(d.id) === hostId);
  const lan = settings.lan?.find((c) => lanHostId(c.fingerprint) === hostId);
  const account = savedAccounts().find((a) => accountId(a.hostId) === hostId);
  const route = lan?.routes[0];
  return deriveDestination({
    names: [device?.hostName, device?.name, lan?.name, account?.name],
    aliases: sshConfigHosts(homedir()),
    address:
      device?.ip ??
      (route && routeHost(route)) ??
      (account && (await accountAddress(hostId, account.routes))),
    folder,
  });
}

/**
 * Keeps the ssh destination Open in uses for `hostId`, or with an empty one, forgets it. Resolves
 * to an error for people.
 */
export function setSshDestination(hostId: string, destination: string): string | undefined {
  if (!isRemoteHost(hostId)) return t("That computer isn't in Parallax anymore.");
  const { [hostId]: _old, ...others } = settings.sshDestinations ?? {};
  if (!destination.trim()) return saveSettings({ ...settings, sshDestinations: others });
  const checked = checkHost({ name: "", destination });
  if (typeof checked === "string") return checked;
  return saveSettings({
    ...settings,
    sshDestinations: { ...others, [hostId]: checked.destination },
  });
}

function addLanConnection({ fingerprint, name, routes }: SavedLan): void {
  const rest = new RelayRest(() => routes, pause);
  addConnection(
    lanHostId(fingerprint),
    () => {
      const plxd = localPlxd();
      return plxd === undefined
        ? undefined
        : [plxd, "dial", "--remote", fingerprint, "--", ...rest.dial()];
    },
    { lan: name, env: relayEnv, rest, onRoute: endNotice },
  );
}

/** The signed-in Parallax account, whose token reaches plxd only, never a renderer. */
let account: Account | undefined;

/**
 * `plxd dial`'s sign-in for a `relay:` route (PLX-652), while one is fresh: for account computer
 * `relayId` when given, which may still be on the development account (PLX-1465).
 */
function relayEnv(relayId?: string): Record<string, string> | undefined {
  const token = account?.currentToken(relayId);
  return token ? { PLXD_RELAY_TOKEN: token } : undefined;
}

/** Why there's no token for the account, for people. */
const noToken = () =>
  account?.clerkUnreachable()
    ? t("Parallax can't reach Clerk, its sign-in service. Try again once it's back.")
    : t("Sign in to Parallax from Profile in the sidebar first.");

/**
 * `window.parallax.relayHosts` and `removeRelayHost`: the signed-in account's hosts on Parallax
 * Relay, after removing `remove` if given (PLX-652). Main sends the account's token to plxd, which
 * asks the relay, unless it's paused: Settings reads this on a timer. Answers the hosts, or why not.
 */
async function relayHosts(remove?: string): Promise<RelayHost[] | string> {
  if (remove) {
    const failed = await removeFromAccount(remove);
    if (failed) return failed;
    pause.end();
  }
  const token = await account?.accessToken();
  if (!token) return noToken();
  const local = connections.get("local");
  if (!local) return t("Parallax isn't connected to this computer's plxd.");
  if (pause.on) return t("Parallax Connect is paused");
  const answer = await listHosts(local, token);
  return "error" in answer ? answer.error.message : answer.result.hosts;
}

/**
 * The account's list from `local`'s plxd with `token`, and while computers wait to move to
 * production (PLX-1465), the development account's with it, as one list. A failed read of the
 * development one leaves it out.
 */
async function listHosts(local: Connection, token: string) {
  const answer = await local.request("relay/hosts", { token });
  const from = account?.move.pending()?.signedIn && (await account.move.developmentToken());
  if (!from || "error" in answer) return answer;
  const old = await local.request("relay/hosts", { token: from });
  if ("error" in old) return answer;
  const { hosts, removed = [] } = answer.result;
  const left = old.result.hosts.filter((each) => !hosts.some((h) => h.hostId === each.hostId));
  return {
    ...answer,
    result: { hosts: [...hosts, ...left], removed: [...removed, ...(old.result.removed ?? [])] },
  };
}

/**
 * `window.parallax.checkRelay`: plxd's connection check (PLX-1356), with the account's token, so it
 * checks the sign-in too. Main sends the token straight to plxd. Answers the result, or why not.
 */
async function checkRelay(): Promise<RelayCheckResult | string> {
  const token = await account?.accessToken();
  if (!token) return noToken();
  // Six steps of up to 10 s each, on a relay slow at every one, and a 5 s wait to connect.
  const answer = await connections.get("local")?.request("relay/check", { token }, 70_000);
  if (!answer) return t("Parallax isn't connected to this computer's plxd.");
  return "error" in answer ? answer.error.message : answer.result;
}

/**
 * `window.parallax.registerRelay`: registers this computer's plxd with Parallax Relay under the
 * signed-in account (PLX-652). Main sends the account's token straight to plxd. Answers why not.
 */
async function registerRelay(): Promise<string | undefined> {
  const token = await account?.accessToken();
  if (!token) return noToken();
  const own = await connections.get("local")?.request("relay/id", {});
  if (waitsToMove(own && "result" in own ? own.result.hostId : undefined)) {
    await moveAccount();
    return undefined;
  }
  const answer = await connections.get("local")?.request("relay/register", { token });
  if (!answer) return t("Parallax isn't connected to this computer's plxd.");
  if ("error" in answer) return answer.error.message;
  const user = tokenSubject(token);
  if (own && "result" in own && user) keepJoined(own.result.hostId, user);
  // Ends the `notListed` notice now, rather than at the next look.
  pause.end();
  void discoverAccounts();
  return undefined;
}

/**
 * Whether computer `relayId` is still on the development account after a sign-in to production,
 * so it moves (`moveAccount`) and never registers: a plain registration would take it from the
 * development account and make its plxd drop that account's trust (PLX-1465). Every computer is,
 * an unknown one included, until the development list was read once.
 */
function waitsToMove(relayId: string | undefined): boolean {
  const pending = account?.move.pending();
  if (!pending?.signedIn) return false;
  return !relayId || !pending.hosts || pending.hosts.includes(relayId);
}

/**
 * Registers computer `hostId` with Parallax Relay under the signed-in account, so its threads
 * notify the phone with no switch to turn on (PLX-1146): this computer's plxd and each Parallax
 * Connect computer's. Another computer's plxd signs the registration over the token's hash and
 * this one's posts it, so the token never leaves this computer. With it goes the token's Clerk
 * user id, which that plxd records as its account (0091): without one, it refuses every account
 * sign-in. Quiet when signed out, for any other kind of host, and for a plxd too old to sign.
 *
 * This computer's own registration reads the list first, unless a sign-in asked for it (0091,
 * PLX-1351). `removed` naming its key means the user removed it from another computer while it
 * couldn't hear, so its `relay` goes off, and only a sign-in or a setup brings it back. A key that
 * joined and isn't listed may have been removed before the relay kept marks, or the relay may have
 * lost its data. Nothing here can tell, so it never registers by itself and changes no setting:
 * `notListed` offers the one click that does (`registerRelay`). A key that never joined registers.
 *
 * A computer still on the development account after a sign-in to production waits to move
 * (`moveAccount`) instead, since registering would take it from the development account without
 * its plxd trusting production (PLX-1465).
 */
async function joinRelay(hostId: string, signingIn = false): Promise<void> {
  if (hostId !== "local" && !hostId.startsWith("tailnet:")) return;
  const token = await account?.accessToken();
  const local = connections.get("local");
  if (!token || local?.state.status !== "connected") return;
  if (hostId === "local") {
    const own = await local.request("relay/id", {});
    const hostId = "result" in own ? own.result.hostId : undefined;
    const user = tokenSubject(token);
    if (waitsToMove(hostId)) return;
    if (!signingIn && hostId) {
      const answer = await local.request("relay/hosts", { token });
      const list = "result" in answer ? answer.result : undefined;
      if (list?.removed?.includes(hostId)) {
        await local.request("host/settings/set", { relay: false });
        return;
      }
      const { joinedRelay } = settings;
      const joinedHere = joinedRelay?.hostId === hostId && joinedRelay.user === user;
      if (joinedHere && !list?.hosts.some((host) => host.hostId === hostId)) return;
    }
    const joined = await local.request("relay/register", { token });
    if ("result" in joined && hostId && user) keepJoined(hostId, user);
    return;
  }
  if (waitsToMove(tailnetRelayIds.get(hostId))) return;
  const tokenHash = createHash("sha256").update(token).digest("base64url");
  const userId = tokenSubject(token);
  const issuer = tokenIssuer(token);
  const signed = await connections
    .get(hostId)
    ?.request("relay/sign", { tokenHash, ...(userId && { userId }), ...(issuer && { issuer }) });
  if (signed && "result" in signed)
    await local.request("relay/register", { token, signed: signed.result });
}

/**
 * A sign-in as another account than the one that joined: its computers aren't this account's. The
 * list can't drop them, as not being listed proves nothing (PLX-1351).
 */
function forgetOtherAccount(): void {
  // Production's account is the same user's while the development one moves (PLX-1465).
  if (account?.move.pending()) return;
  const token = account?.currentToken();
  const user = token && tokenSubject(token);
  const joined = settings.joinedRelay?.user;
  if (!user || !joined || joined === user || !savedAccounts().length) return;
  for (const saved of savedAccounts()) dropAccountConnection(accountId(saved.hostId));
  keepAccounts([]);
}

/** Remembers which key and account joined the relay, in memory even when it can't be written. */
function keepJoined(hostId: string, user: string): void {
  const joinedRelay = { hostId, user };
  if (saveSettings({ ...settings, joinedRelay })) settings = { ...settings, joinedRelay };
}

/** The hosts the last `discoverLan` found, by the id the renderer picks one with. */
let found = new Map<string, { name: string; routes: string[] }>();

/**
 * `window.parallax.discoverLan`: runs `plxd dial --discover`, which listens a few seconds for
 * computers advertising a pairing code over mDNS. The renderer gets their names only.
 */
async function discoverLan(): Promise<{ id: string; name: string }[] | string> {
  const plxd = localPlxd();
  if (!plxd) return t("plxd wasn't found. Set PLXD_PATH to the plxd binary.");
  let stdout: string;
  try {
    ({ stdout } = await runPlxd(plxd, "dial", "--discover"));
  } catch (error) {
    return t("Parallax couldn't look for computers: {{why}}", {
      why: (error as { stderr?: string }).stderr?.trim() || t("plxd failed"),
    });
  }
  const hosts = JSON.parse(stdout) as { name?: unknown; routes?: unknown }[];
  found = new Map();
  for (const [index, host] of hosts.entries()) {
    const routes = Array.isArray(host.routes) ? host.routes.filter(isRoute) : [];
    if (typeof host.name === "string" && routes.length)
      found.set(String(index), { name: host.name, routes });
  }
  return [...found].map(([id, { name }]) => ({ id, name }));
}

/** A pairing code as typed: letters, digits, spaces, and dashes. */
const isCode = (value: unknown): value is string =>
  typeof value === "string" && /^[\w -]{1,20}$/.test(value);

/**
 * `window.parallax.pairLan`: runs `plxd dial --pair` to the computer `discoverLan` found as
 * `target.found`, or at `target.address`, with the code on its stdin, so no other user sees it in
 * the process list. It prints the computer's fingerprint, name, and routes; this keeps the
 * computer and connects. Resolves to an error for people.
 */
async function pairLan(target: unknown, code: unknown): Promise<string | undefined> {
  const { found: id, address }: Record<string, unknown> = isObject(target) ? target : {};
  const routes =
    typeof id === "string"
      ? found.get(id)?.routes
      : typeof address === "string" && isRoute(address.trim())
        ? [address.trim()]
        : undefined;
  if (!routes) return t("Pick a computer, or enter its address, such as 192.168.1.20.");
  if (!isCode(code)) return t("Enter the code the other computer shows.");
  const plxd = localPlxd();
  if (!plxd) return t("plxd wasn't found. Set PLXD_PATH to the plxd binary.");
  let stdout: string;
  try {
    const running = runPlxd(plxd, "dial", "--pair", `--name=${localName()}`, "--", ...routes);
    running.child.stdin?.end(`${code}\n`);
    ({ stdout } = await running);
  } catch (error) {
    const exit = (error as { code?: unknown }).code;
    if (exit === 5)
      return t(
        "That code is wrong, used, or expired. Check it, or make a new one on the other computer.",
      );
    if (exit === 4)
      return t(
        "Couldn't reach the other computer. Check that it's on this network and still showing its code.",
      );
    return t("Parallax couldn't pair: {{why}}", {
      why: (error as { stderr?: string }).stderr?.trim() || t("plxd failed"),
    });
  }
  const paired = JSON.parse(stdout) as { fingerprint?: unknown; name?: unknown; routes?: unknown };
  const { fingerprint, name } = paired;
  const kept = Array.isArray(paired.routes) ? paired.routes.filter(isRoute) : [];
  if (typeof fingerprint !== "string" || !/^[0-9a-f]{64}$/.test(fingerprint) || !kept.length)
    return t("plxd answered without the computer's fingerprint and routes.");
  const computer: SavedLan = {
    fingerprint,
    name: (typeof name === "string" && name) || routeHost(kept[0]!),
    routes: kept,
  };
  const lan = [...(settings.lan ?? []).filter((c) => c.fingerprint !== fingerprint), computer];
  const failed = saveSettings({ ...settings, lan });
  if (failed) return failed;
  addLanConnection(computer);
  return undefined;
}

// Parallax Connect (0056): while the local plxd's `connect` is on, this app keeps a connection to
// every device `connect/devices` finds answering on the tailnet, as host `tailnet:<node id>`.

/** The local plxd's `connect`, undefined while unknown. */
let connectOn: boolean | undefined;
/** This computer's icon, from its plxd, when the user picked one. */
let localIcon: DeviceIcon | undefined;
const DISCOVERY_MS = 15_000;

/** plx in this build: package-app's copy in the resources, or a dev build's repo's. */
const connectProgram = (): ConnectProgram => ({
  platform: process.platform,
  env: process.env,
  execPath: process.execPath,
  script: app.isPackaged
    ? path.join(process.resourcesPath, "plx", "bin", "plx.mjs")
    : path.join(app.getAppPath(), "..", "..", "packages", "plx", "bin", "plx.mjs"),
});

/** Where this computer's copy of plxd goes under the home folder (`refreshCopy`, 0103). */
const copyFolder = () => (isDev(app.getVersion()) ? ".parallax-dev-plxd" : ".parallax-plxd");

/**
 * The channel `plx add` installs: this app's own (0028). A development build follows
 * nightly, the channel with releases.
 */
const channel = () => (isNightly(app.getVersion()) || !app.isPackaged ? "nightly" : "stable");

function connectState(): ConnectState {
  return {
    ...(connectOn !== undefined && { on: connectOn }),
    icon: localIcon ?? iconFor(localName()),
    channel: channel(),
  };
}

const savedDevices = () => settings.devices ?? [];

/**
 * The devices as the renderer lists them, by name, less removed ones: the account's computers
 * (0091), then, while Connect is on, the tailnet's not yet reached through the account.
 */
function deviceHosts(): DeviceHost[] {
  const accounts = savedAccounts()
    .filter((a) => !a.removed)
    .map((a): DeviceHost => {
      const access = accountAccess.get(accountId(a.hostId));
      return {
        id: accountId(a.hostId),
        name: a.name,
        icon: a.icon ?? iconFor(a.name),
        detected: iconFor(a.name),
        hostName: a.name,
        enabled: !a.off,
        routes: routeList(a.hostId, a),
        addedRoutes: a.addedRoutes ?? [],
        ...((a.routeOrder?.length || a.hiddenRoutes?.length) && { routesChanged: true }),
        route: accountRoutes.get(accountId(a.hostId))?.route,
        carried: accountRoutes.get(accountId(a.hostId))?.carried,
        ...(unproven(a.hostId) && { addedWithAllow: true }),
        ...(access && { access }),
        ...(offlineAccounts.has(accountId(a.hostId)) && { offline: true }),
      };
    });
  const tailnet = connectOn
    ? savedDevices()
        .filter((d) => !d.removed && !d.migrated)
        .map((d) => ({
          id: deviceHostId(d.id),
          name: d.name || d.hostName,
          icon: d.icon ?? iconFor(d.hostName),
          detected: iconFor(d.hostName),
          hostName: d.hostName,
          ip: d.ip,
          os: d.os,
          enabled: !d.off,
        }))
    : [];
  return [...accounts, ...tailnet].sort((a, b) => a.name.localeCompare(b.name));
}

/** Keeps `devices`, in memory even when settings.json can't be written. */
function keepDevices(devices: SavedDevice[]): void {
  if (saveSettings({ ...settings, devices })) settings = { ...settings, devices };
}

/**
 * Reads the local plxd's `connect` and this computer's icon, then follows them, at each local
 * connect and every 15 s. Only an answer counts: an error or a timeout keeps the devices.
 */
async function refreshConnect(): Promise<void> {
  const answer = await connections.get("local")?.request("host/settings/get", {});
  if (answer && "result" in answer) followConnect(answer.result.connect, answer.result.deviceIcon);
}

/** Connects to the devices and looks for more while `on`; drops their connections otherwise. */
function followConnect(on: boolean | undefined, icon?: string): void {
  const look = isDeviceIcon(icon) ? icon : undefined;
  const changed = on !== connectOn || look !== localIcon;
  connectOn = on;
  localIcon = look;
  if (on) {
    for (const device of savedDevices()) addDeviceConnection(device);
    void discover();
  } else {
    for (const [id, each] of connections) {
      if (!id.startsWith("tailnet:")) continue;
      each.dispose();
      connections.delete(id);
    }
  }
  if (!changed) return;
  // Connect decides whether `keepServing` installs a service, so it checks again now.
  if (serviceState === "done") serviceState = "check";
  void keepServing();
  broadcast("parallax:connect", connectState());
  broadcast("parallax:devices", deviceHosts());
}

/**
 * Where `keepServing` is: `check` until the service runs the copy; `busy` while a step runs;
 * `installed` after an `install --replace`, until a check confirms it; `done` until the local plxd
 * connects again.
 */
type ServiceState = "check" | "busy" | "installed" | "done";
let serviceState: ServiceState = "check";
/** `keepServing`'s failures in a row, and when it may try again. */
let serviceFailures = 0;
let serviceRetryAt = 0;

/** Whether plxd runs under its login service, as `keepServing` last found. Undefined until it has. */
let underService: boolean | undefined;

/**
 * `window.parallax.startServiceNow` (PLX-1974): moves plxd to its login service without waiting
 * for agents to finish, which ends their runs, and installs that service where there was none.
 * The user chose that, with a warning. It's one run of `keepServing`, after any that's under way,
 * and nothing is left set for a later one: a check that runs by itself never ends agents.
 */
async function startServiceNow(): Promise<string | undefined> {
  const started = await serviceNow({
    busy: () => serviceState === "busy",
    keep: () => {
      // A check just installed it, and plxd isn't back yet: another run now would read that as a
      // failure.
      if (serviceState === "installed") return Promise.resolve();
      serviceRetryAt = 0;
      if (serviceState === "done") serviceState = "check";
      return keepServing(true);
    },
    serving: () => serviceState === "installed" || underService === true,
  });
  return started ? undefined : t("Parallax couldn't start its service.");
}

/** Whether macOS lets plxd use the local network, as the last probe found (`noteLocalNetwork`). */
let localNetwork: LocalNetwork = "unknown";
/** The last `local_network` line's fields, so the log gets one line per change. */
let localNetworkLogged = "";
/** The OS error number a failed probe ended with, such as 65 for "No route to host". */
const osError = (probe: Probe) =>
  probe.ok ? undefined : /\(os error (\d+)\)/.exec(probe.stderr)?.[1];

/**
 * Reads what a probe of `routes` says about macOS's Local Network permission (PLX-1974), and tells
 * the windows when that changes. A probe that failed over a same-network route is checked against
 * this network's router, through the same plxd, before anything is called a block
 * (`localNetworkOf`).
 */
async function noteLocalNetwork(
  plxd: string,
  relayId: string,
  routes: string[],
  lan: Probe,
  answered?: string,
): Promise<void> {
  if (process.platform !== "darwin") return;
  if (lan.ok ? !isLocalRoute(answered ?? "") : !routes.some(isLocalRoute)) return;
  let router: Probe | undefined;
  if (!lan.ok) {
    try {
      const { stdout } = await promisify(execFile)("route", ["-n", "get", "default"]);
      const gateway = gatewayIn(stdout);
      if (gateway) router = await timedProbe(plxd, relayId, [`${gateway}:443`]);
    } catch {
      // No default route: nothing to compare with.
    }
  }
  const next = localNetworkOf({
    platform: process.platform,
    lan,
    ...(router && { router }),
    ...(underService !== undefined && { underService }),
  });
  if (!lan.ok) {
    // What the two probes said, once per change, so a wrong reading can be found in the log.
    const said = {
      state: next,
      lan_os_error: osError(lan),
      router_os_error: router && osError(router),
    };
    const key = JSON.stringify(said);
    if (key !== localNetworkLogged) {
      localNetworkLogged = key;
      const ms = (probe?: Probe) => (probe && !probe.ok ? probe.ms : undefined);
      writeConnectionLine(
        logLine(Date.now(), "local_network", { ...said, lan_ms: lan.ms, router_ms: ms(router) }),
      );
    }
  }
  if (next === localNetwork) return;
  localNetwork = next;
  broadcast("parallax:localNetwork", next);
}

/** One `plxd dial --probe` of `routes`, as a `Probe`. Its answer is the running plxd's. */
async function timedProbe(plxd: string, relayId: string, routes: string[]): Promise<Probe> {
  const started = Date.now();
  try {
    await dialPlxd(plxd, ["--probe", `--account=${relayId}`, "--", ...routes]);
    return { ok: true };
  } catch (error) {
    const stderr = stderrOf(error);
    return { ok: false, stderr, ms: Date.now() - started };
  }
}

/** Runs the local plxd with `args`, for its `service` commands. */
const runPlxd = (plxd: string, ...args: string[]) =>
  promisify(execFile)(plxd, args, { timeout: 60_000 });

/**
 * Runs `plxd dial` with `args`, and the relay's sign-in for a `relay:` route (PLX-652). A relay id
 * can start with `-`, so it always goes as `--account=<id>`, which clap can't read as a flag.
 */
const dialPlxd = (plxd: string, args: string[], token?: string) =>
  promisify(execFile)(plxd, ["dial", ...args], {
    timeout: 60_000,
    windowsHide: true,
    env: { ...process.env, ...(token && { PLXD_RELAY_TOKEN: token }) },
  });

/**
 * The packaged app's own plxd, which its copy comes from. Undefined in a dev build, under
 * `PLXD_PATH`, and for a plxd from PATH, which is externally managed even in a packaged app.
 */
function bundledPlxd(): string | undefined {
  if (!app.isPackaged || process.env["PLXD_PATH"]) return undefined;
  const plxd = localPlxd();
  const name = process.platform === "win32" ? "plxd.exe" : "plxd";
  return plxd === path.join(process.resourcesPath, name) ? plxd : undefined;
}

/** `plxd service status`'s output, or undefined where plxd has none (Windows before PLX-576). */
async function serviceStatus(plxd: string): Promise<string | undefined> {
  try {
    return (await runPlxd(plxd, "service", "status")).stdout;
  } catch (error) {
    if (/unrecognized subcommand/.test(String((error as { stderr?: unknown }).stderr)))
      return undefined;
    throw error;
  }
}

/**
 * While Connect is on, keeps this computer's plxd under its login service (0072), so other
 * computers reach it after the app quits and after a restart. With Connect off, only a service
 * that's already installed is kept: on the current copy, and repaired when it runs anything else,
 * such as a plxd that's gone. `now` is the user's Fix now (`startServiceNow`): it installs the
 * service whatever Connect says, and doesn't wait for agents. Runs at each local connect and
 * every 15 s: refreshes the copy
 * (`refreshCopy`), then `serviceStep` decides, running the copy's `install --replace` only when
 * `host/health` just said no agents were running (one could start in the moment before `serve`
 * stops). The next check confirms the service runs the copy; the connection reconnects through it
 * by itself. A failed step is tried again later, backing off to once every 5 minutes.
 */
async function keepServing(now = false): Promise<void> {
  const plxd = bundledPlxd();
  if (!plxd || serviceState === "busy" || serviceState === "done") return;
  if (Date.now() < serviceRetryAt) return;
  const installed = serviceState === "installed";
  serviceState = "busy";
  let next: ServiceState = "check";
  try {
    const status = await serviceStatus(plxd);
    // No service here (Windows before PLX-576), or none to keep while Connect is off.
    if (!keepsService(status, !!connectOn, now)) {
      // plxd is then the app's child, which is what a Local Network block is read against.
      if (status !== undefined) underService = false;
      next = "done";
      return;
    }
    const copy = await refreshCopy(plxd, homedir(), undefined, undefined, copyFolder());
    const local = connections.get("local")?.state;
    const runsCopy =
      local?.status === "connected" &&
      local.plxd === copy.version &&
      (await serviceRuns(status, copy.plxd, (file) => readFile(file, "utf8")));
    const health = await connections.get("local")?.request("host/health", {});
    const agents = health && "result" in health ? health.result.runningAgents : undefined;
    const step = serviceStep(status, runsCopy, agents, installed, now);
    underService = step === "done";
    if (step === "failed")
      throw new Error(`it still isn't running ${copy.plxd} ${copy.version}:\n${status}`);
    if (step === "install") {
      await runPlxd(copy.plxd, "service", "install", "--replace");
      next = "installed";
    } else if (step === "done") {
      serviceFailures = 0;
      next = "done";
    }
  } catch (error) {
    const wait = backoffMs(serviceFailures++, 5 * 60_000);
    serviceRetryAt = Date.now() + wait;
    console.warn(
      `parallax: couldn't keep plxd under its login service, trying again in ${wait / 1000} s at the earliest:`,
      error,
    );
  } finally {
    serviceState = next;
  }
}

/**
 * A device's connection, `plxd dial` to its current address, unless it's off. One that stopped
 * retrying, such as one refused as `incompatibleProtocol` before its plxd was updated, tries again.
 */
function addDeviceConnection(device: SavedDevice): void {
  const id = deviceHostId(device.id);
  if (device.off || device.removed || device.migrated) return;
  const existing = connections.get(id);
  if (existing) {
    if (existing.state.status === "failed" && !existing.state.retrying) existing.retry();
    return;
  }
  addConnection(
    id,
    () => {
      const plxd = localPlxd();
      const ip = savedDevices().find((d) => d.id === device.id)?.ip;
      return plxd === undefined || !ip ? undefined : [plxd, "dial", ip];
    },
    { device: device.name || device.hostName },
  );
}

/** Asks the local plxd for the tailnet's devices, and connects to any new one. */
async function discover(): Promise<void> {
  const answer = await connections.get("local")?.request("connect/devices", {});
  if (!connectOn || !answer || "error" in answer) return;
  const { devices, changed } = mergeFound(savedDevices(), answer.result.devices);
  if (changed) keepDevices(devices);
  for (const device of devices) addDeviceConnection(device);
  // Names and icons given on other computers.
  await Promise.all(devices.map((d) => readLook(deviceHostId(d.id), false)));
  broadcast("parallax:devices", deviceHosts());
}

/** Reads a connected device's name and icon from its plxd, and keeps them. */
async function readLook(hostId: string, announce = true): Promise<void> {
  const host = connections.get(hostId);
  if (host?.state.status !== "connected") return;
  const answer = await host.request("host/settings/get", {});
  if ("error" in answer) return;
  const name = answer.result.deviceName || undefined;
  const icon = isDeviceIcon(answer.result.deviceIcon) ? answer.result.deviceIcon : undefined;
  const relayId = relayIdOf(hostId);
  if (relayId) {
    // An account computer keeps the name it registered with until its plxd has one.
    const saved = savedAccounts().find((a) => a.hostId === relayId);
    if (!saved || ((!name || saved.name === name) && saved.icon === icon)) return;
    const { icon: _icon, ...rest } = saved;
    updateAccount(relayId, () => ({ ...rest, ...(name && { name }), ...(icon && { icon }) }));
    if (announce) broadcast("parallax:devices", deviceHosts());
    return;
  }
  const old = deviceOf(hostId);
  if (!old || (old.name === name && old.icon === icon)) return;
  const { name: _name, icon: _icon, ...rest } = old;
  const next = { ...rest, ...(name && { name }), ...(icon && { icon }) };
  keepDevices(savedDevices().map((d) => (d === old ? next : d)));
  if (announce) broadcast("parallax:devices", deviceHosts());
}

/** `window.parallax.setConnect`. Resolves to an error for people. */
async function setConnect(on: boolean): Promise<string | undefined> {
  const answer = await connections.get("local")?.request("host/settings/set", { connect: on });
  if (!answer || "error" in answer) {
    const why = answer && "error" in answer ? answer.error.message : t("plxd isn't connected");
    return on
      ? t("Parallax couldn't turn Connect on: {{why}}", { why })
      : t("Parallax couldn't turn Connect off: {{why}}", { why });
  }
  if (answer.result.connect === undefined)
    return t("This computer's plxd doesn't have Parallax Connect yet. Update Parallax.");
  followConnect(answer.result.connect, answer.result.deviceIcon);
  return undefined;
}

/** `window.parallax.saveDevice`: a name or icon, saved on the device's own plxd. */
async function saveDevice(hostId: unknown, look: unknown): Promise<string | undefined> {
  if (typeof hostId !== "string" || !isObject(look)) return "invalid device";
  const { name, icon } = look;
  if (name !== undefined && typeof name !== "string") return "invalid device";
  if (icon !== undefined && !isDeviceIcon(icon)) return "invalid device";
  const host = connections.get(hostId);
  if (
    !host ||
    (hostId !== "local" && !hostId.startsWith("tailnet:") && !hostId.startsWith("account:"))
  )
    return t("That device isn't in Parallax anymore.");
  const answer = await host.request("host/settings/set", {
    ...(name !== undefined && { deviceName: name }),
    ...(icon !== undefined && { deviceIcon: icon }),
  });
  if ("error" in answer)
    return t("Parallax couldn't save it on that device: {{why}}", { why: answer.error.message });
  if (hostId !== "local") {
    await readLook(hostId);
    return undefined;
  }
  localIcon = isDeviceIcon(answer.result.deviceIcon) ? answer.result.deviceIcon : undefined;
  broadcast("parallax:connect", connectState());
  return undefined;
}

/** Drops a device's connection, if it has one. */
function dropDeviceConnection(hostId: string): void {
  connections.get(hostId)?.dispose();
  connections.delete(hostId);
}

/** A saved device by host id. */
const deviceOf = (hostId: unknown) =>
  typeof hostId === "string"
    ? savedDevices().find((d) => deviceHostId(d.id) === hostId)
    : undefined;

/**
 * `window.parallax.setDeviceEnabled`. On also clears `removed`; for a device not found yet, it
 * looks now, and `discover` adds it.
 */
async function setDeviceEnabled(hostId: unknown, enabled: boolean): Promise<void> {
  const saved = accountOf(hostId);
  if (saved) {
    const { off: _off, removed: _removed, ...rest } = saved;
    const next = updateAccount(saved.hostId, () => (enabled ? rest : { ...rest, off: true }));
    if (next && enabled) addAccountConnection(next);
    else dropAccountConnection(accountId(saved.hostId));
    broadcast("parallax:devices", deviceHosts());
    return;
  }
  const device = deviceOf(hostId);
  if (!device) {
    if (enabled && connectOn) await discover();
    return;
  }
  const { off: _off, removed: _removed, ...rest } = device;
  const next: SavedDevice = enabled ? rest : { ...rest, off: true };
  keepDevices(savedDevices().map((d) => (d === device ? next : d)));
  if (enabled) addDeviceConnection(next);
  else dropDeviceConnection(deviceHostId(device.id));
  broadcast("parallax:devices", deviceHosts());
}

/**
 * `window.parallax.removeDevice`. An account computer leaves the account for good
 * (`removeFromAccount`). A Tailscale device stays saved as removed, so discovery skips it. Resolves
 * to an error for people.
 */
async function removeDevice(hostId: unknown): Promise<string | undefined> {
  const saved = accountOf(hostId);
  if (saved) return removeFromAccount(saved.hostId);
  const device = deviceOf(hostId);
  if (!device) return undefined;
  const { off: _off, ...rest } = device;
  keepDevices(savedDevices().map((d) => (d === device ? { ...rest, removed: true as const } : d)));
  dropDeviceConnection(deviceHostId(device.id));
  broadcast("parallax:devices", deviceHosts());
  return undefined;
}

/**
 * Ends account computer `relayId`'s association with the account (PLX-1312): removes it from the
 * relay, turns its `relay` off when it answers, so it stops reconnecting, then forgets it here and
 * on every computer this app reaches. The relay marks it `removed` (PLX-1351): other apps drop it
 * the next time they read the list, and its own app turns its `relay` off at its next start
 * (`joinRelay`). Setting it up again takes its code, as a new computer does. If the relay refuses,
 * nothing changes. This computer can't remove itself. Resolves to why not, for people.
 */
async function removeFromAccount(relayId: string): Promise<string | undefined> {
  const failed = await leaveRelay(relayId);
  if (!failed) await forgetComputer(relayId);
  return failed;
}

/** Whether `relayId` is this computer's own plxd, `local`. */
async function isThisComputer(local: Connection, relayId: string): Promise<boolean> {
  const own = await local.request("relay/id", {});
  return "result" in own && own.result.hostId === relayId;
}

/** Takes account computer `relayId` off the relay, for `removeFromAccount`. Resolves to why not. */
async function leaveRelay(relayId: string): Promise<string | undefined> {
  const token = await account?.accessToken(relayId);
  if (!token) return noToken();
  const local = connections.get("local");
  if (local?.state.status !== "connected")
    return t("Parallax isn't connected to this computer's plxd.");
  if (await isThisComputer(local, relayId))
    return t(
      "This is the computer you're on. Remove it from another one, or turn off Parallax Connect.",
    );
  const answer = await local.request("relay/remove", { token, hostId: relayId });
  if ("error" in answer) return answer.error.message;
  // After the removal, so a refused one changes nothing there. Over a relay route this can fail, as
  // the connection goes with it, and that computer keeps retrying a relay that refuses it.
  const computer = connections.get(accountId(relayId));
  if (computer?.state.status === "connected")
    await computer.request("host/settings/set", { relay: false });
  return undefined;
}

/**
 * Forgets account computer `relayId` here and on every computer this app reaches, each of which
 * ends its agents' sessions and keeps it out until the user sets it up again (0115). One that's
 * offline hears of it from the relay or at the next `syncAccess`.
 */
async function forgetComputer(relayId: string): Promise<void> {
  dropComputer(relayId);
  await cutOff(relayId);
}

/** Drops account computer `relayId` from this app. */
function dropComputer(relayId: string): void {
  dropAccountConnection(accountId(relayId));
  keepAccounts(savedAccounts().filter((a) => a.hostId !== relayId));
  dropToldBy(relayId);
  broadcast("parallax:devices", deviceHosts());
}

/**
 * Removes computer `relayId` from the lists of every computer this app reaches. Resolves to why
 * this computer's couldn't be changed, for people.
 */
async function cutOff(relayId: string): Promise<string | undefined> {
  const forget = (host: Connection) => host.request("access/forgetHost", { hostId: relayId });
  const local = connections.get("local");
  const here = local && (await forget(local));
  const removals = here && "result" in here ? here.result.hostRemovals : undefined;
  await Promise.all(
    accessHosts()
      .filter(([id]) => id !== "local" && id !== accountId(relayId))
      .map(async ([, host]) => {
        // This computer's count goes to the rest, so they all end up with the same one. One that
        // counts further, or an older plxd, which counts nothing, removes it itself.
        if (keepsRemovals(host) && isRemoved(removals, relayId)) {
          const answer = await host.request("access/merge", {
            approvedClients: [],
            removedClients: [],
            approvedHosts: [],
            hostRemovals: { [relayId]: removalsOf(removals, relayId) },
          });
          if ("result" in answer && isRemoved(answer.result.hostRemovals, relayId)) return;
        }
        await forget(host);
      }),
  );
  return here && "error" in here ? here.error.message : undefined;
}

// Parallax Connect over the relay (0091): while signed in, this app keeps a connection to every
// other computer on the account, as host `account:<relay id>`, with `plxd dial --account`, which
// pins the computer's key to its id over every route. One it has no session with signs in with a
// fresh Clerk token, or, if none of the user's computers vouches for it yet, takes the code its
// `plx connect` shows. The app also shows the user's other devices asking to sign in, and copies
// who's approved between the computers it reaches.

const savedAccounts = () => settings.accounts ?? [];

/** A saved account computer by its host id in the app, `account:<relay id>`. */
const accountOf = (hostId: unknown) =>
  typeof hostId === "string"
    ? savedAccounts().find((a) => accountId(a.hostId) === hostId)
    : undefined;

/** Keeps `accounts`, in memory even when settings.json can't be written. */
function keepAccounts(accounts: SavedAccount[]): void {
  if (saveSettings({ ...settings, accounts })) settings = { ...settings, accounts };
}

/** Replaces the saved account computer `relayId` with `change` of it, and answers the new one. */
function updateAccount(
  relayId: string,
  change: (saved: SavedAccount) => SavedAccount,
): SavedAccount | undefined {
  const old = savedAccounts().find((a) => a.hostId === relayId);
  if (!old) return undefined;
  const next = change(old);
  keepAccounts(savedAccounts().map((a) => (a === old ? next : a)));
  return next;
}

/** Each account computer's routes (accountHosts.ts), by host id. */
const accountRoutes = new Map<string, Routes>();
/** Each account computer's sign-in, by host id, while it needs the user or runs. */
const accountAccess = new Map<string, AccountAccess>();
/** Account computers this app signed in to since they last answered, so a refusal asks once. */
const signedIn = new Set<string>();
/** The requests this app's own sign-ins are waiting on, which it never prompts itself about. */
const ownRequests = new Set<string>();
/** Each connected `tailnet:` device's relay id, from `relay/id`, which migration matches by. */
const tailnetRelayIds = new Map<string, string>();

function setAccess(id: string, access: AccountAccess | undefined): void {
  if (access) accountAccess.set(id, access);
  else if (!accountAccess.delete(id)) return;
  broadcast("parallax:devices", deviceHosts());
}

/**
 * An account computer's connection, unless it's off or removed. One that stopped retrying, such
 * as one refused as `incompatibleProtocol` before its plxd was updated, tries again; one refused
 * for want of a session picks up its sign-in.
 */
function addAccountConnection(saved: SavedAccount): void {
  const id = accountId(saved.hostId);
  if (saved.off || saved.removed) return;
  const existing = connections.get(id);
  if (existing) {
    if (existing.state.status !== "failed" || existing.state.retrying) return;
    if (existing.state.error.reason === "refused") void beginAccess(id);
    else existing.retry();
    return;
  }
  const routes = new Routes({
    hostId: saved.hostId,
    choices: () => accountOf(id) ?? { routes: [] },
    read: (later) => {
      // First, since a read after a sleep would hide the silence this reconnects for (PLX-1893).
      if (later) connections.get(id)?.heartbeat();
      return readRoutes(id);
    },
    probe: (each, inOrder) => probeRoutes(saved.hostId, each, inOrder),
    move: () => connections.get(id)?.reconnect(),
  });
  accountRoutes.set(id, routes);
  // Here rather than in `Routes.dial`, which sign-ins share.
  const rest = new RelayRest(() => routes.dial(), pause);
  addConnection(
    id,
    () => {
      const plxd = localPlxd();
      if (plxd === undefined) return undefined;
      const order = routes.inOrder ? ["--in-order"] : [];
      return [plxd, "dial", `--account=${saved.hostId}`, ...order, "--", ...rest.dial()];
    },
    {
      account: saved.name,
      rest,
      env: () => {
        const env = relayEnv(saved.hostId);
        if (!env) void redialWithToken(saved.hostId);
        return env;
      },
      signedOut: () => account?.signedOut() ?? false,
      onRoute: (route) => {
        if (route !== routes.route) localhostMoved(id);
        routes.route = route;
        broadcast("parallax:devices", deviceHosts());
        endNotice(route);
      },
      onCarried: (carried) => {
        routes.carried = carried;
        broadcast("parallax:devices", deviceHosts());
      },
    },
  );
}

/** Account computers waiting for the token their dial went out without, by host id. */
const awaitingToken = new Set<string>();

/**
 * Dials account computer `relayId` again as soon as the token its dial went out without arrives
 * (PLX-1849), as at launch. `plxd dial` takes a token only as it starts, so its relay route failed
 * at once, and away from home no other route may answer.
 */
async function redialWithToken(relayId: string): Promise<void> {
  const id = accountId(relayId);
  // A development session's refreshes aren't shared, so asking here would start another (PLX-1465).
  if (awaitingToken.has(id) || account?.move.pending()) return;
  awaitingToken.add(id);
  const token = await account?.accessToken(relayId);
  awaitingToken.delete(id);
  // `relayEnv` too, so the new dial carries a token and never waits for another.
  if (!token || !relayEnv(relayId)) return;
  redial(id);
}

/**
 * Dials account computer `id` again now, over every route. Leaves alone one that's connected, whose
 * dial named its route, that refused this app, that's being signed in to, or that was removed.
 */
function redial(id: string): void {
  const host = connections.get(id);
  if (!host || accountRoutes.get(id)?.route || accountAccess.has(id)) return;
  const { state } = host;
  if (state.status === "connecting" || (state.status === "failed" && state.retrying))
    host.reconnect();
}

/**
 * `window.parallax.editRoutes`: changes account computer `hostId`'s routes, in this app only
 * (0091). Resolves to why it can't, for people. A computer waiting on its code is checked again,
 * since a new route may be what reaches it, and one signing in dials with the new routes after.
 */
function editAccountRoutes(hostId: unknown, edit: unknown): string | undefined {
  const saved = accountOf(hostId);
  if (!saved) return t("That computer isn't on your account anymore.");
  if (!isRouteEdit(edit)) return t("That isn't a change to a route.");
  const next = editRoutes(saved.hostId, saved, edit);
  if ("error" in next) return next.error;
  updateAccount(saved.hostId, (each) => ({ ...each, ...next }));
  broadcast("parallax:devices", deviceHosts());
  const id = accountId(saved.hostId);
  const access = accountAccess.get(id);
  if (access?.step === "needsCode") void askForCode(id);
  else if (!access) accountRoutes.get(id)?.edited();
  return undefined;
}

/** Whether what a window sent is a `RouteEdit`. */
function isRouteEdit(edit: unknown): edit is RouteEdit {
  const { add, remove, move, by, reset } = (edit ?? {}) as Record<string, unknown>;
  return (
    reset === true ||
    typeof add === "string" ||
    typeof remove === "string" ||
    (typeof move === "string" && (by === -1 || by === 1))
  );
}

function dropAccountConnection(id: string): void {
  connections.get(id)?.dispose();
  connections.delete(id);
  accountRoutes.get(id)?.dispose();
  accountRoutes.delete(id);
  signedIn.delete(id);
  silent.delete(id);
  endCompare(id);
  compared.delete(id);
  allowing.delete(id);
  setAccess(id, undefined);
}

/** How often the account's computers are asked for while a window shows and someone is here, unless
 *  plxd says when that changes (`listRests`). */
const LOOK_MS = 15_000;
/** The longest a list stands with no word of a change, which may have been lost (PLX-2016). */
const LIST_REST_MS = 5 * 60_000;

/**
 * Whether someone is at this computer: its screen isn't locked, and it was used in the last 15
 * minutes. A window behind a locked screen still counts as visible, so an app left open would ask
 * the relay all night (PLX-1839). `unknown` counts as someone being here.
 */
function someoneHere(): boolean {
  const state = powerMonitor.getSystemIdleState(15 * 60);
  return state !== "idle" && state !== "locked";
}

/** What the app says about Parallax Connect (PLX-1351): an outage first, as it hides the rest. */
const connectNotice = (): ConnectNotice | null =>
  outageWatch.current ?? notListedWatch.current ?? null;
const showNotice = () => broadcast("parallax:connectNotice", connectNotice());
/** Reads of the account's list that failed. */
const outageWatch = new NoticeWatch<Outage>(showNotice);
/** Parallax Connect's pause, as the last answer to a read of that list or to a dial had it. */
const pause = new ConnectPause(() => outageWatch.read("paused", true, true));
/** A connection opened over `route`. Through Parallax Connect, it isn't paused anymore. */
function endNotice(route: string): void {
  if (!isRelay(route) || outageWatch.current !== "paused") return;
  pause.end();
  outageWatch.read(undefined);
  for (const id of accountRoutes.keys()) redial(id);
}
/** Reads of the account's list that lack this computer's key, with no mark that it was removed. */
const notListedWatch = new NoticeWatch<"notListed">(showNotice);

/** The account's computers whose last read said what they've used of the relay's daily cap. */
let relayUsage: RelayHost[] = [];
/** Reads of the account's list started, and the newest whose answer was shown. */
let listReads = 0;
let shownRead = 0;
/** The account's list as the last read answered, and when, while the last read did. */
let lastRead: { list: RelayHostsResult; at: number } | undefined;
/** The `relay/hostsChanged` that waits: on which plxd, for a change of which version of the list. */
let listWait: { local: Connection; version: number } | undefined;
/** Each look a list at rest saves can be spent on looking at once when it changes. With none left, the
 *  next look sees the change, so computers that come and go cost no more than the timer alone. */
const MAX_SAVED_LOOKS = 3;
let savedLooks = MAX_SAVED_LOOKS;
/** Whether the next read is one of those. An outage it finds doesn't count toward the notice, or a blip
 *  would show it: losing the relay brings this read at once, and the timer's can follow a second later. */
let earlyLook = false;

/**
 * Whether the account's list still stands, so a look needn't ask the relay for it (PLX-2016). plxd
 * must be waiting for word of a change. The relay only knows of a computer that left, not of one
 * that fell asleep, so each computer it lists as online must be connected here too, or turned off.
 * One near its daily limit shows how much it used, which changes with no word.
 */
function listRests(): boolean {
  if (!lastRead || !listWait || lastRead.list.version !== listWait.version) return false;
  return (
    Date.now() - lastRead.at < LIST_REST_MS &&
    lastRead.list.hosts.every(({ hostId, online, thisComputer, usage }) => {
      const id = accountId(hostId);
      const connected = connections.get(id)?.state.status === "connected";
      const near = !!usage && usage.bytes >= usage.limit * NEAR_CAP;
      return !near && (!online || thisComputer || connected || !!accountOf(id)?.off);
    })
  );
}

/**
 * Looks at the account's computers once `local` says that its list changed since `version`. Until
 * then the timer's looks rest. An older plxd, or one the relay tells nothing, sends no version.
 */
async function waitForChange(local: Connection, version: number): Promise<void> {
  if (listWait?.local === local && listWait.version === version) return;
  const wait = (listWait = { local, version });
  const ask = () => local.request("relay/hostsChanged", { after: version }, ACCESS_WAIT_MS);
  let answer = await ask();
  // Only a wait that ran out is asked again, as in `watchAccess`.
  while (
    listWait === wait &&
    "error" in answer &&
    answer.error.code === ErrorCodes.RequestCancelled &&
    local.state.status === "connected"
  )
    answer = await ask();
  if (listWait !== wait) return;
  listWait = undefined;
  if ("error" in answer || !savedLooks || !anyWindowVisible() || !someoneHere()) return;
  savedLooks--;
  earlyLook = true;
  void discoverAccounts();
}

/**
 * Tells the windows what read `read` of the account's list says of each computer's cap, when that
 * changed. Discovery and the timer can read at once, and an older answer that lands last would
 * lower a warning and bring back one the user closed, so it's dropped.
 */
function showRelayUsage(read: number, hosts: RelayHost[]) {
  if (read < shownRead) return;
  shownRead = read;
  const next = hosts.filter((host) => host.usage);
  if (JSON.stringify(next) === JSON.stringify(relayUsage)) return;
  relayUsage = next;
  broadcast("parallax:relayUsage", relayUsage);
}

/**
 * The account's list from the local plxd, or undefined when it can't be read. A failure here never
 * changes anything saved, and direct routes keep being dialed. It only says what's down. With no
 * network at all, nothing is. Only reads with a plxd to ask count as reads. With `rests`, the last
 * answer stands, and only the sign-in is checked.
 */
async function readAccountList(rests = false): Promise<RelayHostsResult | undefined> {
  const read = ++listReads;
  const token = await account?.accessToken();
  if (token && rests) return undefined;
  lastRead = undefined;
  const counts = !earlyLook;
  earlyLook = false;
  if (!token) {
    const unreachable = account?.clerkUnreachable();
    outageWatch.read(net.isOnline() && unreachable ? "clerk" : undefined, counts);
    // Signed out, so no account to be on. With Clerk down, it's unknown, so it stays as it was.
    if (!unreachable) {
      notListedWatch.read(undefined);
      showRelayUsage(read, []);
    }
    return undefined;
  }
  const local = connections.get("local");
  if (local?.state.status !== "connected") return undefined;
  const answer = await listHosts(local, token);
  if ("error" in answer) {
    const outage = net.isOnline() ? outageOf(answer.error) : undefined;
    if (outage === "paused") pause.heard();
    else outageWatch.read(outage, counts);
    return undefined;
  }
  const outage = outageWatch.current;
  outageWatch.read(undefined);
  pause.end();
  if (outage) for (const id of accountRoutes.keys()) redial(id);
  showRelayUsage(read, answer.result.hosts);
  // A newer read knows better, and an older version would only leave a wait behind.
  if (read === listReads) {
    lastRead = { list: answer.result, at: Date.now() };
    const { version } = answer.result;
    if (version !== undefined) void waitForChange(local, version);
  }
  notListedWatch.read(
    joinedNotListed(answer.result, settings.joinedRelay, tokenSubject(token))
      ? "notListed"
      : undefined,
  );
  return answer.result;
}

/**
 * Asks the local plxd for the account's computers (`relay/hosts`), keeps them, and connects to
 * each, reviving any that stopped. Runs on a sign-in, the network coming back or changing, focus,
 * Settings > Connections opening, and `lookForNewComputers` noticing a change, so a new computer's
 * code prompt appears on its own (PLX-1306). Add computer also runs it on a faster timer while it's
 * open, since the user is waiting on that computer. None of them asks while Parallax Connect is
 * paused, until the next try is due or the user tries again.
 */
const discoverAccounts = coalesced(async () => {
  const list = await readAccountList(pause.on);
  if (!list) return;
  // Remove used to only hide a computer here (PLX-1312), so one saved that way finishes leaving.
  for (const saved of savedAccounts().filter((a) => a.removed))
    if (!list.hosts.some((h) => h.hostId === saved.hostId)) await forgetComputer(saved.hostId);
    else if (!(await removeFromAccount(saved.hostId)))
      list.hosts = list.hosts.filter((h) => h.hostId !== saved.hostId);
  lastListed = listedKey(list);
  const { accounts, changed } = mergeListed(savedAccounts(), list.hosts, list.removed);
  if (changed) {
    for (const old of savedAccounts())
      if (!accounts.some((a) => a.hostId === old.hostId))
        dropAccountConnection(accountId(old.hostId));
    keepAccounts(accounts);
  }
  const back = list.hosts.filter((h) => h.online && offlineAccounts.has(accountId(h.hostId)));
  offlineAccounts.clear();
  for (const each of list.hosts) if (!each.online) offlineAccounts.add(accountId(each.hostId));
  for (const id of offlineAccounts) silent.delete(id);
  for (const each of back) redial(accountId(each.hostId));
  for (const each of accounts) addAccountConnection(each);
  void matchSsh();
  // A new computer that was offline may answer now.
  for (const [id, access] of accountAccess)
    if (access.step === "needsCode" && access.offline && !offlineAccounts.has(id))
      void askForCode(id);
  broadcast("parallax:devices", deviceHosts());
  moveSoon();
});

// The move from the development account to production (PLX-1465). Until the user signs in to
// production, the development session is the account and nothing moves. Then each computer the
// development account lists moves when this app reaches it, and the rest wait for a later look.

/** The computers this app moved, by name, and where the move stands, for the windows. */
let movedNames: string[] = [];
let accountMove: AccountMove | null = null;
/** When the move last ran, so a look runs it at most once a minute. */
let moveRanAt = 0;

/** Where the move stands: a sign-in to production asked for first. */
function moveState(): AccountMove | null {
  const pending = account?.move.pending();
  if (pending && !pending.signedIn)
    return { signedIn: false, moved: [], moving: [], waiting: [], done: false };
  return pending || accountMove?.done ? accountMove : null;
}

function showMove(next: AccountMove | null): void {
  accountMove = next;
  broadcast("parallax:accountMove", moveState());
}

/** Runs the move unless it ran in the last minute, or Parallax Connect is paused. */
function moveSoon(): void {
  if (!account?.move.pending() || Date.now() - moveRanAt < 60_000 || pause.on) return;
  void moveAccount();
}

/** The connection that reaches computer `relayId`'s plxd, if one is connected. */
function connectionTo(relayId: string, own: boolean): Connection | undefined {
  const ids = own
    ? ["local"]
    : [
        accountId(relayId),
        ...[...tailnetRelayIds].filter(([, id]) => id === relayId).map(([id]) => id),
      ];
  return ids.map((id) => connections.get(id)).find((each) => each?.state.status === "connected");
}

/**
 * Moves the computers still on the development account to production (PLX-1465): reads which are
 * left, asks each one this app reaches to move (`relay/move`), and shows where the move stands. The
 * development session goes once none are left. A sign-in to production runs it at once.
 */
const moveAccount = coalesced(async () => {
  moveRanAt = Date.now();
  const pending = account?.move.pending();
  if (!pending?.signedIn) return showMove(null);
  const local = connections.get("local");
  const token = await account?.accessToken();
  const from = await account?.move.developmentToken();
  if (!token || !from || local?.state.status !== "connected") return;
  const listed = await local.request("relay/hosts", { token: from });
  if ("error" in listed) return;
  const left = listed.result.hosts;
  account?.move.listed(left.map((each) => each.hostId));
  if (left.length) {
    const computers: Movable[] = left.map(({ hostId, name, thisComputer }) => {
      const host = connectionTo(hostId, thisComputer);
      const move =
        host &&
        ((params: { token: string; from: string }) => host.request("relay/move", params, 60_000));
      return { hostId, name, ...(move && { move }) };
    });
    const moved = await moveComputers(computers, { token, from }, movedNames, showMove);
    movedNames = [
      ...movedNames,
      ...computers.filter((c) => moved.includes(c.hostId)).map((c) => c.name),
    ];
    account?.move.listed(
      left.filter((each) => !moved.includes(each.hostId)).map((each) => each.hostId),
    );
    const own = left.find((each) => each.thisComputer)?.hostId;
    const user = tokenSubject(token);
    if (own && user && moved.includes(own)) keepJoined(own, user);
    if (moved.length) void discoverAccounts();
  }
  if (account?.move.pending()) return;
  showMove(
    movedNames.length
      ? { signedIn: true, moved: movedNames, moving: [], waiting: [], done: true }
      : null,
  );
});

/** The account's computers as discovery last saw them. */
let lastListed: string | undefined;

/**
 * A computer set up elsewhere changes nothing here, so its code prompt would wait for a focus
 * change. This reads the list every `LOOK_MS` while someone can see a window, well within the
 * relay's 120 requests a minute per user, unless plxd says when it changes (`listRests`), and runs
 * discovery, with its dials, only when the list changed. The only other dials are the probe of a new
 * computer that's online but hasn't answered yet, every `LOOK_MS` for a minute and then once a minute
 * (`silent`), and the sign-in of one the relay refused as offline that the list says is online.
 */
async function lookForNewComputers(): Promise<void> {
  moveSoon();
  const rests = listRests();
  if (rests) savedLooks = Math.min(savedLooks + 1, MAX_SAVED_LOOKS);
  const list = await readAccountList(rests || pause.on);
  if (list && listedKey(list) !== lastListed) return void discoverAccounts();
  // Online on the relay can come before its listener answers, and nothing changes in the list when
  // it starts to, so a computer waiting for that is probed again.
  for (const [id, access] of accountAccess)
    if (
      access.step === "needsCode" &&
      access.offline &&
      !offlineAccounts.has(id) &&
      !silent.get(id)?.on
    )
      void askForCode(id);
  // A computer can drop off the relay and come back between two reads, so a sign-in's 503 left it
  // `offline` while the list never changed.
  if (list)
    for (const [id, access] of accountAccess)
      if (access.step === "offline" && !offlineAccounts.has(id)) void beginAccess(id);
}

/** Focus: the account's computers again, each relay route's re-check, and no relay route rests. */
function lookAgain(): void {
  void discoverAccounts();
  for (const each of connections.values()) each.endRest();
  for (const routes of accountRoutes.values()) void routes.recheck();
}

/** This computer's IPv4 addresses when last read. IPv6 ones are left out, since privacy ones rotate. */
let addresses = "";

const ownAddresses = () =>
  Object.values(networkInterfaces())
    .flatMap((each) => each ?? [])
    .filter((each) => each.family === "IPv4" && !each.internal)
    .map((each) => each.address)
    .sort()
    .join(" ");

/**
 * Finds a switch of network that no window heard of, every `DISCOVERY_MS`: this computer's
 * addresses changed. While it has none at all, nothing is done, since the same network may come back.
 * With one that Tailscale, a VPN or a bridge keeps, losing the network counts as a change, and so
 * does getting it back.
 */
function lookAtAddresses(): void {
  const now = ownAddresses();
  if (now && now !== addresses) void networkChanged("address");
}

/**
 * A network change: as `lookAgain`, with each account computer's routes read again first. `event` is
 * what a window heard, `online` or the connection's `change`, or `address` from `lookAtAddresses`.
 * An `address` asks the relay for the account's list only while someone is here, since an interface
 * that comes and goes would ask all night (PLX-1839).
 */
async function networkChanged(event: unknown): Promise<void> {
  if (event === "online") pause.end();
  if (event !== "address" || someoneHere()) void discoverAccounts();
  if (event === "online" || event === "address") await networkBack(event);
  await Promise.all([...accountRoutes.keys()].map(readRoutes));
  for (const routes of accountRoutes.values()) void routes.recheck();
}

/**
 * The network came back or is another one, which can leave connections dead without an error (0007):
 * checks each one now, and dials now each that waits to retry. One that stopped retrying, as when
 * it's refused, is left alone. The re-checks go before anything is asked over a connection that may
 * be dead. The log line gives the time each computer's next `client_connect` took from here.
 */
async function networkBack(event: "online" | "address"): Promise<void> {
  addresses = ownAddresses() || addresses;
  writeConnectionLine(logLine(Date.now(), "network", { event }));
  for (const each of connections.values()) {
    each.heartbeat();
    each.endRest();
    if (each.state.status === "failed" && each.state.retrying) each.retry();
  }
  await Promise.all([...accountRoutes.values()].map((routes) => routes.recheck()));
}

/**
 * Reads connected account computer `id`'s routes from its plxd (`relay/id`), and keeps its direct
 * ones in place of those it last reported, LAN then Tailscale, which leaves any the user added. The
 * dial adds the relay itself. An older plxd reports none, so what the sign-in or pairing learned
 * stays.
 */
async function readRoutes(id: string): Promise<void> {
  const relayId = relayIdOf(id);
  const host = connections.get(id);
  if (!relayId || host?.state.status !== "connected") return;
  const answer = await host.request("relay/id", {});
  if ("error" in answer || answer.result.hostId !== relayId || !answer.result.routes) return;
  const routes = directRoutes(answer.result.routes);
  const saved = savedAccounts().find((a) => a.hostId === relayId);
  if (saved && saved.routes.join("\n") !== routes.join("\n")) {
    updateAccount(relayId, (each) => ({ ...each, routes }));
    // The Routes dialog shows them, and a move there acts on this list.
    broadcast("parallax:devices", deviceHosts());
  }
}

/** The first of `routes` to present account computer `relayId`'s key, sent nothing (0091). */
async function probeRoutes(
  relayId: string,
  all: string[],
  inOrder = false,
): Promise<string | undefined> {
  const plxd = localPlxd();
  const routes = pause.on ? all.filter((route) => !isRelay(route)) : all;
  if (!plxd || !routes.length) return undefined;
  const started = Date.now();
  try {
    const order = inOrder ? ["--in-order"] : [];
    const args = ["--probe", `--account=${relayId}`, ...order, "--", ...routes];
    const { stdout } = await dialPlxd(plxd, args, await account?.accessToken(relayId));
    const { route } = JSON.parse(stdout) as { route?: unknown };
    const answered = typeof route === "string" ? route : undefined;
    if (answered) void noteLocalNetwork(plxd, relayId, routes, { ok: true }, answered);
    return answered;
  } catch (error) {
    const stderr = stderrOf(error);
    void noteLocalNetwork(plxd, relayId, routes, { ok: false, stderr, ms: Date.now() - started });
    return undefined;
  }
}

/** A connection's state, as account access follows it: sign-ins, prompts, and migration. */
function followAccess(hostId: string, state: ConnectionState): void {
  const relayId = relayIdOf(hostId);
  if (relayId) accountRoutes.get(hostId)?.onStatus(state.status);
  if (relayId && state.status === "failed" && state.error.reason === "refused")
    void beginAccess(hostId);
  if (state.status !== "connected") return;
  if (relayId) {
    signedIn.delete(hostId);
    typedOnly.delete(hostId);
    allowing.delete(hostId);
    silent.delete(hostId);
    setAccess(hostId, undefined);
    finishMigration(relayId);
    if (unproven(relayId)) broadcast("parallax:devices", deviceHosts());
  }
  if (hostId === "local") {
    void discoverAccounts();
    void account?.readKeys(ownKeys);
    void leaveHere();
    // Sign-ins that waited for the local plxd's lists.
    for (const [id, each] of connections)
      if (relayIdOf(id) && each.state.status === "failed" && each.state.error.reason === "refused")
        void beginAccess(id);
  }
  if (hostId.startsWith("tailnet:")) void matchTailnet(hostId);
  if (hostId === "local" || savedHost(hostId)) void matchSsh();
  if (hostId === "local" || relayId || hostId.startsWith("tailnet:")) {
    watchAccess(hostId);
    void syncAccess();
  }
}

/**
 * The user's computers this app has a session with, connected, whose plxd keeps who may sign in
 * (`accountAccess`): this computer, the account's, and the tailnet's.
 */
const accessHosts = () =>
  [...connections].filter(
    ([id, each]) =>
      (id === "local" || relayIdOf(id) || id.startsWith("tailnet:")) &&
      each.state.status === "connected" &&
      each.state.capabilities["accountAccess"],
  );

/** Whether `host`'s plxd keeps counts of removed computers (0115). */
const keepsRemovals = (host: Connection) =>
  host.state.status === "connected" && !!host.state.capabilities["hostRemovals"];

/**
 * The relay ids the user's computers vouch for (0091): each connected one's `approvedHosts` and
 * `allowedHosts`, those whose proof this computer took (0116), and those Tailscale or ssh vouches
 * for. Undefined until the local plxd answers and has saved every restriction those lists hold.
 */
async function vouchedHosts(): Promise<Set<string> | undefined> {
  const read = await readAccess();
  if (!read) return undefined;
  const { own, removals, union } = read;
  // Saved first, or not used: the computer that told of a restriction may be gone by the next sync.
  const saved = own.state.allowedHosts ?? [];
  const unsaved = (union.allowedHosts ?? []).filter((id) => !saved.includes(id));
  // With what's known of each one's removals, or this computer's plxd may have it removed.
  const known = unsaved.flatMap((id) => (removals[id] ? [[id, removals[id]] as const] : []));
  if (unsaved.length && !(await saveRestrictions(unsaved, counts(known)))) return undefined;
  const others = [...shownHosts(), ...(own.state.joinedHosts ?? [])];
  const left = others.filter((id) => !isRemoved(removals, id));
  return new Set([...left, ...union.approvedHosts, ...(union.allowedHosts ?? [])]);
}

/** The relay ids Tailscale or the user's own ssh vouches for, whatever any list says. */
const shownHosts = () => [...tailnetRelayIds.values(), ...sshRelayIds.values()];

/**
 * Each connected computer's lists, under the relay id it pins, and what `trustedLists` makes of
 * them. Undefined until the local plxd answers.
 */
async function readAccess() {
  const asked = accessHosts();
  if (!asked.some(([id]) => id === "local")) return undefined;
  const read = await Promise.all(
    asked.map(async ([id, each]) => {
      const answer = await each.request("access/get", {});
      const relayId = relayIdOf(id) ?? tailnetRelayIds.get(id) ?? "";
      return "result" in answer ? { id, relayId, state: answer.result } : undefined;
    }),
  );
  const known = read.filter((each) => each !== undefined);
  const own = known.find((k) => k.id === "local");
  if (!own) return undefined;
  const { sources, allowed, removals } = trustedLists(known, own, shownHosts());
  knownRemovals = removals;
  const states = sources.map((each) => each.state);
  return { own, allowed, removals, union: unionLists(states, [], removals) };
}

/**
 * The computers whose word about this computer's key counts, and which starting over asks (0091):
 * those a list source approves, whose proof this computer took (0116), or that Tailscale or ssh
 * vouches for. `allowed` are those added with Allow alone,
 * any of which may be a fake one the user clicked through. Undefined until the local plxd answers.
 */
async function verifiedHosts(): Promise<
  { verified: Set<string>; allowed: Set<string> } | undefined
> {
  const read = await readAccess();
  if (!read) return undefined;
  const { own, allowed, removals, union } = read;
  const joined = own.state.joinedHosts ?? [];
  const verified = new Set([...shownHosts(), ...joined, ...union.approvedHosts]);
  for (const id of verified) if (allowed.has(id) || isRemoved(removals, id)) verified.delete(id);
  return { verified, allowed };
}

/**
 * Keeps `allowedHosts` in this computer's plxd, which is what holds them for good (0091), with
 * their counts in `hostRemovals` (0115). Answers whether its lists now have them, which an older
 * plxd's don't: a caller must not use those computers otherwise.
 */
async function saveRestrictions(
  allowedHosts: string[],
  hostRemovals: Pick<Lists, "hostRemovals">,
): Promise<boolean> {
  const answer = await connections.get("local")?.request("access/merge", {
    approvedClients: [],
    removedClients: [],
    approvedHosts: [],
    allowedHosts,
    ...hostRemovals,
  });
  if (!answer || "error" in answer) return false;
  const saved = answer.result.allowedHosts ?? [];
  return allowedHosts.every((id) => saved.includes(id));
}

/** `entries` as `access/merge` takes them, and nothing for a merge that has none. */
const counts = (entries: (readonly [string, number])[]): Pick<Lists, "hostRemovals"> =>
  entries.length ? { hostRemovals: Object.fromEntries(entries) } : {};

/** The computers' counts of removals (0115), as `readAccess` last read them. */
let knownRemovals: Record<string, number> = {};

/** What says computer `relayId` is back, now that the user set it up again or allowed it (0115). */
const backOnPurpose = (relayId: string) =>
  counts(Object.entries(addedBack(knownRemovals, relayId)));

/**
 * Approves computer `relayId` in this computer's plxd, now that its typed code or the user's own ssh
 * showed it's theirs. `syncAccess` tells the rest. One that was added with Allow alone takes a higher
 * count, as if it were removed and set up again, since that mark wins over an approval otherwise.
 */
async function approveHere(relayId: string): Promise<void> {
  const read = await readAccess();
  const marked = read?.allowed.has(relayId) && !isRemoved(knownRemovals, relayId);
  await connections.get("local")?.request("access/merge", {
    approvedClients: [],
    removedClients: [],
    approvedHosts: [relayId],
    ...(marked
      ? counts([[relayId, removalsOf(knownRemovals, relayId) + 2]])
      : backOnPurpose(relayId)),
  });
}

/**
 * What an account computer that refused this app for want of a session needs: a sign-in when the
 * user's computers vouch for it, else `askForCode`. One sign-in runs on its
 * own after each time the computer answered; after that, a denied or lapsed request waits for
 * the user to ask again, since a new request starts only when the user asks (0091). One the relay
 * refused as offline never reached it, so it runs again once the relay lists that computer online.
 */
async function beginAccess(id: string): Promise<void> {
  if (typedOnly.has(id) && accountAccess.get(id)?.step !== "pairing")
    return setAccess(id, { step: "needsCode", quiet: true });
  if (startingOver) return;
  const step = accountAccess.get(id)?.step;
  if (step === "signingIn" || step === "pairing" || step === "pending" || step === "ask") return;
  if (step === "offline" && offlineAccounts.has(id)) return;
  const relayId = relayIdOf(id);
  const vouched = await vouchedHosts();
  if (startingOver) return;
  if (!relayId || !vouched || connections.get(id)?.state.status !== "failed") return;
  if (!vouched.has(relayId) || allowing.has(id)) return askForCode(id);
  if (signedIn.has(id) && step !== "offline")
    return setAccess(id, { step: "ask", why: t("It hasn't let this computer in. Ask again.") });
  await signIn(id);
}

/** Account computers the relay last listed as offline, by host id. */
const offlineAccounts = new Set<string>();
/** New account computers whose routes `askForCode` is probing, so one trigger probes once. */
const probing = new Set<string>();
/** New account computers the relay lists as online that `askForCode`'s probes got no answer from. */
const silent = new Map<string, Rest>();

/**
 * Whether new computer `relayId` takes the user's Allow whatever proof this device has (0116): this
 * computer requires approval, or knows that one was removed (0115), or its plxd can't say.
 */
async function asksFirst(relayId: string): Promise<boolean> {
  const read = await readAccess();
  return !read || !!read.own.state.requireApproval || isRemoved(read.removals, relayId);
}

/**
 * What new account computer `id` needs from the user. Once it answers, the first time,
 * `compareCodes` signs in there: with this device's proof (0116) that usually takes nothing more, so
 * a sign-in here that could still give one is finished first. Without one it's a code to compare.
 * After that, or while one the relay lists as offline, or none
 * of whose routes presents its key, as an old install's leftover entry never does, stays `offline`,
 * it's the setup code it shows, listed in Settings > Connections, where Enter code still asks
 * (0091). Discovery checks again.
 */
async function askForCode(id: string): Promise<void> {
  const relayId = relayIdOf(id);
  const routes = accountRoutes.get(id);
  if (!relayId || !routes || probing.has(id) || typedOnly.has(id)) return;
  probing.add(id);
  const probes = !offlineAccounts.has(id);
  const rest = silent.get(id) ?? new Rest();
  rest.tried();
  const answers = probes && (await probeRoutes(relayId, routes.dial())) !== undefined;
  probing.delete(id);
  if (answers) silent.delete(id);
  else if (probes && accountRoutes.has(id)) {
    rest.failed();
    silent.set(id, rest);
  }
  const now = accountAccess.get(id);
  // Something moved on meanwhile, or nothing changed, which keeps a wrong code's error.
  if (now && now.step !== "needsCode") return;
  if (answers && !compared.has(id)) {
    if (account?.canFinish(relayId) && !(await asksFirst(relayId)))
      return setAccess(id, { step: "finishSignIn" });
    return compareCodes(id);
  }
  if (now && !now.offline === answers) return;
  setAccess(id, { step: "needsCode", ...(!answers && { offline: true as const }) });
}

/** New computers this app started a request with, which starts again only if the user asks. */
const compared = new Set<string>();
/** New computers whose code is on screen, with how to answer each, while it waits. */
const comparing = new Map<string, (allow: boolean) => void>();
/** What `answerCompare` is waiting on, by computer. */
const compareDone = new Map<string, (failed: string | undefined) => void>();
/**
 * New computers the user clicked Allow on, until one lets this app in. Allow saves their
 * restriction before it's sent, and that mark is this app's own, so here it vouches for nothing: a
 * request that then ends leaves the typed code, not a sign-in.
 */
const allowing = new Set<string>();

/** Ends the comparison with computer `id`, if one runs, which withdraws its request. */
function endCompare(id: string): void {
  const answer = comparing.get(id);
  comparing.delete(id);
  answer?.(false);
  compareDone.get(id)?.(undefined);
  compareDone.delete(id);
}

/**
 * Signs in to new account computer `id` with this device's proof (0116), which it lets in at once
 * unless it requires approval. This app then uses it, and takes nothing from it until something
 * shows it's the user's (`trustedLists`). While `asksFirst`, no proof is sent, so adding it from here
 * still takes the user's Allow.
 *
 * Otherwise that starts a request there (0091), through `plxd dial --account --sign-in
 * --compare`, so both ends show one code, made from values both commit to. The user allows it only
 * if that computer shows the same. With nothing vouching for the computer, it may be one the relay
 * made up, so `answerCompare` marks it in `allowedHosts` before Allow reaches it: this app uses it
 * and takes no lists from it (`listSources`). When anything fails, the user can type its setup code
 * instead.
 */
async function compareCodes(id: string): Promise<void> {
  const relayId = relayIdOf(id);
  const routes = accountRoutes.get(id);
  const plxd = localPlxd();
  if (!relayId || !routes || !plxd) return;
  endCompare(id);
  compared.add(id);
  const typeInstead = (error?: string) =>
    setAccess(id, { step: "needsCode", ...(error && { error }) });
  setAccess(id, { step: "signingIn" });
  const epoch = keyEpoch;
  const token = await account?.freshToken(relayId);
  if (!token) {
    // Nothing started, so a later look may still compare, once signed in.
    compared.delete(id);
    return typeInstead();
  }
  const relayToken = await account?.accessToken(relayId);
  const proof = (await asksFirst(relayId)) ? undefined : account?.proof(relayId);
  // Starting over replaced the key meanwhile, and decides what this computer needs.
  if (epoch !== keyEpoch) return;
  const child = spawn(
    plxd,
    [
      "dial",
      `--account=${relayId}`,
      "--sign-in",
      "--compare",
      ...(proof ? ["--proof"] : []),
      `--name=${localName()}`,
      "--",
      ...routes.dial(),
    ],
    {
      windowsHide: true,
      env: signInEnv(id, relayToken),
    },
  );
  child.stdin.on("error", () => {});
  child.stdin.write(signInInput(token, proof));
  let denied = false;
  // Its stdin stays open after Allow, since Deny still withdraws while the computer confirms.
  const answer = (allow: boolean) => {
    denied = !allow;
    if (allow) child.stdin.write("allow\n");
    else child.stdin.end("deny\n");
  };
  comparing.set(id, answer);
  let request: string | undefined;
  let code = "";
  let allowed = false;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const said = parseSignIn(line);
    if (said?.status === "pending") {
      request = said.request;
      code = said.code;
      ownRequests.add(request);
      setAccess(id, { step: "compare", code, ...(said.silent && { silent: said.silent }) });
    } else if (said?.status === "confirm") setAccess(id, { step: "confirm", code });
    else if (said?.status === "approved") {
      allowed = true;
      learn(relayId, said.name, said.routes);
    }
  });
  const exit = await new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", resolve);
  });
  if (request) ownRequests.delete(request);
  // Typing its code, or another computer vouching for it, took over.
  if (comparing.get(id) !== answer) return;
  comparing.delete(id);
  const done = compareDone.get(id);
  compareDone.delete(id);
  child.stdin.end();
  if (!allowed || exit !== 0) {
    // It never got there, so a later look tries again.
    if (!request && exit === EXIT_UNAVAILABLE) compared.delete(id);
    const why =
      request && !denied ? t("That request ended. Type the code it shows instead.") : undefined;
    typeInstead(why);
    return done?.(why);
  }
  setAccess(id, undefined);
  connections.get(id)?.retry();
  // Nobody clicked anything, so say it's here now.
  if (request) return done?.(undefined);
  const name = accountOf(id)?.name ?? "";
  showJoined(() => tellJoined(id, name, "local", 0));
  done?.(undefined);
}

/**
 * The environment of a sign-in to account computer `id`. The try that computer refused goes on with
 * it, so both have one id in the logs (PLX-1996).
 */
function signInEnv(id: string, relayToken?: string): NodeJS.ProcessEnv {
  const state = connections.get(id)?.state;
  const refused = state?.status === "failed" ? state.error.attempt : undefined;
  const name = accountOf(id)?.name ?? "";
  return {
    ...process.env,
    ...(refused && attemptEnv(refused.id, name)),
    ...(relayToken && { PLXD_RELAY_TOKEN: relayToken }),
  };
}

/** What `plxd dial --sign-in` reads: the token, then this device's `proof`, a line each. */
const signInInput = (token: string, proof: AccountProof | undefined) =>
  `${token}\n${proof ? `${JSON.stringify(proof)}\n` : ""}`;

/** The keys the account's sign-in names (0116): this device's, and this computer's relay id. */
async function ownKeys(): Promise<ProofKeys> {
  const own = await connections.get("local")?.request("relay/id", {});
  const device = await (ownKey ??= deviceKey());
  if (!device) ownKey = undefined;
  return {
    ...(device && { device }),
    ...(own && "result" in own && { computer: own.result.hostId }),
  };
}

/**
 * The sign-in's second step ended (0116). This computer's plxd gets its proof to show the others,
 * and each computer this app isn't in yet is asked again, now with the proof. Refused, those that
 * waited on it take a code as before.
 */
function finished(): void {
  void proveHere();
  void syncAccess();
  for (const [id, { step }] of accountAccess) {
    const proof = !startingOver && !typedOnly.has(id) && account?.proof(relayIdOf(id));
    // Where the user typed the code or allowed it, it's on its way in already.
    const answered = step === "pairing" || step === "confirm";
    if (step !== "finishSignIn" && (!proof || answered)) continue;
    // A request that waits there is found again by this device's key, and shows the same code.
    signIns.get(id)?.kill();
    signIns.delete(id);
    endCompare(id);
    compared.delete(id);
    signedIn.delete(id);
    setAccess(id, undefined);
    void beginAccess(id);
  }
}

/** How soon `leaveHere` tries again when plxd couldn't take it in. */
const LEAVE_AGAIN_MS = 30_000;
let leaving: NodeJS.Timeout | undefined;

/**
 * Tells this computer's plxd that the user signed out here (0116), so that nothing new joins it by
 * its proof, and there's no Require approval to switch until someone signs in. A plxd that's away hears
 * it once it's back, also after a restart of the app. It's told once for each sign-in the app made,
 * since `plx connect` may have signed it in again since. The app's next one tells it by `joinRelay`.
 */
async function leaveHere(): Promise<void> {
  clearTimeout(leaving);
  const { joinedRelay } = settings;
  const local = connections.get("local");
  if (!account?.signedOut() || !joinedRelay || joinedRelay.signedOut) return;
  if (local?.state.status !== "connected" || !local.state.capabilities["accountJoin"]) return;
  const answer = await local.request("access/signOut", {});
  // Signed in again meanwhile, this one is over.
  if (settings.joinedRelay !== joinedRelay) return;
  if ("error" in answer) {
    leaving = setTimeout(() => void leaveHere(), LEAVE_AGAIN_MS);
    return;
  }
  const left = { ...settings, joinedRelay: { ...joinedRelay, signedOut: true as const } };
  if (saveSettings(left)) settings = left;
}

/** Gives this computer's plxd the proof that names it (0116), if there's one. */
async function proveHere(): Promise<void> {
  const proof = account?.computerProof();
  const local = connections.get("local");
  if (proof && local?.state.status === "connected" && local.state.capabilities["accountJoin"])
    await local.request("access/prove", proof);
}

/**
 * `window.parallax.answerCompare`: the user's answer to new computer `hostId`'s code. Allowing
 * saves the computer's restriction, or withdraws the request if that fails, since once Allow is
 * sent the computer can leave a session here. It resolves once the computer lets this app in,
 * which for a bare setup command takes Enter there too. Resolves to an error for people.
 */
async function answerCompare(hostId: string, allow: boolean): Promise<string | undefined> {
  const answer = comparing.get(hostId);
  const relayId = relayIdOf(hostId);
  const gone = t("That request isn't waiting anymore.");
  if (!answer || !relayId) return gone;
  if (allow) {
    allowing.add(hostId);
    const saved = await saveRestrictions([relayId], backOnPurpose(relayId));
    // It ended while saving, or the user denied it, whose answer is already on its way.
    if (comparing.get(hostId) !== answer || compareDone.has(hostId)) return gone;
    if (!saved) {
      const why = t(
        "Parallax couldn't record this here, so it isn't allowed. Type the code instead.",
      );
      endCompare(hostId);
      setAccess(hostId, { step: "needsCode", error: why });
      return why;
    }
    // A computer that removed it since the lists were last read would undo that, so this goes higher.
    void readAccess().then(() => {
      if (isRemoved(knownRemovals, relayId))
        void saveRestrictions([relayId], backOnPurpose(relayId));
    });
  }
  return new Promise((resolve) => {
    compareDone.set(hostId, resolve);
    answer(allow);
  });
}

/** `window.parallax.deviceKey`: this computer's key, which Add computer's command names. */
async function deviceKey(): Promise<string | undefined> {
  const plxd = localPlxd();
  if (!plxd) return undefined;
  try {
    const { stdout } = await dialPlxd(plxd, ["--device-key"]);
    const { thumbprint } = JSON.parse(stdout) as { thumbprint?: unknown };
    return typeof thumbprint === "string" ? thumbprint : undefined;
  } catch {
    return undefined;
  }
}

/** What each computer this app reaches said of this computer's key, until the key is replaced. */
const keyMarks = new Map<string, KeyStanding>();
/** This computer's key's thumbprint, once read, until it's replaced. */
let ownKey: Promise<string | undefined> | undefined;
/** While starting over replaces the key and asks, which holds back every other sign-in. */
let startingOver = false;
/** Counts starts over, so a sign-in waiting on its token when one begins sends nothing. */
let keyEpoch = 0;
/** Each account computer's `plxd dial --sign-in` while it runs. */
const signIns = new Map<string, ChildProcess>();
/**
 * Computers added with Allow alone, which a new key sends no token until a verified computer lets
 * it in: only their typed setup code reaches them, so a fake one can't catch a token while the user
 * expects a prompt (0091).
 */
const typedOnly = new Set<string>();

/** Whether this computer's key needs replacing, which Settings offers to do. A removal comes first. */
const keyStanding = (): KeyStanding | null =>
  [...keyMarks.values()].includes("removed") ? "removed" : keyMarks.size > 0 ? "readOnly" : null;

function markKey(hostId: string, standing: KeyStanding): void {
  const before = keyStanding();
  keyMarks.set(hostId, standing);
  if (keyStanding() !== before) broadcast("parallax:keyStanding", keyStanding());
}

/**
 * Whether computer `hostId`'s word about this computer's key counts: this computer's plxd, or a
 * verified computer. One added with Allow alone may be a fake one, which must not lead the user to
 * start over (0091).
 */
async function believes(hostId: string): Promise<boolean> {
  if (hostId === "local") return true;
  const relayId = relayOf(hostId);
  return !!relayId && !!(await verifiedHosts())?.verified.has(relayId);
}

/** The relay id of `hostId`, an account's computer or a Tailscale device matched to one. */
const relayOf = (hostId: string) => relayIdOf(hostId) ?? tailnetRelayIds.get(hostId);

/** Reads what computer `hostId`'s lists say of this computer's key. Only a mark runs plxd. */
async function readKeyStanding(hostId: string, lists: AccessState): Promise<void> {
  if (startingOver || (!lists.removedClients.length && !lists.readOnlyClients?.length)) return;
  const standing = keyStandingIn(await (ownKey ??= deviceKey()), lists);
  if (standing && (await believes(hostId)) && !startingOver) markKey(hostId, standing);
}

/**
 * `window.parallax.startOver`: replaces this computer's account key, for one a verified computer
 * says is removed or read-only (0091). This computer's plxd removes the old key first, and tells the
 * user's other computers, so its sessions end and it can't return. `plxd dial --new-device-key`
 * deletes what it held here. Nothing approves the new key: this click asks verified computers
 * (`askAsNewDevice`), and one added with Allow alone takes its typed setup code. Resolves to an
 * error for people. A second click does nothing, as there's no mark left to act on.
 */
async function startOver(): Promise<string | undefined> {
  const plxd = localPlxd();
  const local = connections.get("local");
  if (startingOver || !keyStanding()) return undefined;
  if (!plxd || local?.state.status !== "connected")
    return t("Parallax isn't connected to this computer's plxd.");
  startingOver = true;
  const stop = (why: string) => {
    startingOver = false;
    return why;
  };
  const proof = await verifiedHosts();
  const old = await deviceKey();
  if (!proof || !old) return stop(t("Parallax couldn't read this computer's key or lists."));
  const marked = await local.request("access/remove", { thumbprint: old });
  if ("error" in marked) return stop(marked.error.message);
  // A sign-in under way would save a session with the old key, or start one with the new.
  keyEpoch++;
  for (const child of signIns.values()) child.kill();
  signIns.clear();
  for (const id of comparing.keys()) endCompare(id);
  try {
    await dialPlxd(plxd, ["--new-device-key"]);
  } catch (error) {
    const why = (error as { stderr?: string }).stderr?.replace(/^plxd dial: /gm, "").trim();
    for (const id of accountRoutes.keys()) setAccess(id, undefined);
    return stop(t("Parallax couldn't make a new key: {{why}}", { why: why || t("plxd failed") }));
  }
  ownKey = undefined;
  void account?.readKeys(ownKeys);
  keyMarks.clear();
  broadcast("parallax:keyStanding", null);
  signedIn.clear();
  const computers = [...accountRoutes.keys()].filter((id) => connections.has(id));
  for (const id of computers) {
    setAccess(id, undefined);
    if (proof.allowed.has(relayIdOf(id) ?? "")) typedOnly.add(id);
    connections.get(id)?.reconnect("new_device_key");
  }
  void askAsNewDevice(
    computers,
    computers.filter((id) => proof.verified.has(relayIdOf(id) ?? "")),
  );
  return undefined;
}

/**
 * Asks `verified` in turn until one lets this new key in, passing over any it can't reach. One Allow
 * covers them all, as the device that gives it copies the key to the rest, so one click makes one
 * prompt, and each gets its token alone (0091). The rest sign in after that, one at a time, and those
 * added with Allow alone wait for the user to ask. A denied or lapsed request leaves them all waiting
 * for the user, and those added with Allow alone for their typed code.
 */
async function askAsNewDevice(computers: string[], verified: string[]): Promise<void> {
  let allowedBy: string | undefined;
  for (const id of verified) {
    const exit = await signIn(id);
    if (exit === 0) allowedBy = id;
    if (exit !== EXIT_UNAVAILABLE) break;
  }
  const refused = (id: string) => {
    const state = connections.get(id)?.state;
    return state?.status === "failed" && state.error.reason === "refused";
  };
  if (allowedBy) {
    const after = verified.slice(verified.indexOf(allowedBy) + 1);
    for (const id of after) if (refused(id)) await signIn(id);
    typedOnly.clear();
  }
  startingOver = false;
  for (const id of computers) {
    signedIn.add(id);
    if (refused(id)) void beginAccess(id);
  }
}

/**
 * Signs in to account computer `id` with a fresh Clerk token (0091) through `plxd dial --account
 * --sign-in`, which saves the session it gets. While the computer waits for one of the user's
 * devices to allow this one, its code shows here too; during migration, the `tailnet:` connection
 * to the same computer allows it, so no code is asked for. Resolves to how `plxd dial` exited, if it
 * ran.
 */
async function signIn(id: string): Promise<number | null | undefined> {
  const relayId = relayIdOf(id);
  const routes = accountRoutes.get(id);
  const plxd = localPlxd();
  if (!relayId || !routes || !plxd) return undefined;
  signedIn.add(id);
  setAccess(id, { step: "signingIn" });
  const epoch = keyEpoch;
  const token = await account?.freshToken(relayId);
  if (!token) {
    setAccess(id, { step: "ask", why: noToken() });
    return undefined;
  }
  const relayToken = await account?.accessToken(relayId);
  // Starting over replaced the key meanwhile, and decides what this computer needs.
  if (epoch !== keyEpoch) return undefined;
  const proof = account?.proof(relayId);
  const child = spawn(
    plxd,
    [
      "dial",
      `--account=${relayId}`,
      "--sign-in",
      ...(proof ? ["--proof"] : []),
      `--name=${localName()}`,
      "--",
      ...routes.dial(),
    ],
    {
      windowsHide: true,
      env: signInEnv(id, relayToken),
    },
  );
  signIns.set(id, child);
  child.stdin.on("error", () => {});
  child.stdin.end(signInInput(token, proof));
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr = (stderr + String(chunk)).slice(-2000)));
  let request: string | undefined;
  createInterface({ input: child.stdout }).on("line", (line) => {
    const answer = parseSignIn(line);
    if (answer?.status === "pending") {
      request = answer.request;
      ownRequests.add(request);
      setAccess(id, { step: "pending", code: answer.code });
      void allowOverTailnet(relayId, answer.request);
    } else if (answer?.status === "approved") learn(relayId, answer.name, answer.routes);
  });
  const code = await new Promise<number | null>((resolve) => {
    child.on("error", () => resolve(-1));
    child.on("close", resolve);
  });
  if (request) ownRequests.delete(request);
  // Starting over stopped this sign-in.
  if (signIns.get(id) !== child) return code;
  signIns.delete(id);
  if (code === 0) {
    setAccess(id, undefined);
    connections.get(id)?.retry();
    return code;
  }
  if (code === EXIT_UNAVAILABLE && relayOffline(stderr)) {
    setAccess(id, { step: "offline" });
    return code;
  }
  const removed = code === EXIT_REMOVED && (await believes(id));
  if (removed) markKey(id, "removed");
  setAccess(id, {
    step: "ask",
    why: removed
      ? t("It removed this computer. Start over with a new key above.")
      : code === EXIT_REMOVED
        ? t(
            "It says it removed this computer, but nothing shows it's really yours, so Parallax doesn't act on that.",
          )
        : code === 5
          ? t("It didn't let this computer in: the request was denied or lapsed.")
          : t("Parallax couldn't sign in there: {{why}}", {
              why: stderr.replace(/^plxd dial: /gm, "").trim() || t("plxd failed"),
            }),
  });
  return code;
}

/** Keeps what account computer `relayId` said of itself while signing in or pairing. */
function learn(relayId: string, name: string, routes: string[]): void {
  updateAccount(relayId, (saved) => ({
    ...saved,
    ...(name && { name }),
    ...(routes.length && { routes }),
  }));
}

/**
 * `window.parallax.enterSetupCode`: pairs with account computer `hostId` with the 6-digit code
 * it shows (0091): a new one, or one this app uses that nothing shows to be the user's (0116), which
 * stays connected meanwhile. It goes through `plxd dial --account --pair`. Each typed code gets one
 * run, at most `MAX_PAIR_RUNS` an hour per computer, since a computer the relay made up sets no
 * limit of its own. Then this app vouches for it to the user's other computers. Resolves to an
 * error for people.
 */
async function enterSetupCode(hostId: unknown, code: unknown): Promise<string | undefined> {
  const saved = accountOf(hostId);
  if (!saved) return t("That computer isn't on your account anymore.");
  const id = accountId(saved.hostId);
  const digits = typeof code === "string" ? code.replace(/\s/g, "") : "";
  if (!/^\d{6}$/.test(digits)) return t("Enter the 6 digits it shows.");
  const plxd = localPlxd();
  const routes = accountRoutes.get(id);
  if (!plxd || !routes) return t("plxd wasn't found. Set PLXD_PATH to the plxd binary.");
  const runs = countPairRun(saved.pairRuns, Date.now());
  const inUse = connections.get(id)?.state.status === "connected";
  const step = (access: AccountAccess | undefined) => inUse || setAccess(id, access);
  const fail = (why: string) => (step({ step: "needsCode", error: why }), why);
  if (!runs) return fail(t("That's 5 tries with this computer this hour. Try again later."));
  updateAccount(saved.hostId, (each) => ({ ...each, pairRuns: runs }));
  // Typing takes over from comparing, so a slot this app's request holds doesn't keep waiting.
  endCompare(id);
  step({ step: "pairing" });
  let stdout: string;
  try {
    const args = [`--account=${saved.hostId}`, "--pair", `--name=${localName()}`, "--"];
    const running = dialPlxd(
      plxd,
      [...args, ...routes.dial()],
      await account?.accessToken(saved.hostId),
    );
    running.child.stdin?.end(`${digits}\n`);
    ({ stdout } = await running);
  } catch (error) {
    const exit = (error as { code?: unknown }).code;
    if (exit === 5)
      return fail(t("That code is wrong, used, or expired. Check it, then type it again."));
    if (exit === 4)
      return fail(t("Couldn't reach it. Check that it's on and still showing its code."));
    const why = (error as { stderr?: string }).stderr?.replace(/^plxd dial: /gm, "").trim();
    return fail(t("Parallax couldn't pair: {{why}}", { why: why || t("plxd failed") }));
  }
  const paired = JSON.parse(stdout) as { name?: unknown; routes?: unknown };
  learn(
    saved.hostId,
    typeof paired.name === "string" ? paired.name : "",
    directRoutes(paired.routes),
  );
  // This computer vouches for it now, and `syncAccess` tells the rest once it connects.
  await approveHere(saved.hostId);
  step(undefined);
  if (inUse) void syncAccess();
  else connections.get(id)?.retry();
  return undefined;
}

/** Whether a code from `showSetupCode` is waiting, so its use is told once and an old one never. */
let setupCodeShown = false;

/**
 * `window.parallax.showSetupCode`: readies this computer for another to add it (0091), as `plx
 * connect` does: registers it under the signed-in account, turns on `relay` and `remote`, and
 * waits for its listener, then makes a setup code. `access/setupCode` stays withheld from the
 * renderer, which gets the code only from this. Resolves to it, or an error for people.
 */
async function showSetupCode(): Promise<SetupCode | string> {
  const local = connections.get("local");
  if (local?.state.status !== "connected")
    return t("Parallax isn't connected to this computer's plxd.");
  const registered = await registerRelay();
  if (registered) return registered;
  const on = await local.request("host/settings/set", { relay: true, remote: true });
  if ("error" in on) return on.error.message;
  const unreachable = await waitForListener(async () => {
    const answer = await local.request("remote/sessions", {});
    return "error" in answer ? answer.error.message : answer.result;
  });
  if (unreachable) return unreachable;
  const answer = await local.request("access/setupCode", {});
  if ("error" in answer) return answer.error.message;
  setupCodeShown = true;
  return answer.result;
}

/** Reads a `tailnet:` device's relay id, which matches it to its account computer (0091). */
async function matchTailnet(tailnetId: string): Promise<void> {
  const answer = await connections.get(tailnetId)?.request("relay/id", {});
  if (!answer || "error" in answer) return;
  const relayId = answer.result.hostId;
  tailnetRelayIds.set(tailnetId, relayId);
  const id = accountId(relayId);
  if (connections.get(id)?.state.status === "connected") return finishMigration(relayId);
  // Tailscale vouches for it, so a computer that asked for its code signs in instead.
  if (accountAccess.get(id)?.step === "needsCode") {
    setAccess(id, undefined);
    void beginAccess(id);
  }
}

/** Each connected SSH host's relay id, from `relay/id`: the user's own ssh vouches for it. */
const sshRelayIds = new Map<string, string>();

/**
 * Finds which account computers this app also reaches over ssh (0116), and approves each, as its
 * typed code would: the user's own ssh answered for it, so the relay can't have made it up. Each
 * signs a fresh challenge with the key its relay id names. An older plxd doesn't, and takes its
 * code. One that was removed stays removed. A server set up with `plx connect` has no other proof of
 * itself.
 */
const matchSsh = coalesced(async () => {
  sshRelayIds.clear();
  for (const [id, host] of connections) {
    if (!savedHost(id) || host.state.status !== "connected") continue;
    const challenge = randomBytes(32).toString("base64url");
    const answer = await host.request("relay/id", { challenge });
    if ("error" in answer) continue;
    const { hostId, signed } = answer.result;
    if (signed && signsAs(hostId, challenge, signed) && accountOf(accountId(hostId)))
      sshRelayIds.set(id, hostId);
  }
  if (!sshRelayIds.size) return;
  const read = await readAccess();
  if (!read) return;
  for (const relayId of new Set(sshRelayIds.values())) {
    if (isRemoved(read.removals, relayId)) continue;
    const { approvedHosts, allowedHosts } = read.own.state;
    if (approvedHosts.includes(relayId) && !allowedHosts?.includes(relayId)) continue;
    await approveHere(relayId);
    void syncAccess();
  }
});

/** Allows this app's own request at account computer `relayId` over its `tailnet:` connection. */
async function allowOverTailnet(relayId: string, request: string): Promise<void> {
  for (const [tailnetId, matched] of tailnetRelayIds)
    if (matched === relayId)
      await connections.get(tailnetId)?.request("access/approve", { request });
}

/** Once account computer `relayId` answers, its `tailnet:` connection goes for good (0091). */
function finishMigration(relayId: string): void {
  const migrating = [...tailnetRelayIds].filter(([, matched]) => matched === relayId);
  if (!migrating.length) return;
  const ids = new Set(migrating.map(([tailnetId]) => tailnetId));
  keepDevices(
    savedDevices().map((d) => (ids.has(deviceHostId(d.id)) ? { ...d, migrated: relayId } : d)),
  );
  for (const tailnetId of ids) {
    tailnetRelayIds.delete(tailnetId);
    dropDeviceConnection(tailnetId);
  }
  broadcast("parallax:devices", deviceHosts());
}

/**
 * New devices' requests waiting on the user's computers (0091), by request id, with the hosts
 * showing each. One device asks one computer, but this app may reach it more than one way.
 */
const prompts = new Map<string, { prompt: AccessPrompt; hosts: Set<string> }>();
/** The connection each host's waiting `access/get` runs on. */
const watchedAccess = new Map<string, Connection>();
/** How long one `access/get {after}` waits before it's asked again: plxd answers on a change. */
const ACCESS_WAIT_MS = 60 * 60_000;

const accessRequests = (): AccessPrompt[] => [...prompts.values()].map((p) => p.prompt);

/**
 * The relay ids this computer's plxd trusts, those it lists as added with Allow alone, and whether
 * it's on the account and takes proofs (0116), so that a computer in neither isn't shown to be the
 * user's.
 */
let hostTrust = { trusted: new Set<string>(), allowed: new Set<string>(), proves: false };

function noteTrust(state: AccessState): void {
  const joined = state.joinedHosts ?? [];
  const allowed = new Set((state.allowedHosts ?? []).filter((id) => !joined.includes(id)));
  const known = [...state.approvedHosts, ...joined];
  const proves = !!state.account && state.requireApproval !== undefined;
  const next = { trusted: new Set(known.filter((id) => !allowed.has(id))), allowed, proves };
  const text = ({ trusted, allowed, proves }: typeof next) =>
    JSON.stringify([[...trusted], [...allowed], proves]);
  if (text(next) === text(hostTrust)) return;
  hostTrust = next;
  broadcast("parallax:devices", deviceHosts());
}

/** Whether nothing shows account computer `relayId`, which this app uses, to be the user's. */
const unproven = (relayId: string) =>
  hostTrust.allowed.has(relayId) ||
  (hostTrust.proves &&
    !hostTrust.trusted.has(relayId) &&
    connections.get(accountId(relayId))?.state.status === "connected");

/** A device to tell of, or a computer that no device is known to run on. */
type Joined = {
  device: JoinedDevice;
  /** The device's computers, by relay id, as this computer's plxd or Remove found them. */
  computers: Set<string>;
  /** The host that told of it first. */
  from: string;
  /** The hosts that let it in now, by name, with how far down what each says comes (`noteJoined`). */
  hosts: Map<string, { name: string; place: number }>;
  /** The user chose Remove, so it stays until all of that went through. */
  removing?: true;
};
/** Those the user hasn't closed or removed, by `JoinedDevice.id`. */
const joinedOpen = new Map<string, Joined>();
/** The account they joined, as this computer's plxd has it. */
let joinedAccount: string | undefined;
/** How many ids each list in `settings.joined` keeps, and how many hosts. */
const MAX_JOINED = 1000;
const MAX_FIRST_LOOK = 200;
const MAX_LOOKED_AT = 100;
/**
 * How many devices are told of at a time on another host's word, whether or not it still lists them,
 * as a fake one could name any number.
 */
const MAX_FROM_ONE_HOST = 20;
/** What this computer's plxd last said, also while it's away, and what others said before it did. */
let ownAccess: AccessState | undefined;
const heardBefore = new Map<string, AccessState>();
/** Each host and what it still lets in though it's removed here, that the user closed the notice of. */
const stillClosed = new Set<string>();

/** Those this computer or one the user added says joined come first, and the newest last in each. */
function joinedDevices(): JoinedDevice[] {
  const place = ({ hosts }: Joined) => Math.min(...[...hosts.values()].map((h) => h.place));
  const open = [...joinedOpen.values()].sort((a, b) => place(a) - place(b));
  return open.map(({ device, hosts, removing }) => {
    const others = [...hosts].filter(([hostId]) => hostId !== "local").map(([, h]) => h.name);
    if (removing || !others.length || !hasRemoved(ownAccess, device.id)) return device;
    return { ...device, still: [...new Set(others)] };
  });
}

/** What the windows last heard of `joinedDevices`. */
let joinedShown = "[]";

/** Runs `change`, and shows the windows what's told of now if that changed. */
function showJoined(change: () => void): void {
  change();
  const devices = joinedDevices();
  const now = JSON.stringify(devices);
  if (now === joinedShown) return;
  joinedShown = now;
  broadcast("parallax:devicesJoined", devices);
}

/**
 * Tells of `id`, which host `hostId` says joined, unless the user closed that. One that's `removed`
 * here is told of whether or not they closed that it joined. For `showJoined`.
 */
function tellJoined(id: string, name: string, hostId: string, place: number, removed = false) {
  const closed = removed ? stillClosed.has(`${hostId} ${id}`) : settings.joined?.told.includes(id);
  if (joinedOpen.has(id) || closed) return;
  const from = [...joinedOpen.values()].filter((open) => open.from === hostId);
  // This computer's own plxd names only what's in.
  if (hostId !== "local" && from.length >= MAX_FROM_ONE_HOST) return;
  const host = hostLabel(hostId);
  joinedOpen.set(id, {
    device: { id, name: name.slice(0, 100), host },
    computers: new Set(),
    from: hostId,
    hosts: new Map([[hostId, { name: host, place }]]),
  });
}

/** Stops telling of what only computer `relayId` told of, as the user removed it. */
function dropToldBy(relayId: string): void {
  const isIt = (hostId: string) => relayOf(hostId) === relayId;
  showJoined(() => {
    for (const [id, { from, hosts, removing }] of joinedOpen) {
      for (const host of hosts.keys()) if (isIt(host)) hosts.delete(host);
      const done = isIt(from) || hasRemoved(ownAccess, id);
      if (done && !hosts.size && !removing) joinedOpen.delete(id);
    }
  });
}

/** `window.parallax.closeJoined`: the user closed what told of the devices `ids`, seen for good. */
function closeJoined(ids: unknown[]): void {
  const seen = [...joinedOpen].filter(([id]) => ids.includes(id));
  if (!seen.length) return;
  for (const [id, { hosts }] of seen)
    if (hasRemoved(ownAccess, id))
      for (const host of hosts.keys()) stillClosed.add(`${host} ${id}`);
  showJoined(() => {
    for (const [id] of seen) joinedOpen.delete(id);
  });
  const keys = seen.flatMap(([id, { computers }]) => [id, ...[...computers].map(accountId)]);
  const told = [...new Set([...(settings.joined?.told ?? []), ...keys])].slice(-MAX_JOINED);
  keepJoinedSeen({ told });
}

function keepJoinedSeen(change: Partial<NonNullable<Settings["joined"]>>): void {
  const joined = { hosts: {}, told: [], ...settings.joined, ...change };
  if (saveSettings({ ...settings, joined })) settings = { ...settings, joined };
}

/** What `lists` let in: each device's key, and each computer's host id, `account:<relay id>`. */
function letIn(lists: AccessState): string[] {
  const { approvedClients, joinedClients = [] } = lists;
  const { approvedHosts, allowedHosts = [], joinedHosts = [] } = lists;
  const computers = [...approvedHosts, ...allowedHosts, ...joinedHosts].map(accountId);
  return [...approvedClients, ...joinedClients.map((c) => c.thumbprint), ...computers];
}

/** Whether `lists` have `id` as removed, by its id in `letIn`. */
function hasRemoved(lists: AccessState | undefined, id: string): boolean {
  const computer = relayIdOf(id);
  return computer ? isRemoved(lists?.hostRemovals, computer) : !!lists?.removedClients.includes(id);
}

/**
 * Tells of what joined host `hostId` since this app last looked, which may be a while ago. At the
 * first look, a device that joined within a day is news, as it may have got into a new server before
 * any of the user's apps, and the rest isn't there.
 *
 * Any host but this computer may be a fake one, or someone else's that joined by itself. So what one
 * says only ever adds to what's told, up to `MAX_FROM_ONE_HOST`, and comes last from one nobody added
 * here. It can't name what this computer knows, to get the user to remove it. Only this computer's
 * plxd says which computer a device runs on, and what was removed: that's told of for as long as a
 * host lets it in, also when the user closed what told that it joined.
 */
async function noteJoined(hostId: string, state: AccessState): Promise<void> {
  const isLocal = hostId === "local";
  const before = ownAccess;
  if (isLocal) {
    ownAccess = state;
    for (const early of heardBefore) void noteJoined(...early);
    heardBefore.clear();
  }
  // An older plxd lets nothing in by itself, and `syncAccess` tells it of a removal.
  if (state.requireApproval === undefined) return;
  const own = Object.values(await ownKeys());
  const believed = await believes(hostId);
  const mine = ownAccess;
  if (!mine) {
    heardBefore.set(hostId, state);
    return;
  }
  const relayId = relayOf(hostId);
  const added = !!relayId && !mine.joinedHosts?.includes(relayId);
  const place = isLocal ? 0 : !believed ? 3 : added ? 1 : 2;

  // A device goes by its key here, and a computer by its host id, `account:<relay id>`.
  const runs = new Set(mine.joinedClients?.map((c) => c.computer));
  const joined = [
    ...(state.joinedClients ?? []).map((c) => ({
      id: c.thumbprint,
      key: c.thumbprint,
      computer: isLocal ? c.computer : undefined,
      name: accountOf(accountId(c.thumbprint))?.name ?? c.name,
      late: Date.now() - Date.parse(c.joinedAt) < 86_400_000,
    })),
    ...(believed ? (state.joinedHosts ?? []) : [])
      .filter((key) => !state.allowedHosts?.includes(key) && !runs.has(key))
      .map((key) => ({
        id: accountId(key),
        key,
        computer: undefined,
        name: accountOf(accountId(key))?.name ?? "",
        late: false,
      })),
  ].filter(({ key }) => isRelayId(key));
  const known = isLocal
    ? own
    : [
        ...own,
        ...mine.approvedClients,
        ...(mine.joinedClients ?? []).map((c) => c.thumbprint),
        ...mine.approvedHosts,
        ...(mine.joinedHosts ?? []),
      ];
  const host = relayIdOf(hostId) ?? hostId;
  const first = settings.joined?.hosts[host];
  const isNews = ({ id, key, late }: (typeof joined)[number]) =>
    !known.includes(key) && (first ? !first.includes(id) : late);

  const itself = accountId(relayId ?? "");
  const inside = letIn(state).filter((id) => id !== itself);
  const names = new Map(state.joinedClients?.map((c) => [c.thumbprint, c.name]));
  // Or it was set up again there, which this computer hasn't heard of.
  const isStillIn = (id: string) => {
    const key = relayIdOf(id) ?? id;
    const later = removalsOf(state.hostRemovals, key) > removalsOf(mine.hostRemovals, key);
    return hasRemoved(mine, id) && !later;
  };

  showJoined(() => {
    if (isLocal && state.account !== joinedAccount) {
      if (joinedAccount) joinedOpen.clear();
      joinedAccount = state.account;
    }
    for (const [id, open] of joinedOpen) {
      if (inside.includes(id)) open.hosts.set(hostId, { name: hostLabel(hostId), place });
      else open.hosts.delete(hostId);
      const removed = hasRemoved(mine, id);
      const isSetUpAgain = isLocal && !removed && hasRemoved(before, id);
      if ((removed && !open.hosts.size && !open.removing) || isSetUpAgain) joinedOpen.delete(id);
    }
    for (const id of inside.filter(isStillIn))
      tellJoined(id, names.get(id) ?? "", hostId, place, true);
    for (const { id, name } of joined.filter(isNews)) tellJoined(id, name, hostId, place);
    for (const { id, computer } of joined) {
      const open = joinedOpen.get(id);
      if (!open || !computer) continue;
      open.computers.add(computer);
      joinedOpen.delete(accountId(computer));
    }
  });
  if (first) return;
  const old = joined.filter(({ late }) => !late).map(({ id }) => id);
  const hosts = Object.entries(settings.joined?.hosts ?? {}).slice(1 - MAX_LOOKED_AT);
  keepJoinedSeen({
    hosts: { ...Object.fromEntries(hosts), [host]: old.slice(0, MAX_FIRST_LOOK) },
  });
}

/**
 * `window.parallax.removeJoined`: removes a device or computer `tellJoined` told of. A device's key
 * goes from every computer this app reaches, and the computer it runs on, or that has the same key,
 * leaves the account as Remove takes it, cut off even when the relay refuses. Every plxd that hears
 * of it requires approval from then on (0116). It's told of until each known to let it in has.
 */
async function removeJoined(joinedId: unknown): Promise<RemovedJoined | string> {
  if (typeof joinedId !== "string") return "invalid device";
  const alone = relayIdOf(joinedId);
  const key = alone ?? joinedId;
  if (!isRelayId(key)) return "invalid device";
  const local = connections.get("local");
  if (local?.state.status !== "connected")
    return t("Parallax isn't connected to this computer's plxd.");
  // Only this computer's plxd says which computer a device runs on, as `noteJoined` has it.
  const answer = await local.request("access/get", {});
  if ("error" in answer) return answer.error.message;
  const open = joinedOpen.get(joinedId);
  const same = (answer.result.joinedClients ?? []).filter(
    (c) => c.thumbprint === key || c.computer === key,
  );
  const clients = new Set(same.map((c) => c.thumbprint));
  // A removed key is out for good, and with it a computer's agents, even once the user sets that
  // computer up again. So a computer's key goes only where it's also a device's.
  if (!alone || (await isDevice(key))) clients.add(key);
  const computers = new Set([
    ...(open?.computers ?? []),
    ...(alone || accountOf(accountId(key)) ? [key] : []),
    ...same.flatMap((c) => c.computer ?? []),
  ]);
  for (const computer of computers)
    if (await isThisComputer(local, computer))
      return t(
        "This is the computer you're on. Remove it from another one, or turn off Parallax Connect.",
      );
  // Trying again after a failure takes the same ones.
  if (open) Object.assign(open, { computers, removing: true });
  let failed: string | undefined;
  for (const thumbprint of clients) {
    const answers = await Promise.all(
      accessHosts().map(async ([hostId, host]) => ({
        hostId,
        answer: await host.request("access/remove", { thumbprint }),
      })),
    );
    const here = answers.find((each) => each.hostId === "local")?.answer;
    if (here && "error" in here) failed = here.error.message;
  }
  for (const computer of computers) {
    failed = (await cutOff(computer)) ?? failed;
    failed = (await leaveRelay(computer)) ?? failed;
    dropComputer(computer);
  }
  if (failed) return failed;
  const quiet = await whoseWordIsMissing(joinedId);
  const left = joinedOpen.get(joinedId);
  if (!left?.hosts.size) closeJoined([joinedId]);
  showJoined(() => delete left?.removing);
  const named = new Set([...(left?.hosts.keys() ?? [])].map(relayOf));
  const unheard = quiet.filter((id) => !named.has(id)).map((id) => hostLabel(accountId(id)));
  return { unheard: [...new Set(unheard)] };
}

/**
 * Reads again who each computer lets in, for `noteJoined`. Resolves to the relay ids of the account's
 * computers that didn't say `id` is out, those not heard from since the app started included.
 */
async function whoseWordIsMissing(id: string): Promise<string[]> {
  const out = new Set<string | undefined>();
  const look = async ([hostId, host]: [string, Connection]) => {
    const answer = await host.request("access/get", {});
    if ("error" in answer) return;
    await noteJoined(hostId, answer.result);
    if (!letIn(answer.result).includes(id)) out.add(relayOf(hostId));
  };
  // This computer's first, which the others' are held against.
  const hosts = accessHosts();
  for (const each of hosts) if (each[0] === "local") await look(each);
  await Promise.all(hosts.filter(([hostId]) => hostId !== "local").map(look));
  return savedAccounts().flatMap(({ hostId }) => (out.has(hostId) ? [] : [hostId]));
}

/** Whether a computer this app reaches lets a device with key `key` in, as far as one is believed. */
async function isDevice(key: string): Promise<boolean> {
  const lists = await Promise.all(
    accessHosts().map(async ([hostId, host]) => {
      const answer = (await believes(hostId)) && (await host.request("access/get", {}));
      return !!answer && "result" in answer && letIn(answer.result).includes(key);
    }),
  );
  return lists.includes(true);
}

/**
 * Keeps one `access/get {after}` waiting on connected host `hostId` (0091), which answers when
 * who may sign in there changes, so a new device's request shows here at once.
 */
function watchAccess(hostId: string): void {
  const host = connections.get(hostId);
  if (
    !host ||
    host.state.status !== "connected" ||
    !host.state.capabilities["accountAccess"] ||
    watchedAccess.get(hostId) === host
  )
    return;
  watchedAccess.set(hostId, host);
  void (async () => {
    let after: number | undefined;
    while (connections.get(hostId) === host && host.state.status === "connected") {
      const params = after === undefined ? {} : { after };
      const answer = await host.request("access/get", params, ACCESS_WAIT_MS);
      // Only a wait that ran out is asked again; anything else ends with the connection.
      if ("error" in answer) {
        if (answer.error.code === ErrorCodes.RequestCancelled) continue;
        break;
      }
      after = answer.result.version;
      showRequest(hostId, answer.result);
      void readKeyStanding(hostId, answer.result);
      void noteJoined(hostId, answer.result);
      if (hostId === "local") {
        noteTrust(answer.result);
        if (answer.result.proven === false) void proveHere();
      }
      // Another of the user's computers vouched for one waiting on its code, as the computer it
      // just joined does (`syncAccess`), so it signs in with no code asked for.
      for (const vouched of [
        ...answer.result.approvedHosts,
        ...(answer.result.allowedHosts ?? []),
        ...((hostId === "local" && answer.result.joinedHosts) || []),
      ]) {
        const id = accountId(vouched);
        // This app's own save for an Allow isn't another computer vouching.
        if (allowing.has(id)) continue;
        const step = accountAccess.get(id)?.step;
        const waits = step === "needsCode" || step === "compare" || step === "confirm";
        if (!waits && step !== "finishSignIn") continue;
        endCompare(id);
        setAccess(id, undefined);
        void beginAccess(id);
      }
      if (hostId === "local" && setupCodeShown && answer.result.setupApproved) {
        setupCodeShown = false;
        broadcast("parallax:setupApproved", answer.result.setupApproved);
        void discoverAccounts();
      }
    }
    if (watchedAccess.get(hostId) === host) watchedAccess.delete(hostId);
    showRequest(hostId, undefined);
  })();
}

/** Host `hostId`'s name, for people. */
const hostLabel = (hostId: string) =>
  hostId === "local"
    ? localName()
    : (accountOf(hostId)?.name ?? deviceOf(hostId)?.name ?? deviceOf(hostId)?.hostName ?? "");

/** Host `hostId`'s waiting request, shown once it has its code, and no other of that host's. */
function showRequest(
  hostId: string,
  { pending, unanswered }: Partial<Pick<AccessState, "pending" | "unanswered">> = {},
): void {
  const before = JSON.stringify(accessRequests());
  for (const [id, each] of prompts) {
    if (id === pending?.id) continue;
    each.hosts.delete(hostId);
    if (!each.hosts.size) prompts.delete(id);
  }
  if (pending?.code && !ownRequests.has(pending.id)) {
    const host = hostLabel(hostId);
    const shown = prompts.get(pending.id) ?? {
      prompt: {
        id: pending.id,
        name: pending.name,
        code: pending.code,
        host,
        ...(pending.hosted ? { hosted: true as const } : silentNames(unanswered)),
      },
      hosts: new Set<string>(),
    };
    shown.hosts.add(hostId);
    prompts.set(pending.id, shown);
  }
  if (JSON.stringify(accessRequests()) !== before)
    broadcast("parallax:accessRequests", accessRequests());
}

/**
 * `window.parallax.answerAccess`: allows or denies a new device's request on a computer showing
 * it. Allowing copies the device's key to the user's other computers. `readOnly` says how a web
 * browser's request is allowed (0108): absent, plxd allows it read-only. Resolves to an error for
 * people.
 */
async function answerAccess(
  id: string,
  allow: boolean,
  readOnly?: boolean,
): Promise<string | undefined> {
  const shown = prompts.get(id);
  if (!shown) return t("That request isn't waiting anymore.");
  let why = t("Parallax isn't connected to that computer.");
  for (const hostId of shown.hosts) {
    const host = connections.get(hostId);
    const answer = allow
      ? await host?.request("access/approve", {
          request: id,
          ...(readOnly !== undefined && { readOnly }),
        })
      : await host?.request("access/deny", { request: id });
    if (!answer) continue;
    if ("error" in answer) {
      why = answer.error.message;
      continue;
    }
    if (allow) void syncAccess();
    return undefined;
  }
  return allow
    ? t("Parallax couldn't allow it: {{why}}", { why })
    : t("Parallax couldn't deny it: {{why}}", { why });
}

/**
 * `window.parallax.browserLink`: the link a browser takes this computer from (0108), its relay id
 * in the fragment and no secret, or why there's none, for people.
 */
async function browserLink(): Promise<{ link: string } | string> {
  const own = await connections.get("local")?.request("relay/id", {});
  if (!own) return t("Parallax isn't connected to this computer's plxd.");
  return "error" in own ? own.error.message : { link: connectLink(own.result.hostId) };
}

/**
 * The secrets of the guest links this app made and hasn't copied yet (0108), by link id: each
 * `guest/create`'s `fragment`. Here in memory and nowhere else. No window is sent one, and none is
 * written to settings, a log, or usage data. Copying a link takes its secret out, as does closing
 * its dialog or ending it.
 */
const guestSecrets = new Map<string, string>();

/**
 * `window.parallax.shareWithGuest`: makes a guest link to thread `threadId` on `hostId`, which
 * ends the thread's last one, and keeps its secret here until `copyGuestLink`. Answers the link
 * without its secret, or why not, for people.
 */
async function shareWithGuest(
  hostId: unknown,
  threadId: unknown,
  canSuggest: boolean,
): Promise<GuestLink | string> {
  const host = typeof hostId === "string" ? connections.get(hostId) : undefined;
  if (!host || typeof threadId !== "string") return "invalid request";
  const answer = await host.request("guest/create", {
    threadId,
    ...(canSuggest && { canSuggest }),
  });
  if ("error" in answer) return answer.error.message;
  const { link, fragment } = answer.result;
  guestSecrets.set(link.id, fragment);
  return link;
}

/**
 * `window.parallax.copyGuestLink`: puts guest link `link` on the clipboard and forgets its secret.
 * Answers whether it had one: a link is copied once, and a new link replaces a lost one.
 */
async function copyGuestLink(link: unknown): Promise<boolean> {
  if (typeof link !== "string") return false;
  const fragment = guestSecrets.get(link);
  if (fragment === undefined) return false;
  guestSecrets.delete(link);
  await clipboard.writeText(guestLink(fragment));
  return true;
}

/** The ID token this app last vouched for its computer with, by the connection it did on (0116). */
const vouchedWith = new WeakMap<Connection, string>();

/**
 * Copies who may sign in between the user's computers this app reaches (0091): the approved and
 * removed keys and approved host ids of every connected one `trustedLists` takes lists from, with
 * this computer's own relay id and those Tailscale or ssh vouches for, merged into each that lacks
 * any. What joined by itself isn't copied, as each computer judges a proof for itself (0116): that
 * goes for this computer's id too, at one where this device only joined. One that added this computer
 * with Allow alone but approves this device takes the device's word for it. A computer that was offline catches up
 * the next time it connects, removed computers included: an older plxd, which would take one back
 * from an old list, forgets it again here each time (0115).
 */
const syncAccess = coalesced(async () => {
  const read = await Promise.all(
    accessHosts().map(async ([id, host]) => {
      const [state, own] = await Promise.all([
        host.request("access/get", {}),
        host.request("relay/id", {}),
      ]);
      // An account computer is who its connection pins, whatever its answer says. Only this
      // computer's plxd and Tailscale's authenticated peers say for themselves.
      return "result" in state && "result" in own
        ? { id, host, state: state.result, relayId: relayIdOf(id) ?? own.result.hostId }
        : undefined;
    }),
  );
  const known = read.filter((each) => each !== undefined);
  // This computer's plxd keeps the restrictions, so nothing is copied without it: the computer
  // that told it of one may be offline, leaving no other way to tell a restricted one.
  const own = known.find((each) => each.id === "local");
  if (!own || known.length < 2) return;
  const { sources, removals } = trustedLists(known, own, shownHosts());
  const tailnet = known.filter((each) => each.id.startsWith("tailnet:"));
  const union = unionLists(
    sources.map((each) => each.state),
    [own.relayId, ...tailnet.map((each) => each.relayId), ...sshRelayIds.values()],
    removals,
  );
  // An old removal isn't news to a computer whose user lets devices join everywhere else.
  const open = sources.every((each) => each.state.requireApproval === false);
  // One that added this computer with Allow alone, and hasn't taken its proof.
  const marksUs = ({ allowedHosts, joinedHosts, requireApproval }: AccessState) =>
    requireApproval !== undefined &&
    !joinedHosts?.includes(own.relayId) &&
    !!allowedHosts?.includes(own.relayId) &&
    !isRemoved(removals, own.relayId);
  const key = known.some((each) => each.state.joinedClients?.length || marksUs(each.state))
    ? await (ownKey ??= deviceKey())
    : undefined;
  const withoutOwn = {
    ...union,
    approvedHosts: union.approvedHosts.filter((id) => id !== own.relayId),
  };
  await Promise.all(
    known
      .filter((each) => each === own || !isRemoved(removals, each.relayId))
      .map(async ({ host, state, relayId }) => {
        const proof = account?.proof(relayId);
        // Once for each proof, or one that doesn't take it would be asked again at every change.
        const vouch =
          marksUs(state) &&
          state.approvedClients.includes(key ?? "") &&
          !!proof &&
          vouchedWith.get(host) !== proof.idToken;
        if (vouch) vouchedWith.set(host, proof.idToken);
        const keeps = keepsRemovals(host);
        const onlyJoined = state.joinedClients?.some((c) => c.thumbprint === key);
        const lists = onlyJoined ? withoutOwn : union;
        if (vouch || lacks(state, lists, keeps))
          await host.request("access/merge", {
            ...lists,
            ...(open && { requireApproval: false }),
            ...(vouch && { proof }),
          });
        if (keeps) return;
        for (const hostId of listedThoughRemoved(state, removals))
          await host.request("access/forgetHost", { hostId });
      }),
  );
});

/**
 * `window.parallax.turnOnReach`: for a `tailnet:` device the user kept on Tailscale only, registers
 * it with the relay under the signed-in account (`joinRelay`), turns on its `relay` and `remote`,
 * and asks the account for its computers, so it moves to an `account:` connection before the
 * Tailscale-only path goes (0091). Resolves to an error for people.
 */
async function turnOnReach(hostId: unknown): Promise<string | undefined> {
  const host =
    typeof hostId === "string" && hostId.startsWith("tailnet:")
      ? connections.get(hostId)
      : undefined;
  if (host?.state.status !== "connected") return t("Parallax can't reach that computer right now.");
  if (!(await account?.accessToken())) return noToken();
  await joinRelay(hostId as string);
  const answer = await host.request("host/settings/set", { relay: true, remote: true });
  if ("error" in answer)
    return t("Parallax couldn't turn it on there: {{why}}", { why: answer.error.message });
  void discoverAccounts();
  return undefined;
}

/** The key thumbprints host `host` keeps as removed; none when it can't say. */
async function removedKeys(host: Connection): Promise<Set<string>> {
  if (host.state.status !== "connected" || !host.state.capabilities["accountAccess"])
    return new Set();
  const answer = await host.request("access/get", {});
  return new Set("result" in answer ? answer.result.removedClients : []);
}

/**
 * `window.parallax.revokeDevice`: ends a device's session on this computer (`remote/revoke`).
 * A device signed in with the account then has its key removed here, which plxd does with the
 * revoke, and on every other computer this app has a session with (`access/remove`), so it gets
 * a session nowhere (0091). A computer offline now learns of it from `syncAccess` once it
 * connects. `also` cuts off the rest of what a lost computer can use here: its other `sessions`, and
 * `computer`, its relay id, which leaves the account as Remove takes it, except that every computer
 * drops it before the relay is asked, and even when the relay refuses. Answers this computer's
 * sessions, or why not, for people.
 */
async function revokeDevice(id: unknown, also: unknown): Promise<RevokedDevice | string> {
  const { sessions = [], computer }: Partial<Record<keyof RevokeAlso, unknown>> = isObject(also)
    ? also
    : {};
  if (
    typeof id !== "string" ||
    !Array.isArray(sessions) ||
    !sessions.every((s) => typeof s === "string")
  )
    return "invalid session";
  if (computer !== undefined && !isRelayId(computer)) return "invalid computer";
  const local = connections.get("local");
  if (local?.state.status !== "connected")
    return t("Parallax isn't connected to this computer's plxd.");
  if (computer !== undefined && (await isThisComputer(local, computer)))
    return t(
      "This is the computer you're on. Remove it from another one, or turn off Parallax Connect.",
    );
  const before = await removedKeys(local);
  let answer = await local.request("remote/revoke", { id });
  if ("error" in answer) return answer.error.message;
  let failed: string | undefined;
  for (const other of sessions) {
    // Revoking one ends every session of its key.
    if (!answer.result.sessions.some((s) => s.id === other)) continue;
    const next = await local.request("remote/revoke", { id: other });
    if ("error" in next) failed = next.error.message;
    else answer = next;
  }
  const removed = [...(await removedKeys(local))].filter((key) => !before.has(key));
  const others = accessHosts().filter(([hostId]) => hostId !== "local");
  await Promise.all(
    others.flatMap(([, host]) =>
      removed.map((thumbprint) => host.request("access/remove", { thumbprint })),
    ),
  );
  if (computer === undefined) return failed ?? answer.result;
  failed = (await cutOff(computer)) ?? failed;
  const stillListed = await leaveRelay(computer);
  dropComputer(computer);
  // Its agents' session here ended too.
  const left = await local.request("remote/sessions", {});
  return (
    failed ?? {
      ...("result" in left ? left.result : answer.result),
      ...(stillListed && { stillListed }),
    }
  );
}

/**
 * `window.parallax.makeDeviceReadOnly`: makes the device of this computer's session `id` read-only,
 * and copies that to the other computers this app reaches (`syncAccess`). A computer offline now
 * learns of it once it connects. Answers this computer's sessions, or why not, for people.
 */
async function makeDeviceReadOnly(id: unknown): Promise<RemoteSessionsResult | string> {
  if (typeof id !== "string") return "invalid session";
  const local = connections.get("local");
  if (local?.state.status !== "connected")
    return t("Parallax isn't connected to this computer's plxd.");
  const answer = await local.request("access/setReadOnly", { id });
  if ("error" in answer) return answer.error.message;
  void syncAccess();
  return answer.result;
}

function connection(hostId: unknown): Connection {
  const found = typeof hostId === "string" ? connections.get(hostId) : undefined;
  if (!found) throw new Error(`unknown host: ${String(hostId)}`);
  return found;
}

/** A terminal's id, which its window picks. */
const isTerminalId = (value: unknown): value is string =>
  typeof value === "string" && value.length > 0 && value.length <= 500;

/** A device stream to open: its window's id for it, a device, and what it carries (PLX-886). */
const isDeviceStreamParams = (value: unknown): value is DeviceStreamParams =>
  isObject(value) &&
  isTerminalId(value["streamId"]) &&
  typeof value["deviceId"] === "string" &&
  (value["platform"] === "ios" || value["platform"] === "android") &&
  (value["kind"] === "video" || value["kind"] === "control");

/** A thread's setup or settle script terminal's plxd id: `setup-<id>` or `settle-<id>-<8 hex>`. */
const isScriptTerminal = (value: unknown): value is string =>
  typeof value === "string" && /^(setup|settle)-[a-z0-9-]{1,48}$/.test(value);

/** A terminal's width or height, in character cells. */
const isSize = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 1000;

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function invalid(code: number, message: string): RpcResponse<never> {
  return { error: { code, message } };
}

/** Sends a subscription's or watch's message to its window, counted in `ipcStats`. */
function forward(sender: WebContents, key: string, message: unknown): void {
  if (sender.isDestroyed()) return;
  if (ipcStats) {
    ipcStats.messages += 1;
    ipcStats.bytes += Buffer.byteLength(JSON.stringify(message));
  }
  sender.send("parallax:subscription", key, message);
}

/** A window's subscriptions, ended when it closes or reloads, since its listeners are gone. */
const windowSubscriptions = (sender: WebContents) =>
  perWindow(subscriptions, sender, (own) => {
    for (const unsubscribe of own.values()) unsubscribe();
    own.clear();
  });
