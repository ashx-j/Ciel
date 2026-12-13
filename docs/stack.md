# Stack

## Decided

| Area                | Choice                                                  | Reason                                                                                                                                              |
| ------------------- | ------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server language     | TypeScript                                              | The copied orchestrator is TypeScript.                                                                                                              |
| Server framework    | Effect 4                                                | 349 of the orchestrator's 462 files import Effect. Replacing it means rewriting the orchestrator.                                                   |
| Server runtime      | Node                                                    | The orchestrator uses `node:sqlite` and `@effect/platform-node`.                                                                                    |
| Database            | SQLite                                                  | The orchestrator stores events and projections in SQLite.                                                                                           |
| Desktop shell       | Electron                                                | Same Chromium on every OS, and T3 Code's desktop app is a direct reference for SSH environments and local server management.                        |
| UI framework        | React 19                                                | Agents write it reliably, the React Compiler removes most manual memoization, and logic can be shared with a React Native mobile app later.         |
| Desktop data layer  | T3 Code's `packages/client-runtime` and wire protocol   | The first screen runs on a working connection and state sync.                                                                                       |
| Desktop app         | T3 Code's `apps/desktop` and `apps/web`                 | Ash starts the UI from T3's real desktop app (`docs/vision.md`). The web UI runs in the desktop app; its Vite dev server is a dev tool.             |
| UI translations     | General Translation (`gt-react`), local catalogs only   | Copied with the UI. `gt generate` runs offline; never call `gt translate`, which sends strings to General Translation's service.                    |
| First desktop OS    | Windows                                                 | The desktop app is used on Windows first. Linux and macOS follow.                                                                                   |
| Machine connections | SSH and direct websocket                                | No hosted service to run.                                                                                                                           |
| Releases            | GitHub Releases of `ashx-j/Ciel`, built on the machines | No build runs in GitHub Actions: the PC builds the Windows installer and a Linux machine the server. `docs/releasing.md`.                           |
| Package manager     | pnpm workspaces                                         | Same as T3 Code, so the copied packages resolve without changes.                                                                                    |
| Build, lint, format | vite-plus (`vp`)                                        | Same as T3 Code.                                                                                                                                    |
| Tests               | Vitest through `vp test`                                | The copied tests run unchanged.                                                                                                                     |
| Type check          | `effect-tsgo`                                           | Same as T3 Code.                                                                                                                                    |

Exact versions come from T3 Code at the pin in `docs/orchestrator.md`. At the pin the catalog has `effect` 4.1.5 and `vite-plus` 1.8.0, and the root `package.json` pins Node 26.13.1. Use that version. The server's own `package.json` accepts `^22.16 || ^23.11 || >=24.10`, but the preview recorder calls `Uint8Array.fromBase64`, which Node 24 does not have.

`apps/server/.node-version` repeats the pin, because vite-plus reads the nearest declaration and the server's range would otherwise pick the newest Node. Change both together.

vite-plus applies these pins only in managed mode, its default. In system-first mode (`vp env off`) it runs the system Node in every folder, and the server tests that need Node 26 fail. `vp env on node` turns managed mode back on. Where that is not possible, run commands as `vp env exec --node 26.13.1 <command>`.

The server must run on Windows and Linux from the start. The desktop app runs on Windows first, and the servers it connects to run on Linux.

## Constraints

- Electron costs the same memory as T3 Code's shell. Savings have to come from the UI code and the server.
- Avoid `any`. Prefer inferred types so a change in one place does not force edits everywhere.
