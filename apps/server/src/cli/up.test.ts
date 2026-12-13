import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as NetService from "@t3tools/shared/Net";
import { symlinksSupported } from "@t3tools/shared/testing/symlinks";
import * as Cause from "effect/Cause";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Terminal from "effect/Terminal";
import * as TestConsole from "effect/testing/TestConsole";
import { Command } from "effect/cli";
import { afterEach, vi } from "vite-plus/test";

import packageJson from "../../package.json" with { type: "json" };
import { UpdateChannelConfigured } from "../ciel/updateChannel.ts";
import * as BootService from "../cloud/bootService.ts";
import { upsertServiceEnv } from "./service.ts";
import { planRoutes, statusCommand, upCommand } from "./up.ts";

const none = Option.none<boolean>();
const windowsHost = HostProcess.Platform.defaultValue() === "win32";

it.each([
  {
    label: "a new machine asks",
    setup: { lan: false },
    flags: { lan: none },
    expected: { routes: { lan: false }, ask: ["lan"] },
  },
  {
    label: "a rerun starts from the current setup",
    setup: { lan: true },
    flags: { lan: none },
    expected: { routes: { lan: true }, ask: ["lan"] },
  },
  {
    label: "a route flag turns on only that route and asks nothing",
    setup: { lan: false },
    flags: { lan: Option.some(true) },
    expected: { routes: { lan: true }, ask: [] },
  },
  {
    label: "a route flag turns a route off and asks nothing",
    setup: { lan: true },
    flags: { lan: Option.some(false) },
    expected: { routes: { lan: false }, ask: [] },
  },
])("$label", ({ setup, flags, expected }) => {
  expect(planRoutes(setup, flags)).toEqual(expected);
});

const SERVICE = {
  supported: true,
  installed: true,
  current: true,
  unitPath: "/home/me/.config/systemd/user/ciel.service",
  logPath: "/home/me/.t3/userdata/logs/boot-service.log",
} as const;

// Prompts run only when both streams are terminals.
const asTerminal = Effect.acquireRelease(
  Effect.sync(() =>
    [process.stdin, process.stdout].map((stream) => {
      const descriptor = Object.getOwnPropertyDescriptor(stream, "isTTY");
      Object.defineProperty(stream, "isTTY", { configurable: true, value: true });
      return { stream, descriptor };
    }),
  ),
  (saved) =>
    Effect.sync(() => {
      for (const { stream, descriptor } of saved) {
        if (descriptor === undefined) Reflect.deleteProperty(stream, "isTTY");
        else Object.defineProperty(stream, "isTTY", descriptor);
      }
    }),
);

