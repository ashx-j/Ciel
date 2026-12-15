import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import type { ComponentProps } from "react";

import { useAddProjectTargets } from "../../hooks/useAddProjectTargets";
import { openAddProjectToMachine } from "../AddProjectToMachineDialog";
import { BranchToolbarEnvironmentSelector } from "../BranchToolbarEnvironmentSelector";

type SelectorProps = ComponentProps<typeof BranchToolbarEnvironmentSelector>;

export function DraftHeroMachinePicker({
  project,
  ...selector
}: Omit<SelectorProps, "variant" | "onAddToMachine"> & { project: EnvironmentProject }) {
  const addTargets = useAddProjectTargets(project, selector.availableEnvironments);
  return (
    <BranchToolbarEnvironmentSelector
      {...selector}
      variant="heading"
      {...(addTargets.length > 0
        ? {
            onAddToMachine: () =>
              openAddProjectToMachine({
                projectRef: scopeProjectRef(project.environmentId, project.id),
                targetEnvironmentId: null,
              }),
          }
        : {})}
    />
  );
}
