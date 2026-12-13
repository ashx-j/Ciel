import { useAtomValue } from "@effect/atom-react";
import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { createContext, use, type ReactNode } from "react";

import { Badge } from "../components/ui/badge";
import { cn } from "../lib/utils";
import { useQuietThreadShell } from "../state/entities";
import { PluginRenderBoundary } from "./PluginRenderBoundary";
import {
  EMPTY_PLUGIN_UI,
  pluginThreadBadgesAtom,
  pluginUiAtom,
  type PluginPartName,
  type PluginPartProps,
  type PluginSlotName,
  type PluginSlotProps,
  type PluginUi,
} from "./pluginRegistry";

const PluginUiContext = createContext<PluginUi>(EMPTY_PLUGIN_UI);

/** Subscribes once for the whole app, so rows read plugins from context instead of atoms. */
export function PluginUiProvider(props: { readonly children: ReactNode }) {
  return <PluginUiContext value={useAtomValue(pluginUiAtom)}>{props.children}</PluginUiContext>;
}

/** What plugins add to rows, the composer and code blocks; empty while no plugin adds any. */
export const usePluginUi = () => use(PluginUiContext);

/**
 * Draws a plugin's version of `part` when one is registered, else `children`, Ciel's own part,
 * which also stands in where the plugin's throws. `pieces` runs only while a replacement exists.
 */
export function PluginReplaceable<Part extends PluginPartName>(props: {
  readonly part: Part;
  readonly pieces: (original: ReactNode) => PluginPartProps<Part>;
  readonly children: ReactNode;
}) {
  const replacement = usePluginUi().parts[props.part];
  if (replacement === undefined) return props.children;
  const Replacement = replacement.component;
  return (
    <PluginRenderBoundary
      owner={replacement.owner}
      what={`Its version of ${props.part}`}
      resetKeys={[replacement]}
      fallback={props.children}
    >
      <Replacement {...props.pieces(props.children)} />
    </PluginRenderBoundary>
  );
}

/**
 * Draws what plugins added to `name`, each with `ctx`, and nothing while none did. With
 * `environmentId`, only plugins of that environment draw, since their ids belong to it.
 */
export function PluginSlot<Slot extends PluginSlotName>(props: {
  readonly name: Slot;
  readonly ctx: PluginSlotProps<Slot>;
  readonly environmentId?: EnvironmentId;
  /** Wraps the added components in a span with this class, only when there are some. */
  readonly className?: string;
}) {
  const added = usePluginUi().slots[props.name];
  const entries =
    props.environmentId === undefined
      ? added
      : added.filter((entry) => entry.owner.environmentId === props.environmentId);
  if (entries.length === 0) return null;
  const drawn = entries.map((entry) => {
    const Component = entry.component;
    return (
      <PluginRenderBoundary
        key={entry.key}
        owner={entry.owner}
        what={entry.what}
        resetKeys={[entry]}
        fallback={null}
      >
        <Component {...props.ctx} />
      </PluginRenderBoundary>
    );
  });
  return props.className === undefined ? drawn : <span className={props.className}>{drawn}</span>;
}

function PluginMessageActionList(props: {
  readonly threadRef: ScopedThreadRef;
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly className?: string | undefined;
}) {
  const projectId = useQuietThreadShell(props.threadRef)?.projectId ?? null;
  return (
    <PluginSlot
      name="message.actions"
      environmentId={props.threadRef.environmentId}
      className={cn("flex w-fit shrink-0 items-center gap-0.5", props.className)}
      ctx={{
        threadId: props.threadRef.threadId,
        projectId,
        messageId: props.messageId,
        role: props.role,
        text: props.text,
      }}
    />
  );
}

/** What plugins added under a message. Reads the thread only once some plugin added an action. */
export function PluginMessageActions(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly messageId: string;
  readonly role: "user" | "assistant";
  readonly text: string;
  readonly className?: string;
}) {
  const { threadRef } = props;
  const added = usePluginUi().slots["message.actions"];
  if (threadRef === null || added.length === 0) return null;
  return <PluginMessageActionList {...props} threadRef={threadRef} />;
}

function PluginThreadBadgeList(props: { readonly threadKey: string }) {
  return useAtomValue(pluginThreadBadgesAtom(props.threadKey)).map((badge) => (
    <Badge key={badge.pluginId} variant={badge.tone} size="sm">
      {badge.label}
    </Badge>
  ));
}

/** Badges plugins set on a thread. Reads them only once some thread has one. */
export function PluginThreadBadges(props: { readonly threadKey: string }) {
  return usePluginUi().hasBadges ? <PluginThreadBadgeList threadKey={props.threadKey} /> : null;
}

/** The sidebar's plugin sections, between the thread list and the footer. */
export function PluginSidebarSections(props: { readonly className?: string }) {
  if (usePluginUi().slots["sidebar.sections"].length === 0) return null;
  return (
    <div
      className={cn(
        "max-h-[40%] shrink-0 overflow-y-auto border-border/60 border-t px-2 py-2",
        props.className,
      )}
      data-plugin-sidebar-sections=""
    >
      <PluginSlot name="sidebar.sections" ctx={{}} />
    </div>
  );
}