const answering = (text: string) =>
  Terminal.make({
    columns: Effect.succeed(80),
    rows: Effect.succeed(24),
    size: Queue.unbounded<Terminal.Size, Cause.Done>(),
    readInput: Effect.gen(function* () {
      const input = yield* Queue.unbounded<Terminal.UserInput, Cause.Done>();
      yield* Queue.offer(input, {
        input: Option.some(text),
        key: { name: text, ctrl: false, meta: false, shift: false },
      });
      return input;
    }),
    readLine: Effect.succeed(text),
    display: () => Effect.void,
  });

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, NetService.layer))(
  "ciel up",
  (it) => {
    afterEach(() => vi.restoreAllMocks());

    it.effect.each<{
      readonly label: string;
      readonly installed: boolean;
      readonly status?: Partial<BootService.BootServiceStatus>;
      readonly installFails?: boolean;
      /** The build's release channel. Cases without it have one, so install can succeed. */
      readonly releaseChannel?: false;
      readonly restartFails?: boolean;
      readonly fails?: boolean;
      readonly reportStatus?: boolean;
      /** Runs as if in a terminal, answering each question with this text. */
      readonly answer?: string;
      /** Lines the run prints, with `<baseDir>` standing for the test's home. */
      readonly prints?: ReadonlyArray<string>;
      readonly omits?: string;
      readonly json?: object;
      readonly env: string;
      readonly args: ReadonlyArray<string>;
      readonly installs: number;
      readonly restarts: number;
      readonly envAfter: string;
    }>([
      {
        label: "nothing changed",
        installed: true,
        env: "CIEL_LAN=false\n",
        args: ["--no-lan"],
        installs: 0,
        restarts: 0,
        envAfter: "CIEL_LAN=false\n",
      },
      {
        label: "the local network opens",
        prints: ["Run `ciel pair --base-dir <baseDir>`."],
        installed: true,
        env: "CIEL_LAN=false\n",
        args: ["--lan"],
        installs: 0,
        restarts: 1,
        envAfter: "CIEL_LAN=true\n",
      },
      {
        label: "a new service starts with its settings",
        installed: false,
        env: "",
        args: ["--lan"],
        installs: 1,
        restarts: 0,
        envAfter: "CIEL_LAN=true\n",
      },
      {
        label: "a new service with no release channel runs in the foreground",
        prints: [
          "This build has no release channel, so the service cannot be installed yet. Keep this command running:",
          "serve --base-dir <baseDir> --lan",
          "The LAN choice was not saved",
        ],
        installed: false,
        releaseChannel: false,
        env: "",
        args: ["--lan"],
        installs: 0,
        restarts: 0,
        envAfter: "",
      },
      {
        label: "a route turns off with no service to run",
        prints: ["Run `ciel --base-dir <baseDir>` to use Ciel here."],
        installed: false,
        env: "CIEL_LAN=true\n",
        args: ["--no-lan"],
        installs: 0,
        restarts: 0,
        envAfter: "CIEL_LAN=false\n",
      },
      {
        label: "a stopped newer service starts as it is",
        installed: true,
        status: { current: false, installedVersion: "999.0.0", problems: ["service-stopped"] },
        env: "CIEL_LAN=false\n",
        args: ["--yes"],
        installs: 0,
        restarts: 1,
        envAfter: "CIEL_LAN=false\n",
      },
      {
        label: "a failed update keeps service.env matching the old service",
        // The old service still runs, so no foreground server is offered.
        prints: ["Fix that, then run `ciel up --base-dir <baseDir>` again."],
        installed: true,
        status: { current: false },
        installFails: true,
        env: "",
        args: ["--no-lan"],
        installs: 0,
        restarts: 0,
        envAfter: "",
      },
      {
        label: "a failed restart puts service.env back and restarts on it",
        installed: true,
        restartFails: true,
        env: "CIEL_LAN=false\n",
        args: ["--lan"],
        installs: 0,
        restarts: 2,
        envAfter: "CIEL_LAN=false\n",
      },
      {
        label: "declining an update changes nothing",
        installed: true,
        status: { current: false },
        answer: "n",
        env: "CIEL_LAN=false\n",
        args: ["--lan"],
        installs: 0,
        restarts: 0,
        envAfter: "CIEL_LAN=false\n",
      },
      {
        label: "a service for another home is refused without a restart",
        installed: true,
        status: { current: false, otherBaseDir: "/srv/t3 home" },
        fails: true,
        answer: "y",
        env: "CIEL_LAN=false\n",
        args: ["--lan"],
        installs: 0,
        restarts: 0,
        envAfter: "CIEL_LAN=false\n",
      },
      {
        label: "another home's service supplies no local network default",
        installed: true,
        status: { current: false, otherBaseDir: "/srv/t3 home" },
        reportStatus: true,
        json: {
          service: { otherBaseDir: "/srv/t3 home" },
          lan: { enabled: false, inheritedDefault: false },
        },
        env: "",
        args: ["--json"],
        installs: 0,
        restarts: 0,
        envAfter: "",
      },
      {
        label: "status hints keep the caller's --base-dir",
        installed: true,
        reportStatus: true,
        prints: [
          "Turn it off: `ciel up --base-dir <baseDir> --no-lan`.",
          "Change access: `ciel up --base-dir <baseDir>`.",
        ],
        env: "",
        args: [],
        installs: 0,
        restarts: 0,
        envAfter: "",
      },
      {
        label: "a host override gets no --no-lan hint it would ignore",
        installed: true,
        reportStatus: true,
        prints: ["overridden · CIEL_HOST=0.0.0.0"],
        omits: "--no-lan",
        env: "CIEL_HOST=0.0.0.0\n",
        args: [],
        installs: 0,
        restarts: 0,
        envAfter: "CIEL_HOST=0.0.0.0\n",
      },
      {
        label: "no service manager still records the choice",
        installed: false,
        status: { supported: false },
        env: "",
        args: ["--lan"],
        installs: 0,
        restarts: 0,
        envAfter: "CIEL_LAN=true\n",
      },
      {
        label: "the old default is kept",
        installed: true,
        env: "",
        args: ["--yes"],
        installs: 0,
        restarts: 0,
        envAfter: "CIEL_LAN=true\n",
      },
    ])("keeps service changes and access settings consistent: $label", (input, ctx) =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-up-test-" });
        yield* fs.writeFileString(`${baseDir}/service.env`, input.env);
        // Hints name the `ciel` on PATH, as on a host where it links to this build's entry.
        const bin = yield* fs.makeTempDirectoryScoped({ prefix: "t3-up-test-bin-" });
        const entry = `${bin}/bin.mjs`;
        yield* fs.writeFileString(entry, "", { mode: 0o755 });
        // Windows quotes a hint's words for PowerShell, which the hint lines below do not expect.
        if (windowsHost && input.prints?.some((line) => line.includes("<baseDir>")))
          return ctx.skip();
        // Only hints read the link, so Windows, which skips them above, may refuse it.
        if (symlinksSupported) yield* fs.symlink(entry, `${bin}/ciel`);
        let installs = 0;
        let restarts = 0;
        const status = {
          ...SERVICE,
          installed: input.installed,
          current: input.installed,
          ...input.status,
        };
        vi.spyOn(BootService, "layer").mockReturnValue(
          Layer.succeed(
            BootService.BootService,
            BootService.BootService.of({
              status: Effect.succeed(status),
              withStopped: (operation) => operation,
              restart: Effect.sync(() => restarts++).pipe(
                Effect.andThen(
                  input.restartFails === true
                    ? Effect.fail(new BootService.BootServiceCommandError({ step: "restart" }))
                    : Effect.succeed("restarted" as const),
                ),
              ),
              install: () =>
                // The real install refuses first without a release channel.
                input.releaseChannel === false
                  ? Effect.fail(new BootService.BootServiceNoReleaseChannelError())
                  : status.otherBaseDir !== undefined
                    ? Effect.fail(
                        new BootService.BootServiceOtherBaseDirError({
                          installedBaseDir: status.otherBaseDir,
                          baseDir,
                        }),
                      )
                    : input.installFails === true
                      ? Effect.fail(
                          new BootService.BootServicePrerequisiteError({
                            problem: "linger-disabled",
                          }),
                        )
                      : Effect.sync(() => {
                          installs++;
                          return {
                            program: ["t3"],
                            baseDir,
                            unitPath: status.unitPath,
                            logPath: status.logPath,
                          };
                        }),
              uninstall: Effect.succeed(false),
            }),
          ),
        );

        if (input.answer !== undefined) yield* asTerminal;
        const run = input.reportStatus
          ? Command.runWith(statusCommand, { version: packageJson.version })
          : Command.runWith(upCommand, { version: packageJson.version });
        const { exit, lines } = yield* run(["--base-dir", baseDir, ...input.args]).pipe(
          Effect.provideService(HostProcess.Environment, { PATH: bin }),
          Effect.provideService(UpdateChannelConfigured, input.releaseChannel ?? true),
          Effect.provideService(HostProcess.Arguments, [process.execPath, entry]),
          input.answer === undefined
            ? (effect) => effect
            : Effect.provideService(Terminal.Terminal, answering(input.answer)),
          Effect.exit,
          Effect.flatMap((exit) =>
            Effect.map(TestConsole.logLines, (lines) => ({ exit, lines: lines.map(String) })),
          ),
          Effect.provide(
            Layer.mergeAll(
              ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
              Layer.fresh(TestConsole.layer),
            ),
          ),
        );
        for (const line of input.prints ?? []) {
          expect(lines.join("\n")).toContain(line.replace("<baseDir>", baseDir));
        }
        if (input.omits !== undefined) {
          expect(lines.join("\n")).not.toContain(input.omits);
        }
        if (input.json !== undefined) {
          expect(JSON.parse(lines.join("\n"))).toMatchObject(input.json);
        }
        expect(exit._tag).toBe(
          input.restartFails === true || input.fails === true ? "Failure" : "Success",
        );
        expect({ installs, restarts }).toEqual({
          installs: input.installs,
          restarts: input.restarts,
        });
        expect(yield* fs.readFileString(`${baseDir}/service.env`)).toBe(input.envAfter);
      }),
    );
  },
);

