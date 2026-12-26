# 0040: Providers are instances a host keeps, and any ACP agent can run a thread

- Status: accepted; extends [0004](0004-subscription-providers.md) (which agents run threads) and [0012](0012-account-routing.md) (a subscription `AccountChoice` names an instance), and generalizes [0036](0036-cursor-threads.md)'s ACP driver; [0053](0053-cursor-sdk.md) supersedes its Cursor parts and [0055](0055-opencode-http.md) its OpenCode row
- Date: 2026-10-03
- Issue: PLX-366

## Context

Threads ran on three fixed backends: Claude Code, Codex, and Cursor Agent over `agent acp`. Ryan asked for many more: Antigravity, OpenCode 1.x and 2.x, Pi 1.0 and older Pi, Grok, Hermes Agent on Nous Portal, Ollama Cloud, OpenRouter, local models, and the agents in the ACP registry (Amp, goose, Kiro, Cline, Devin, and the rest). He wanted them managed the way T3 Code manages them: a provider is added with a + button, named, and configured with its binary, home folder, launch arguments, environment, and models.

Desk research and local runs on 2026-10-03 found:

- Most of these agents speak the Agent Client Protocol: `opencode acp` (1.18.34 and 2.0.22), `hermes acp` (0.21.5), `grok agent stdio` (Grok Build), `goose acp`, `kiro-cli acp`, `devin acp`, `npx cline --acp`, and the 41 entries of the ACP registry (`https://cdn.agentclientprotocol.com/registry/v1/latest/registry.json`).
- Pi 1.0 has no ACP; the `pi-acp` adapter runs `pi --mode rpc`. `pi-acp@0.0.34` needs Pi 0.81 or later; `pi-acp@0.0.27` runs Pi 0.73.
- The `agy` CLI has no ACP, and Antigravity's FAQ bars third-party software from a personal account. Google's own ACP server, `antigravity-acp` in the registry, is the path it publishes for other apps.
- Ollama Cloud, OpenRouter, llama.cpp's `llama-server`, LM Studio, and local Ollama all serve Anthropic's Messages API. Claude Code 2.1.288 ran a tool loop against `llama-server` with `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN`, and reported `apiKeySource` `none`, as for a login.
- Grok Build is not part of Cursor: Cursor's staff said on 2026-09-10 that they are separate products, though Grok models also run in Cursor.
- Agents differ in how they take a model (`session/set_config_option` for a `model` config option, `session/set_model`, or a flag), a mode (a `mode` config option or `session/set_mode`), and sign-in (a `terminal` auth method, an `agent` method the client calls `authenticate` for, or neither).

## Decision

### Instances

- A host keeps its provider instances in `providers.json` in plxd's data folder: an id, a kind, a name, whether it's enabled, a program, a home folder, arguments, environment variables, and models the user added. A variable marked secret, such as an API key, is kept in the host's keychain as one JSON object per instance, never in the file, and never sent back.
- A host lists only the instances its user added, so the list holds what they use. Its first run adds the built-in agents, `claude`, `codex`, and `cursor`, whose CLI is installed; any instance, built-in or not, can be removed, and stays removed. Any number may be added, including a second instance of a kind, such as a Codex with its own `CODEX_HOME`.
- `providers/list`, `providers/save`, and `providers/remove`, behind the `providers` capability, manage them. `providers/list` reports each instance's install, version, sign-in, models, the permissions and efforts it maps, and the command that signs it in, from a 30 s cache. Amended 2026-12-24 (PLX-1847): only for an instance that's on. One that's off keeps its last answer until a list with `refresh` (see Probing).
- Every enabled instance is a backend in the routing registry under its id, so `AccountChoice::Subscription { backend: <id> }` starts a thread on it. A built-in instance with no settings runs the backend plxd registers at startup. Key accounts always run those startup backends, so turning off or customizing the Claude Code or Codex instance changes only its subscription.
- Secrets are read from the keychain only when a run starts, never at startup, in a list, for the `/` menu, or while the instances are locked, since macOS may wait on the user to allow plxd in. A worker is checked by the CLI an instance runs, whatever its name (0013).

### Kinds

| Kind | Runs | Model | Plan | Bypass | Sign-in |
| --- | --- | --- | --- | --- | --- |
| Claude Code, Ollama Cloud, OpenRouter, local model | Claude Code (0034), with the instance's variables | `--model` | Claude Code's | Claude Code's | `claude auth login`, or the service's API key |
| Codex | `codex app-server` (0035), with the instance's `CODEX_HOME`, arguments after `app-server`, and variables | Codex's | none | Codex's | `codex login` |
| Cursor | `agent [--model] [--force] acp` (0036) | `--model` | `plan` mode | `--force` | `agent login` |
| OpenCode, whose Version picks 1.x (`opencode`) or 2.x (`opencode2`) | `opencode acp` | `model` config option | `plan` mode option, back to `build` | none | `opencode auth login` |
| Pi, whose Version picks 1.0 or 0.x | `npx -y pi-acp@0.0.34`, or `@0.0.27` with `PI_ACP_PI_COMMAND` naming Pi 0.73 | `model` config option or `session/set_model` | none | none | `pi`, then `/login` |
| Grok Build | `grok [--model] [--always-approve] agent stdio` | `--model` | none | `--always-approve` | `grok login` |
| Hermes Agent | `hermes acp`; Manual is its `default` mode, Edit `accept_edits`, Bypass `dont_ask` | `session/set_model` | none | `dont_ask` | `hermes setup --portal` |
| Antigravity | Google's `agy_acp_server.par`, with `ANTIGRAVITY_HARNESS_PATH` beside it and `GEMINI_HOME` as its home | ACP | none | none | its `authenticate` |
| ACP | the program and arguments the user or the registry gives | ACP | none | none | its `authMethods` |

