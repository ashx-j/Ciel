import { assert, it } from "@effect/vitest";

import { cielrWorkspaceCatalog } from "./skills.ts";

it("maps `cielr skills --json` to the composer's skills and commands", () => {
  const catalog = cielrWorkspaceCatalog(
    JSON.stringify({
      skills: [
        { name: "release", description: "Cut a release", path: "/work/.claude/skills/release" },
        { name: "deploy", description: "", path: "/home/ada/.claude/skills/deploy" },
        { name: "", description: "No name", path: "/work/.claude/skills/x" },
      ],
      commands: [
        { name: "compact", description: "Compact the conversation" },
        { name: "review", description: "Review the diff" },
      ],
    }),
  );
  assert.deepEqual(catalog, {
    skills: [
      { name: "deploy", path: "/home/ada/.claude/skills/deploy", enabled: true },
      {
        name: "release",
        path: "/work/.claude/skills/release",
        enabled: true,
        description: "Cut a release",
      },
    ],
    slashCommands: [
      { name: "compact", description: "Compact the conversation" },
      { name: "review", description: "Review the diff" },
    ],
  });
  assert.isUndefined(cielrWorkspaceCatalog("not json"));
});
