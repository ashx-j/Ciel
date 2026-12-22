import "~/index.css";
import {
  EnvironmentId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2PendingBackgroundTask,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { BackgroundWorkTab, type BackgroundWork } from "./BackgroundWorkTab";

const reviewer = {
  id: TurnItemId.make("agent-1"),
  threadId: ThreadId.make("thread"),
  runId: null,
  nodeId: null,
  providerThreadId: null,
  providerTurnId: null,
  nativeItemRef: null,
  parentItemId: null,
  ordinal: 1,
  status: "running" as const,
  title: null,
  startedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
  completedAt: null,
  updatedAt: DateTime.makeUnsafe("2026-11-09T00:00:00Z"),
  type: "subagent" as const,
  subagentId: NodeId.make("node-1"),
  origin: "provider_native" as const,
  driver: ProviderDriverKind.make("claudeAgent"),
  providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  childThreadId: ThreadId.make("child"),
  prompt: "Review the diffs",
  progress: "Reading\n  src/motion.ts",
  result: null,
};

const allKinds: ReadonlyArray<OrchestrationV2PendingBackgroundTask> = [
  {
    taskId: "agent-1",
    kind: "subagent",
    description: "Review diffs",
    childThreadId: reviewer.childThreadId,
  },
  { taskId: "agent-2", kind: "subagent", description: "Scan logs" },
  { taskId: "bash-1", kind: "command", description: "Run the test suite", command: "npm test" },
  { taskId: "watch-1", kind: "monitor", command: "tail -f server.log" },
  { taskId: "task-1", kind: "background_task", description: "Index files" },
];

function work(
  tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>,
  handlers: Pick<BackgroundWork, "onStop" | "onOpenThread">,
): BackgroundWork {
  return {
    environmentId: EnvironmentId.make("test"),
    threadId: ThreadId.make("thread"),
    tasks,
    turnItems: [reviewer],
    stopDisabled: false,
    stopping: false,
    ...handlers,
  };
}

const iconNames = (tab: Element) =>
  [...tab.querySelectorAll("svg.lucide")].map((icon) =>
    [...icon.classList].find((name) => name.startsWith("lucide-")),
  );

it("shows each kind of work on the tab and acts on it from the list", async () => {
  const onStop = vi.fn(async () => undefined);
  const onOpenThread = vi.fn();
  const handlers = { onStop, onOpenThread };
  const view = (tasks: ReadonlyArray<OrchestrationV2PendingBackgroundTask>) => (
    <div data-slot="composer-shell" className="mt-80 w-120">
      <div data-slot="composer-host" className="h-12" />
      <div className="relative">
        <BackgroundWorkTab work={work(tasks, handlers)} />
      </div>
    </div>
  );
  await using screen = await render(view(allKinds));
  const tab = page.getByRole("button", { name: /^Waiting on 2 subagents/ });
  await expect.element(tab).toBeVisible();
  expect(tab.element().textContent).toContain("Waiting for");
  expect(iconNames(tab.element())).toEqual([
    "lucide-bot",
    "lucide-terminal",
    "lucide-activity",
    "lucide-circle-dashed",
  ]);
  // Only the subagents have more than one item, so only they show a count.
  expect(tab.element().textContent?.match(/\d/gu)).toEqual(["2"]);

  await tab.click();
  const list = page.getByRole("dialog");
  await expect.element(list.getByText("Reading src/motion.ts")).toBeVisible();
  await expect.element(list.getByText("npm test")).toBeVisible();
  await expect.element(list.getByText("tail -f server.log")).toBeVisible();
  await expect.element(list.getByText("Index files")).toBeVisible();
  await list.getByRole("button", { name: /Review diffs/ }).click();
  expect(onOpenThread).toHaveBeenCalledWith(reviewer.childThreadId);
  await expect.element(list).not.toBeInTheDocument();

  await tab.click();
  await page.getByRole("button", { name: /Run the test suite/ }).click();
  await expect.element(page.getByRole("heading", { name: "Background work" })).toBeVisible();
  await page.getByRole("button", { name: "Close", exact: true }).click();

  await tab.click();
  await page.getByRole("button", { name: "Stop all" }).click();
  expect(onStop).toHaveBeenCalledOnce();

  await screen.rerender(view([{ taskId: "bash-2", kind: "command", awaited: false }]));
  const running = page.getByRole("button", { name: "Running a command" });
  await expect.element(running).toBeVisible();
  expect(running.element().textContent).toContain("Running");
  await expect.element(page.getByRole("button", { name: "Stop", exact: true })).toBeVisible();
});

it("stops 1 command from its row and leaves the rest to Stop all", async () => {
  const command = (id: string, input: string) => ({
    ...reviewer,
    id: TurnItemId.make(id),
    type: "command_execution" as const,
    input,
    output: "",
  });
  const onStop = vi.fn();
  const view = (names: ReadonlyArray<string>, stopping: ReadonlyArray<string> = []) => (
    <div data-slot="composer-shell" className="mt-80 w-120">
      <div data-slot="composer-host" className="h-12" />
      <div className="relative">
        <BackgroundWorkTab
          work={{
            ...work(
              names.map((name) => ({ taskId: name, kind: "command", description: name })),
              { onStop: vi.fn(async () => undefined), onOpenThread: vi.fn() },
            ),
            turnItems: names.map((name) => command(name, name)),
            commandStop: {
              stoppableItemIds: new Set(
                ["npm run dev", "npm test"].map((id) => TurnItemId.make(id)),
              ),
              stoppingItemIds: new Set(stopping.map((id) => TurnItemId.make(id))),
              onStop,
            },
          }}
        />
      </div>
    </div>
  );
  await using screen = await render(view(["npm run dev", "npm test", "make"]));
  await page.getByRole("button", { name: "Running 3 commands" }).click();
  await page.getByRole("button", { name: "Stop npm test" }).click();
  expect(onStop).toHaveBeenCalledExactlyOnceWith("npm test");
  await expect.element(page.getByRole("button", { name: "Stop make" })).not.toBeInTheDocument();
  await expect.element(page.getByRole("button", { name: "Stop all" })).toBeVisible();

  await screen.rerender(view(["npm run dev", "npm test"], ["npm test"]));
  await expect.element(page.getByRole("button", { name: "Stop npm test" })).toBeDisabled();
  await expect.element(page.getByRole("button", { name: "Stop npm run dev" })).toBeEnabled();

  // The last command's own Stop is the only one.
  await screen.rerender(view(["npm run dev"]));
  await expect.element(page.getByRole("button", { name: "Stop npm run dev" })).toBeVisible();
  await expect
    .element(page.getByRole("button", { name: "Stop", exact: true }))
    .not.toBeInTheDocument();
});