- **ACP agents** share one backend, the Cursor driver of 0036 made generic: what differs is described per kind (program, arguments, a model flag, a bypass flag, a mode per permission, the mode a built plan returns to, and inherited variables to drop). A model goes as a `model` config option when the session lists one, else `session/set_model`; a mode as a `mode` config option, else `session/set_mode`. A permission's mode the agent refuses fails the run, so a thread started in Plan never edits in another mode; a refused model is a notice. A tool call an agent leaves open when its turn ends is closed as failed, since Hermes Agent leaves a denied edit's call open. ACP threads keep 0036's rules: threads only, the agent's own sign-in only, and never a plxd key account. A turn's tokens are the `usage` on its `session/prompt` answer, which OpenCode sends and Cursor doesn't.
- **Model services run through Claude Code.** An Ollama Cloud, OpenRouter, or local model instance is Claude Code with `ANTHROPIC_BASE_URL` and the service's key as `ANTHROPIC_AUTH_TOKEN`, which Ollama Cloud requires as a bearer token. Its runs also get the thread's model behind every alias, for background tasks, and for subagents (`ANTHROPIC_DEFAULT_*_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`), unless the instance sets them, and `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST=1`, so the user's settings can't send them elsewhere. Models are listed from the service's `/v1/models` with `curl`, so plxd needs no HTTP client.
- **Sign-in.** A kind with a login command runs it in the app's sign-in terminal. Another ACP agent's comes from its `initialize` answer: a `terminal` method's arguments after the agent's own command, or else `plxd acp-login --method <id> -- <command>`, which sends `initialize` and `authenticate` and waits for the agent's own browser flow. Its variables, none secret, come as `loginEnv` for the app to set. plxd's `initialize` says it can run terminal sign-ins (`auth.terminal`).
- **Probing.** An ACP agent is probed by starting it with a browser that opens nothing and without its secrets, sending `initialize` and `session/new` in the user's home folder, and reading its sign-in methods, version, whether the session opened, and its models; it is killed once it answers, or after 20 s. The app shares one list per host, refreshes on reconnect, focus, and once per minute while visible, and ignores superseded list responses after settings writes (PLX-1221). Amended 2026-12-24 (PLX-1847): those lists probe only the instances that are on, once their answer is over 30 s old. No thread runs on one that's off, and probing it can start its whole agent, so it is probed once if it never was, then only by a list with `refresh`, which probes every instance. Settings > Providers on the desktop and the phone, the settings in `plxd tui`, and onboarding's first list ask with `refresh`, so they show an off instance's current version, account, and sign-in. Turning an instance on puts it back on the 30 s, and changing its settings drops its last answer. Claude initialization and Codex app-server `model/list` discover their current models without a model call. Discovered availability and names take precedence over the built-in compatibility catalog, which supplies optional context/fast metadata and remains a fallback when a CLI cannot list models. Release dates mark models New for a week. When upstream omits them, the device persists first discovery instead, seeding shipped models as existing so upgrading does not mark every model New.

### Cursor, OpenCode, and Grok

- **Cursor runs through the SDK** since [0053](0053-cursor-sdk.md). This record had left it on `agent acp`: `@cursor/sdk` 1.0.35 needed a browser login that mints a key, ran tools with no approval callback, was a Node library, and had no Windows arm64 build. 0053 takes that path anyway, as a sidecar, with the login stored in plxd's data folder.
- **OpenCode 1.x runs through its HTTP server** since [0055](0055-opencode-http.md), at a URL the user gives or one `opencode serve` per run, since `opencode acp` can't use a server the user runs. OpenCode 2 (`opencode2`) stays on `opencode2 acp`.
- **Grok** runs two ways: Grok models through Cursor, and Grok Build as its own provider for a SuperGrok or X Premium+ login.

### The app

Settings > Providers lists a host's instances with an enable switch, laid out like T3 Code's, and its + opens an Add provider dialog: a provider, then a name and id, then the program, home, arguments, and environment. The dialog's cards are the providers that aren't ACP registry agents (Claude Code, Codex, Cursor, Pi, OpenCode, Hermes Agent, and the model services); every ACP agent comes from the ACP registry, which the app's main process fetches, or is entered by hand. A registry agent plxd tunes (OpenCode, Pi, Grok Build, Antigravity, Cursor) is added as its kind, the rest as `acp` with the registry's command. An instance's page edits the same settings and lists its models: favorites, visibility, and order are kept on the device, and models the user adds are kept on the host. An instance that lists no models offers "Default model", which sends none. The model picker offers every enabled instance's visible models, and a thread starts on the instance its model belongs to. A plxd without `providers` keeps the three fixed providers.

## Consequences

- An instance can run anything its agent can on the host as the user, as 0034, 0035, and 0036 record for their agents.
- Every agent's terms are the user's to accept. Parallax runs each vendor's own agent with the user's own sign-in, as 0004 decided; Antigravity runs only on Google's server for third-party clients.
- A model service's quality depends on the model: Anthropic doesn't support Claude Code with other models, and OpenRouter guarantees only Anthropic's own.
- Probing an ACP agent opens a session in some agents' history.
- ACP agents that put no `usage` on a turn's answer, such as Cursor, show no tokens on the Usage page.
- Registry agents distributed as binaries must be installed on the host by the user; the app doesn't download them yet.
