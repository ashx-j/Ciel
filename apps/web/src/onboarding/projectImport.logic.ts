import {
  findProjectByPath,
  normalizeProjectPathForComparison,
} from "@t3tools/client-runtime/state/projects";
import {
  deriveLogicalProjectKeyFromSettings,
  type ProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import {
  AgentSessionSource,
  ProjectId,
  type AgentSessionProjectCandidate,
  type EnvironmentId,
} from "@t3tools/contracts";

const RECENT_PROJECT_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;
const MIN_THREADS = 3;

const ONBOARDING_IMPORT_SOURCES = ["t3Code", ...AgentSessionSource.literals] as const;
export type OnboardingImportSource = (typeof ONBOARDING_IMPORT_SOURCES)[number];

/**
 * The projects each source offers, in the order the page lists them. Agent history offers git
 * repositories with at least 3 threads and activity in the last 30 days; candidates from servers
 * that predate git scans count as repositories. T3 Code offers its projects. A project archived
 * in T3 Code is offered by no source.
 */
export function onboardingImportSources<T extends AgentSessionProjectCandidate>(
  candidates: ReadonlyArray<T>,
  now = Date.now(),
) {
  const cutoff = now - RECENT_PROJECT_WINDOW_MS;
  const recentlyActive = (candidate: T) => {
    if (candidate.git === null || candidate.threadCount < MIN_THREADS) return false;
    if (candidate.lastActiveAt === null) return false;
    const lastActiveAt = Date.parse(candidate.lastActiveAt);
    return lastActiveAt >= cutoff && lastActiveAt <= now;
  };
  const offered = candidates.filter((candidate) => candidate.t3Code?.archived !== true);
  return ONBOARDING_IMPORT_SOURCES.map((source) => ({
    source,
    candidates: offered.filter((candidate) =>
      source === "t3Code"
        ? candidate.t3Code !== undefined
        : candidate.sources.includes(source) && recentlyActive(candidate),
    ),
  }));
}

/** Use the server's project match before the client snapshot, which can lag behind the scan. */
export function resolveOnboardingProjectId(
  projects: ReadonlyArray<{
    readonly id: ProjectId;
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
  }>,
  environmentId: EnvironmentId,
  candidate: Pick<AgentSessionProjectCandidate, "path" | "projectId">,
): ProjectId | null {
  if (candidate.projectId !== undefined) return candidate.projectId;
  const environmentProjects = projects.filter((project) => project.environmentId === environmentId);
  const currentRootMatch = findProjectByPath(environmentProjects, candidate.path);
  if (currentRootMatch !== undefined) return currentRootMatch.id;
  return null;
}

/**
 * Whether a candidate is not a project yet, by the same rules as `resolveOnboardingProjectId`.
 * It reads the project list once, so a long candidate list costs one pass, not one per candidate.
 */
export function isNewOnboardingProject(
  projects: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly workspaceRoot: string;
  }>,
) {
  const roots = new Set(
    projects.map(
      (project) =>
        `${project.environmentId}\u0000${normalizeProjectPathForComparison(project.workspaceRoot)}`,
    ),
  );
  return (
    environmentId: EnvironmentId,
    candidate: Pick<AgentSessionProjectCandidate, "path" | "projectId">,
  ) => {
    if (candidate.projectId !== undefined) return false;
    const path = normalizeProjectPathForComparison(candidate.path);
    return path.length === 0 || !roots.has(`${environmentId}\u0000${path}`);
  };
}

export function resolveOnboardingLandingProject<T>(
  selection: ReadonlyArray<string>,
  projectsWithImportedHistory: ReadonlyMap<string, T>,
  completedProjects: ReadonlyMap<string, T>,
): T | undefined {
  for (const path of selection) {
    const project = projectsWithImportedHistory.get(path);
    if (project !== undefined) return project;
  }
  for (const path of selection) {
    const project = completedProjects.get(path);
    if (project !== undefined) return project;
  }
  return undefined;
}

export function onboardingProjectKey(environmentId: EnvironmentId, path: string): string {
  return JSON.stringify([environmentId, path]);
}

/** How many sidebar projects the candidates make, grouped the way the sidebar groups them. */
export function countOnboardingProjects(
  candidates: ReadonlyArray<
    Pick<AgentSessionProjectCandidate, "path" | "repositoryIdentity"> & {
      readonly environmentId: EnvironmentId;
    }
  >,
  settings: ProjectGroupingSettings,
): number {
  return new Set(
    candidates.map(({ environmentId, path, repositoryIdentity }) =>
      deriveLogicalProjectKeyFromSettings(
        {
          environmentId,
          // Never read: without a repository, a project's key is its machine and folder.
          id: ProjectId.make(path),
          workspaceRoot: path,
          repositoryIdentity: repositoryIdentity ?? null,
        },
        settings,
      ),
    ),
  ).size;
}
