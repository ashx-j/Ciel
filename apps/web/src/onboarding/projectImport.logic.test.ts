import { EnvironmentId, ProjectId, type AgentSessionProjectCandidate } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  countOnboardingProjects,
  isNewOnboardingProject,
  onboardingImportSources,
  onboardingProjectKey,
  resolveOnboardingLandingProject,
  resolveOnboardingProjectId,
} from "./projectImport.logic";

const now = Date.parse("2026-08-22T12:00:00.000Z");

function candidate(
  path: string,
  overrides: Partial<AgentSessionProjectCandidate> = {},
): AgentSessionProjectCandidate {
  return {
    title: path.split("/").at(-1) ?? path,
    path,
    sources: ["codex"],
    threadCount: 3,
    lastActiveAt: "2026-08-20T12:00:00.000Z",
    alreadyImported: false,
    git: { remoteKey: null, repository: null },
    ...overrides,
  };
}

const offered = (candidates: ReadonlyArray<AgentSessionProjectCandidate>) =>
  Object.fromEntries(
    onboardingImportSources(candidates, now).map(({ source, candidates: list }) => [
      source,
      list.map((entry) => entry.path),
    ]),
  );

describe("onboardingImportSources", () => {
  it("lists T3 Code first, then each agent, each with only its own projects", () => {
    expect(
      onboardingImportSources(
        [candidate("/projects/codex"), candidate("/projects/claude", { sources: ["claudeAgent"] })],
        now,
      ).map(({ source }) => source),
    ).toEqual(["t3Code", "claudeAgent", "codex", "pi"]);
    expect(
      offered([
        candidate("/projects/both", { sources: ["claudeAgent", "codex"] }),
        candidate("/projects/claude", { sources: ["claudeAgent"] }),
      ]),
    ).toEqual({
      t3Code: [],
      claudeAgent: ["/projects/both", "/projects/claude"],
      codex: ["/projects/both"],
      pi: [],
    });
  });

  it("offers every project kept in T3 Code whatever its history, and none archived there", () => {
    const t3Code = (archived: boolean) => ({ archived, trackedFolders: [] });
    expect(
      offered([
        candidate("/projects/kept", {
          sources: [],
          threadCount: 0,
          lastActiveAt: null,
          git: null,
          t3Code: t3Code(false),
        }),
        // Recent Codex history does not bring back a project archived in T3 Code.
        candidate("/projects/archived", { t3Code: t3Code(true) }),
      ]),
    ).toEqual({ t3Code: ["/projects/kept"], claudeAgent: [], codex: [], pi: [] });
  });

  it("offers agent history only from git repositories with 3 threads active in the last 30 days", () => {
    const { git: _git, ...legacy } = candidate("/projects/legacy");
    expect(
      offered([
        candidate("/projects/repo"),
        candidate("/projects/older", { lastActiveAt: "2026-07-01T12:00:00.000Z" }),
        candidate("/projects/folder", { git: null }),
        candidate("/projects/thin", { threadCount: 2 }),
        // Servers that predate git scans report no git identity.
        legacy,
      ]).codex,
    ).toEqual(["/projects/repo", "/projects/legacy"]);
  });
});

describe("resolveOnboardingProjectId", () => {
  const localEnvironmentId = EnvironmentId.make("local");
  const remoteEnvironmentId = EnvironmentId.make("remote");
  const localProjectId = ProjectId.make("local-project");

  it("uses the scanned project ID when the client still has an older project at that root", () => {
    const scanned = candidate("/projects/repo", { projectId: localProjectId });
    expect(
      resolveOnboardingProjectId(
        [
          {
            id: ProjectId.make("stale-project"),
            environmentId: localEnvironmentId,
            workspaceRoot: "/projects/repo",
          },
        ],
        localEnvironmentId,
        scanned,
      ),
    ).toBe(localProjectId);
    expect(isNewOnboardingProject([])(localEnvironmentId, scanned)).toBe(false);
  });

  it("finds an existing project by normalized root in the target environment", () => {
    const projects = [
      {
        id: ProjectId.make("remote-project"),
        environmentId: remoteEnvironmentId,
        workspaceRoot: "C:\\Work\\Repo",
      },
      {
        id: localProjectId,
        environmentId: localEnvironmentId,
        workspaceRoot: "C:\\Work\\Repo\\",
      },
    ];
    expect(
      resolveOnboardingProjectId(projects, localEnvironmentId, candidate("c:/work/repo")),
    ).toBe(localProjectId);
    expect(isNewOnboardingProject(projects)(localEnvironmentId, candidate("c:/work/repo"))).toBe(
      false,
    );
  });

  it("does not reuse a project from another environment", () => {
    const projects = [
      {
        id: ProjectId.make("remote-project"),
        environmentId: remoteEnvironmentId,
        workspaceRoot: "/projects/repo",
      },
    ];
    expect(
      resolveOnboardingProjectId(projects, localEnvironmentId, candidate("/projects/repo")),
    ).toBeNull();
    expect(isNewOnboardingProject(projects)(localEnvironmentId, candidate("/projects/repo"))).toBe(
      true,
    );
  });
});

