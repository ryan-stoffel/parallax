---
title: Build from source
description: What you need to build plxd and the app, how to run them in development, and how to run the tests.
sources: [README.md, rust-toolchain.toml, apps/desktop/package.json, apps/desktop/.node-version, apps/desktop/src/main/plxd.ts, apps/desktop/preview/README.md, apps/mobile/package.json, daemon/README.md, scripts/ci/check-rust, scripts/ci/README.md, relay/README.md]
---

You only need this to change Parallax, or to run a version you built yourself. Otherwise [install it](/docs/start/install).

## What you need

| Tool | Version | Notes |
| --- | --- | --- |
| git | Any recent one | |
| Rust | 1.98.1 | With [rustup](https://rustup.rs), `cargo` gets the version that `rust-toolchain.toml` names |
| A C compiler | | On Linux, such as Debian's `build-essential`. On Windows, the Visual Studio C++ build tools |
| Node.js | 24 | |
| pnpm | 11.10.0 | Run `corepack enable` once, and run `pnpm` inside a package's folder. It then uses the right version |

## Build and run

1. Get the code:

   ```sh
   git clone https://github.com/ryan-stoffel/parallax.git
   cd parallax
   ```
2. Build `plxd`:

   ```sh
   cargo build -p plxd
   ```
3. Start the app:

   ```sh
   cd apps/desktop
   pnpm install
   pnpm dev
   ```

The app runs the `plxd` you built in `target/debug`. Set `PLXD_PATH` to use another.

> [!WARNING]
> A version you build uses the same data folder as the Parallax you installed. To keep its threads apart, set `PLXD_DATA_DIR` to another folder first. The app's own data, such as its window and settings, is still shared.

For a faster `plxd`, build it with `cargo build --release -p plxd`. It ends up in `target/release`.

## See the interface without plxd

The app's interface can run in a browser with made-up data:

```sh
cd apps/desktop
pnpm exec vp dev -c preview/vite.config.ts
```

Then open `http://localhost:5199/`.

## Run the checks

| Part | Folder | Command |
| --- | --- | --- |
| `plxd` | The repository's root | `scripts/ci/check-rust` checks the format, lints and tests, as the project's own checks do |
| Desktop app | `apps/desktop` | `pnpm check`, `pnpm test` and `pnpm build` |
| Phone app | `apps/mobile` | `pnpm check` and `pnpm test` |
| Relay | `relay` | `pnpm check` and `pnpm test` |

[Build the phone app](/docs/phone-and-browser/install-phone) has its own page.
