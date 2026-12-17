import type { ServerProviderSkill, ServerProviderSlashCommand } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { providerProbeEnvironment } from "@t3tools/provider-core/server/snapshotProbe";
import type { CielrRoute } from "../routes.ts";
import type { CielrSettings } from "../settings.ts";
import { cielrEnvironment, resolveCielrBinary, runCielrCommand } from "./binary.ts";

const CIELR_SKILLS_TIMEOUT_MS = 4_000;

const CielrSkillsDocument = Schema.Struct({
  skills: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.optional(Schema.String),
      path: Schema.String,
    }),
  ),
  commands: Schema.Array(
    Schema.Struct({ name: Schema.String, description: Schema.optional(Schema.String) }),
  ),
});
const decodeSkillsDocument = Schema.decodeUnknownOption(Schema.fromJsonString(CielrSkillsDocument));

export class CielrSkillsError extends Schema.TaggedError<CielrSkillsError>()("CielrSkillsError", {
  stage: Schema.Literals(["spawn", "timeout", "exit", "decode"]),
  cwd: Schema.String,
  exitCode: Schema.optional(Schema.Number),
  cause: Schema.optional(Schema.Defect()),
}) {
  override get message(): string {
    const exitCode = this.exitCode === undefined ? "" : ` with exit code ${this.exitCode}`;
    return `\`cielr skills --json\` failed during ${this.stage} for '${this.cwd}'${exitCode}.`;
  }
}

/** Maps `cielr skills --json` output to the composer's skills and commands. Pure, for tests. */
export function cielrWorkspaceCatalog(stdout: string):
  | {
      readonly skills: ReadonlyArray<ServerProviderSkill>;
      readonly slashCommands: ReadonlyArray<ServerProviderSlashCommand>;
    }
  | undefined {
  return Option.match(decodeSkillsDocument(stdout), {
    onNone: () => undefined,
    onSome: (document) => {
      const skills = new Map<string, ServerProviderSkill>();
      for (const skill of document.skills) {
        const name = skill.name.trim();
        const path = skill.path.trim();
        const description = skill.description?.trim();
        if (!name || !path) continue;
        skills.set(name, { name, path, enabled: true, ...(description ? { description } : {}) });
      }
      const commands = new Map<string, ServerProviderSlashCommand>();
      for (const command of document.commands) {
        const name = command.name.trim();
        const description = command.description?.trim();
        if (!name) continue;
        commands.set(name, { name, ...(description ? { description } : {}) });
      }
      return {
        skills: [...skills.values()].toSorted((left, right) => left.name.localeCompare(right.name)),
        slashCommands: [...commands.values()],
      };
    },
  });
}

/** The skills and commands a cielR thread in `cwd` would have. Reads files only. */
export const discoverCielrWorkspaceCatalog = Effect.fn("discoverCielrWorkspaceCatalog")(
  function* (input: {
    readonly route: CielrRoute;
    readonly settings: CielrSettings;
    readonly environment: NodeJS.ProcessEnv;
    readonly cwd: string;
  }) {
    const { cwd } = input;
    const binary = yield* resolveCielrBinary({
      binaryPath: input.settings.binaryPath,
      environment: input.environment,
    });
    const result = yield* runCielrCommand({
      binary,
      route: input.route,
      args: ["skills", "--json", "--cwd", cwd],
      environment: cielrEnvironment(input.settings, providerProbeEnvironment(input.environment)),
      cwd,
    }).pipe(
      Effect.mapError((cause) => new CielrSkillsError({ stage: "spawn", cwd, cause })),
      Effect.timeoutOption(CIELR_SKILLS_TIMEOUT_MS),
    );
    if (Option.isNone(result)) {
      return yield* new CielrSkillsError({ stage: "timeout", cwd });
    }
    if (result.value.code !== 0) {
      return yield* new CielrSkillsError({ stage: "exit", cwd, exitCode: result.value.code });
    }
    const catalog = cielrWorkspaceCatalog(result.value.stdout);
    if (catalog === undefined) {
      return yield* new CielrSkillsError({ stage: "decode", cwd });
    }
    return catalog;
  },
);