describe("resolveOnboardingLandingProject", () => {
  it("prefers a partial first import that added history", () => {
    expect(
      resolveOnboardingLandingProject(
        ["/projects/partial", "/projects/complete"],
        new Map([["/projects/partial", "partial"]]),
        new Map([["/projects/complete", "complete"]]),
      ),
    ).toBe("partial");
  });

  it("uses a completed zero-history project when no import added history", () => {
    expect(
      resolveOnboardingLandingProject(
        ["/projects/empty", "/projects/failed"],
        new Map(),
        new Map([["/projects/empty", "empty"]]),
      ),
    ).toBe("empty");
  });

  it("ignores cached successes outside the current retry selection", () => {
    expect(
      resolveOnboardingLandingProject(
        ["/projects/current"],
        new Map([["/projects/previous", "previous"]]),
        new Map([
          ["/projects/previous", "previous"],
          ["/projects/current", "current"],
        ]),
      ),
    ).toBe("current");
  });
});

describe("projects on multiple computers", () => {
  it("keeps identical paths independent when selecting a landing project after partial imports", () => {
    const first = onboardingProjectKey(EnvironmentId.make("first"), "/code/app");
    const second = onboardingProjectKey(EnvironmentId.make("second"), "/code/app");
    const completed = new Map([[first, "first-project"]]);
    expect(completed.has(second)).toBe(false);
    expect(resolveOnboardingLandingProject([second], completed, completed)).toBeUndefined();
    completed.set(second, "second-project");
    expect(resolveOnboardingLandingProject([second, first], completed, completed)).toBe(
      "second-project",
    );
  });

  // regression: #10465 multi-computer onboarding mixed up which computer a project came from
  it("preserves computer identity when listing a source's projects", () => {
    const first = { ...candidate("/code/app"), environmentId: "first" };
    const second = { ...candidate("/code/app"), environmentId: "second" };
    const codex = onboardingImportSources([first, second], now).find(
      ({ source }) => source === "codex",
    );
    expect(codex?.candidates).toEqual([first, second]);
  });

  it("counts projects the way the sidebar groups them", () => {
    const ciel = (rootPath: string) => ({
      canonicalKey: "github.com/acme/ciel",
      locator: {
        source: "git-remote" as const,
        remoteName: "origin",
        remoteUrl: "git@github.com:acme/ciel.git",
      },
      rootPath,
    });
    const pc = EnvironmentId.make("pc");
    const server = EnvironmentId.make("server");
    const candidates = [
      {
        ...candidate("C:\\Users\\me\\Ciel", { repositoryIdentity: ciel("C:\\Users\\me\\Ciel") }),
        environmentId: pc,
      },
      {
        ...candidate("/home/me/Ciel", { repositoryIdentity: ciel("/home/me/Ciel") }),
        environmentId: server,
      },
      {
        ...candidate("/home/me/project-2/docs", { repositoryIdentity: ciel("/home/me/project-2") }),
        environmentId: server,
      },
      { ...candidate("/home/me/notes", { repositoryIdentity: null }), environmentId: pc },
      { ...candidate("/home/me/notes", { repositoryIdentity: null }), environmentId: server },
    ];
    const grouped = (mode: "repository" | "repository_path" | "separate") =>
      countOnboardingProjects(candidates, {
        sidebarProjectGroupingMode: mode,
        sidebarProjectGroupingOverrides: {},
      });
    expect(grouped("repository")).toBe(3);
    // The docs folder of project-2 is a project of its own once paths count.
    expect(grouped("repository_path")).toBe(4);
    expect(grouped("separate")).toBe(5);
  });
});
