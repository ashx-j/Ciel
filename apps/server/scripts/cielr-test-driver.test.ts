import { CheckpointScopeId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { rollbackTurns } from "./cielr-test-driver.ts";

describe("rollbackTurns", () => {
  const thread = CheckpointScopeId.make("thread");
  const repository = CheckpointScopeId.make("repository");
  const checkpoint = (
    scopeId: CheckpointScopeId,
    ordinalWithinScope: number,
    appRunOrdinal: number | null,
    status: "ready" | "missing" | "error" | "stale",
  ) => ({ scopeId, ordinalWithinScope, appRunOrdinal, status });

  it("lists the turns rollback accepts, with the ones that need --keep-files", () => {
    expect(
      rollbackTurns({
        checkpointScopes: [{ id: thread }, { id: repository, repositoryPath: "/repo" }],
        checkpoints: [
          checkpoint(thread, 0, null, "ready"),
          checkpoint(thread, 1, 1, "missing"),
          checkpoint(thread, 2, 2, "stale"),
          // A tracked repository's checkpoints are never a rollback target.
          checkpoint(repository, 1, 3, "ready"),
          checkpoint(thread, 3, 4, "ready"),
        ],
      }),
    ).toEqual([
      { turn: 0, needsKeepFiles: false },
      { turn: 1, needsKeepFiles: true },
      { turn: 4, needsKeepFiles: false },
    ]);
  });
});