it("rewrites only the named service.env keys and keeps the user's lines", () => {
  const before = ["# my settings", "CIEL_PORT=4000", "export CIEL_LAN=0", "CIEL_LAN=1", ""];
  expect(upsertServiceEnv(before.join("\n"), { CIEL_LAN: "true", CIEL_HOST: undefined })).toBe(
    ["# my settings", "CIEL_PORT=4000", "CIEL_LAN=true", ""].join("\n"),
  );
  expect(upsertServiceEnv("", { CIEL_LAN: "false" })).toBe("CIEL_LAN=false\n");
  expect(
    upsertServiceEnv('CIEL_LAN="a\nb"\nCUSTOM="x\nCIEL_LAN=y"\nCIEL_LAN=true\n', {
      CIEL_LAN: "false",
    }),
  ).toBe('CIEL_LAN=false\nCUSTOM="x\nCIEL_LAN=y"\n');
  expect(
    upsertServiceEnv('CIEL_LAN=\u00a0"unused\nCUSTOM=keep\nEND="\nCIEL_LAN=true\n', {
      CIEL_LAN: "false",
    }),
  ).toBe('CIEL_LAN=false\nCUSTOM=keep\nEND="\n');
  const long = `CUSTOM="${"\n".repeat(130_000)}"\n`;
  expect(upsertServiceEnv(`${long}CIEL_LAN=true\n`, { CIEL_LAN: "false" })).toBe(
    `${long}CIEL_LAN=false\n`,
  );
});
