import type { EnvironmentId, ProjectId, ProviderInstanceId } from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "./lib/storage";

type Project = { readonly environmentId: EnvironmentId; readonly id: ProjectId };

interface ProjectEffortStore {
  /** Per project, the reasoning level each model was last given there. */
  readonly levelByModelByProject: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly remember: (
    project: Project,
    instanceId: ProviderInstanceId,
    model: string,
    level: string,
  ) => void;
}

/** The level a model starts at in a project where it has none yet. */
export const NEW_PROJECT_EFFORT_LEVEL = "high";

const projectKey = (project: Project) => `${project.environmentId}\u0000${project.id}`;

export const projectEffortModelKey = (instanceId: ProviderInstanceId, model: string) =>
  `${instanceId}\u0000${model}`;

const useProjectEffortStore = create<ProjectEffortStore>()(
  persist(
    (set) => ({
      levelByModelByProject: {},
      remember: (project, instanceId, model, level) =>
        set((state) => ({
          levelByModelByProject: {
            ...state.levelByModelByProject,
            [projectKey(project)]: {
              ...state.levelByModelByProject[projectKey(project)],
              [projectEffortModelKey(instanceId, model)]: level,
            },
          },
        })),
    }),
    {
      name: "ciel:project-effort-levels:v1",
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
    },
  ),
);

/** The project's levels by `projectEffortModelKey`; undefined before the first one. */
export function useProjectEffortLevels(
  project: Project | null,
): Readonly<Record<string, string>> | undefined {
  return useProjectEffortStore((state) =>
    project === null ? undefined : state.levelByModelByProject[projectKey(project)],
  );
}

export function rememberProjectEffortLevel(
  project: Project,
  instanceId: ProviderInstanceId,
  model: string,
  level: string,
): void {
  useProjectEffortStore.getState().remember(project, instanceId, model, level);
}
