import { defineWebPlugin } from "@ciel/plugin-sdk/web";

type WakeCondition = "reply" | "changes-requested";

interface Watch {
  readonly threadId: string;
  readonly condition: WakeCondition;
}

const BADGES = {
  reply: "Awaiting reply",
  "changes-requested": "Awaiting review",
} as const satisfies Record<WakeCondition, string>;

const TITLES = {
  reply: "Snoozed until a GitHub reply",
  "changes-requested": "Snoozed until changes are requested",
} as const satisfies Record<WakeCondition, string>;

const listOf = <T,>(value: unknown): ReadonlyArray<T> =>
  Array.isArray(value) ? (value as ReadonlyArray<T>) : [];

export default defineWebPlugin({
  activate(api) {
    let badged = new Set<string>();
    const showBadges = (value: unknown) => {
      const watches = listOf<Watch>(value);
      const next = new Set(watches.map((watch) => watch.threadId));
      for (const threadId of badged) {
        if (!next.has(threadId)) api.threads.setBadge(threadId, null);
      }
      for (const watch of watches) {
        api.threads.setBadge(watch.threadId, { label: BADGES[watch.condition], tone: "info" });
      }
      badged = next;
    };
    let heard = false;
    api.rpc.subscribe("watches", (value) => {
      heard = true;
      showBadges(value);
    });
    // The first read can answer after the channel already sent a newer list.
    api.rpc.invoke("list").then(
      (value) => {
        if (!heard) showBadges(value);
      },
      () => undefined,
    );

    const snooze =
      (condition: WakeCondition) =>
      async ({ threadId }: { readonly threadId: string }) => {
        try {
          const { refused, pullRequests } = ((await api.rpc.invoke("snooze", {
            threadId,
            condition,
          })) ?? {}) as { readonly refused?: unknown; readonly pullRequests?: unknown };
          if (typeof refused === "string") {
            api.toast({
              type: "warning",
              title: "Couldn't snooze the thread",
              description: refused,
            });
            return;
          }
          api.toast({
            type: "success",
            title: TITLES[condition],
            description: `Watching ${listOf<string>(pullRequests).join(", ")}.`,
          });
        } catch (error) {
          api.toast({
            type: "error",
            title: "Couldn't snooze the thread",
            description: error instanceof Error ? error.message : String(error),
          });
        }
      };
    api.threads.addMenuItem({
      id: "until-reply",
      title: "Snooze until a GitHub reply",
      run: snooze("reply"),
    });
    api.threads.addMenuItem({
      id: "until-changes-requested",
      title: "Snooze until changes are requested",
      run: snooze("changes-requested"),
    });
  },
});
