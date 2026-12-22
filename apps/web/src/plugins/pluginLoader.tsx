import type { WebPluginAction, WebPluginThread } from "@ciel/plugin-sdk/web";
import {
  type HOST_ATOM_REACT_EXPORTS,
  type HOST_UI_EXPORTS,
  type WebPluginApi,
  type WebPluginDefinition,
} from "@ciel/plugin-sdk/web";
import {
  RegistryContext,
  useAtomMount,
  useAtomRefresh,
  useAtomSet,
  useAtomSubscribe,
  useAtomValue,
} from "@effect/atom-react";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { ThreadId, type EnvironmentId, type PluginState } from "@t3tools/contracts";
import { T3_SLASH_COMMAND_NAMES } from "@t3tools/shared/slashCommands";
import { AsyncResult, type Atom } from "effect/reactivity";
import { msg } from "gt-react";
import * as React from "react";
import * as ReactDOM from "react-dom";
import * as jsxRuntime from "react/jsx-runtime";

import { resolveSidebarThreadStatus } from "../components/Sidebar.logic";
import { Badge } from "../components/ui/badge";
import { Button } from "../components/ui/button";
import { Checkbox } from "../components/ui/checkbox";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  DialogTrigger,
} from "../components/ui/dialog";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "../components/ui/empty";
import { Input } from "../components/ui/input";
import { Label } from "../components/ui/label";
import {
  Menu,
  MenuCheckboxItem,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuPopup,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "../components/ui/menu";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../components/ui/select";
import { Switch } from "../components/ui/switch";
import { Tabs, TabsList, TabsPanel, TabsTab } from "../components/ui/tabs";
import { Textarea } from "../components/ui/textarea";
import { toastManager } from "../components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../components/ui/tooltip";
import { m } from "../i18n/messages";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { registerCommands, type CommandHandlers } from "../shortcuts/dispatcher";
import {
  isDesktopPluginCommand,
  registerDesktopPluginCommand,
  releaseDesktopPluginCommands,
} from "./desktopPluginCommands";
import { useThreadShell } from "../state/entities";
import { pluginEnvironment } from "../state/plugins";
import { PluginActionButton, PluginSidebarSection } from "./PluginContributions";
import { isLoadableWebPlugin } from "./pluginHost";
import {
  capPluginMentionText,
  pluginMentionContextId,
  pluginPageKey,
  registerPluginBanner,
  registerPluginCodeBlock,
  registerPluginCommand,
  registerPluginPage,
  registerPluginReplacement,
  registerPluginRightPanel,
  registerPluginSettingsPanel,
  registerPluginSlashCommand,
  registerPluginSlot,
  registerPluginThreadMenuItem,
  registerPluginToolRenderer,
  PLUGIN_MENTION_ITEMS_MAX,
  setPluginMentionItems,
  setPluginThreadBadge,
  setPluginWebFailure,
  type PluginOwner,
  type PluginSlotName,
  type PluginSlotProps,
} from "./pluginRegistry";

const PANEL_NAME = /^[a-zA-Z0-9_-]{1,64}$/;
const COMMAND_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;
// The server's rule for a plugin's own tool names.
const TOOL_NAME = /^[a-zA-Z0-9_-]+$/;
const TONES = new Set(["info", "success", "warning", "error"]);
const CODE_LANGUAGE = /^[a-z0-9][a-z0-9+#.-]{0,31}$/;
// Languages the app draws itself; a shell block keeps its Run button.
const BUILT_IN_LANGUAGES = new Set([
  "mermaid",
  "math",
  "sh",
  "bash",
  "zsh",
  "fish",
  "shell",
  "powershell",
  "pwsh",
]);

/**
 * Bundles import React and the UI kit from here instead of shipping their own copies; the SDK's
 * Vite preset rewrites those imports to this object. `atomReact` lists only hooks the app already
 * bundles, because a namespace import would keep every export in the startup chunk.
 */
const installHostModules = () =>
  Reflect.set(globalThis, "__cielPluginHost", {
    react: React,
    reactDom: ReactDOM,
    jsxRuntime,
    atomReact: {
      RegistryContext,
      useAtomMount,
      useAtomRefresh,
      useAtomSet,
      useAtomSubscribe,
      useAtomValue,
    } satisfies Record<(typeof HOST_ATOM_REACT_EXPORTS)[number], unknown>,
    ui: {
      Badge,
      Button,
      Checkbox,
      Dialog,
      DialogClose,
      DialogDescription,
      DialogFooter,
      DialogHeader,
      DialogPanel,
      DialogPopup,
      DialogTitle,
      DialogTrigger,
      Empty,
      EmptyContent,
      EmptyDescription,
      EmptyHeader,
      EmptyMedia,
      EmptyTitle,
      Input,
      Label,
      Menu,
      MenuCheckboxItem,
      MenuGroup,
      MenuGroupLabel,
      MenuItem,
      MenuPopup,
      MenuRadioGroup,
      MenuRadioItem,
      MenuSeparator,
      MenuTrigger,
      Select,
      SelectGroup,
      SelectGroupLabel,
      SelectItem,
      SelectPopup,
      SelectTrigger,
      SelectValue,
      Switch,
      Tabs,
      TabsList,
      TabsPanel,
      TabsTab,
      Textarea,
      Tooltip,
      TooltipPopup,
      TooltipTrigger,
    } satisfies Record<(typeof HOST_UI_EXPORTS)[number], unknown>,
  });

/** Tells the server why a plugin's web half failed, so agents' plugin tools can say. */
const reportWebFailure = (environmentId: EnvironmentId, plugin: PluginState, message: string) => {
  if (plugin.revision === undefined) return;
  void runAtomCommand(
    appAtomRegistry,
    pluginEnvironment.reportPluginWebFailure,
    { environmentId, input: { pluginId: plugin.id, revision: plugin.revision, message } },
    // A client without settings access may not report; the Plugins page still shows it.
    { reportFailure: false, reportDefect: false },
  );
};

const isWebPluginDefinition = (value: unknown): value is WebPluginDefinition =>
  typeof value === "object" &&
  value !== null &&
  "activate" in value &&
  typeof value.activate === "function";

// A plugin can throw anything; a thrown string is still its message. Plugin failures stay
// English, like the server's.
const errorText = (error: unknown) =>
  (error instanceof Error && error.message !== ""
    ? error.message
    : typeof error === "string" && error !== ""
      ? error
      : "The plugin's web bundle failed."
  ).slice(0, 500);

/** A file of the plugin's folder, or why the request for it failed. */
async function fetchPluginFile(
  environmentId: EnvironmentId,
  plugin: PluginState,
  path: `/${string}`,
  signal: AbortSignal,
) {
  const result = await runAtomCommand(
    appAtomRegistry,
    pluginEnvironment.pluginFile,
    { environmentId, input: { pluginId: plugin.id, path, version: plugin.version ?? "0" } },
    { reportFailure: false, signal },
  );
  if (result._tag === "Success") return { _tag: "Loaded", ...result.value } as const;
  if (isAtomCommandInterrupted(result)) return { _tag: "Aborted" } as const;
  const failure = squashAtomCommandFailure(result);
  const tag =
    typeof failure === "object" && failure !== null && "_tag" in failure ? failure._tag : null;
  const status =
    typeof failure === "object" &&
    failure !== null &&
    "status" in failure &&
    typeof failure.status === "number"
      ? failure.status
      : null;
  return {
    _tag: "Failed",
    message:
      status === null
        ? errorText(failure)
        : // oxlint-disable-next-line t3code/no-untranslated-copy -- a plugin failure, English for agents like the server's
          `The request for ${path} failed with ${status}.`,
    // A dropped connection or a gateway error can pass.
    passing:
      tag === "RemoteEnvironmentAuthFetchError" ||
      (status !== null && status >= 502 && status <= 504),
  } as const;
}

// A bare import() cannot send credentials, so the bundle runs from an object URL.
async function importBundle(code: string) {
  const objectUrl = URL.createObjectURL(new Blob([code], { type: "text/javascript" }));
  try {
    const module: unknown = await import(/* @vite-ignore */ objectUrl);
    const definition =
      typeof module === "object" && module !== null && "default" in module
        ? module.default
        : undefined;
    if (!isWebPluginDefinition(definition)) {
      throw new Error("The web bundle does not export a plugin with an activate function.");
    }
    return definition;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

/** Runs plugin code from a user action; a failure becomes an error toast. */
const runReportingFailure = (label: string, run: () => void | Promise<void>) => {
  void Promise.resolve()
    .then(run)
    .catch((error: unknown) => {
      toastManager.add({
        type: "error",
        title: m(msg("{action} failed", { action: label })),
        description: errorText(error),
      });
    });
};

const checkActionId = (action: { readonly id: unknown; readonly title: unknown }) => {
  if (typeof action.id !== "string" || !COMMAND_ID.test(action.id)) {
    throw new TypeError(
      `"${String(action.id)}" is not a valid action id: use lowercase letters, digits and hyphens, up to 32.`,
    );
  }
  if (typeof action.title !== "string") throw new TypeError(`"${action.id}" needs a text title.`);
};

const snapshots = new WeakMap<EnvironmentThreadShell, WebPluginThread>();

/** The sidebar's view of a thread, the same object while the thread is unchanged. */
const threadSnapshot = (shell: EnvironmentThreadShell): WebPluginThread => {
  const cached = snapshots.get(shell);
  if (cached !== undefined) return cached;
  const snapshot = {
    id: shell.id,
    title: shell.title,
    status: resolveSidebarThreadStatus(shell),
    projectId: shell.projectId,
  };
  snapshots.set(shell, snapshot);
  return snapshot;
};

/** The value a subscription atom holds, or its first one, then each new one, as an async iterable. */
async function* atomChanges<A>(
  atom: Atom.Atom<AsyncResult.AsyncResult<A, unknown>>,
  track: (cleanup: () => void) => () => void,
): AsyncGenerator<A> {
  const queue: A[] = [];
  let last: A | undefined;
  let ended = false;
  let wake: (() => void) | undefined;
  const stop = appAtomRegistry.subscribe(
    atom,
    (result) => {
      if (!AsyncResult.isSuccess(result) || result.value === last) return;
      last = result.value;
      queue.push(result.value);
      wake?.();
    },
    { immediate: true },
  );
  const untrack = track(() => {
    ended = true;
    wake?.();
  });
  try {
    for (;;) {
      const next = queue.shift();
      if (next !== undefined) {
        yield next;
        continue;
      }
      if (ended) return;
      await new Promise<void>((resume) => {
        wake = resume;
      });
      wake = undefined;
    }
  } finally {
    untrack();
    stop();
  }
}

interface WebPluginApiContext {
  readonly environmentId: EnvironmentId;
  readonly plugin: PluginState;
  /**
   * Keeps a cleanup for unload, or runs it at once when the plugin is already unloaded. Returns the
   * function that forgets the cleanup without running it.
   */
  readonly track: (cleanup: () => void) => () => void;
  /** One dispatcher scope shared by every plugin; commands add and remove their own entries. */
  readonly shortcutHandlers: () => CommandHandlers;
  readonly navigate: (path: string) => void;
  /** False once the plugin unloaded: a timer or callback it left behind must change nothing. */
  readonly active: () => boolean;
  /** Aborts when the plugin unloads. */
  readonly signal: AbortSignal;
}

function makeWebPluginApi({
  environmentId,
  plugin,
  track,
  shortcutHandlers,
  navigate,
  active,
  signal,
}: WebPluginApiContext): WebPluginApi {
  const pluginId = plugin.id;
  const assetUrls = new Map<string, Promise<string>>();
  let bannerCount = 0;
  let additions = 0;
  // One cleanup each for a plugin's badges and `@` items, however often it updates them.
  const badgedThreads = new Set<string>();
  let badgesTracked = false;
  let mentionCleanupTracked = false;
  // Shared by everything the plugin draws, so a render failure reaches its row and agents once.
  const owner: PluginOwner = {
    environmentId,
    pluginId,
    pluginName: plugin.name,
    report: (message) => reportWebFailure(environmentId, plugin, message),
  };
  const addToSlot = <Slot extends PluginSlotName>(
    slot: Slot,
    key: string,
    what: string,
    component: React.ComponentType<PluginSlotProps<Slot>>,
  ) => track(registerPluginSlot(slot, { key: `${pluginId}:${key}`, what, component, owner }));
  const addButton = <Slot extends "thread.header" | "composer.buttons" | "message.actions">(
    slot: Slot,
    action: WebPluginAction<PluginSlotProps<Slot>>,
  ) => {
    checkActionId(action);
    const run = (context: PluginSlotProps<Slot>) =>
      runReportingFailure(action.title, () => action.run(context));
    addToSlot(slot, action.id, `Its button ${action.title}`, (context) => (
      <PluginActionButton
        owner={owner}
        title={action.title}
        icon={action.icon}
        size={slot === "thread.header" ? "icon-sm" : "icon-xs"}
        onClick={() => run(context)}
      />
    ));
  };
  const invoke = async (method: string, input: Parameters<WebPluginApi["rpc"]["invoke"]>[1]) => {
    // A leftover timer from an unloaded start must not keep calling the new server half.
    if (!active()) throw new Error(`${pluginId} is no longer loaded here.`);
    const result = await runAtomCommand(
      appAtomRegistry,
      pluginEnvironment.invokePlugin,
      { environmentId, input: { pluginId, method, ...(input === undefined ? {} : { input }) } },
      { reportFailure: false },
    );
    if (result._tag === "Success") return result.value.output;
    // The server's reason, so the plugin's UI can say why its own call failed.
    throw new Error(errorText(squashAtomCommandFailure(result)));
  };
  return {
    version: 1,
    id: pluginId,
    environmentId,
    rpc: {
      invoke,
      subscribe: (channel, onValue) => {
        const atom = pluginEnvironment.pluginChannel({
          environmentId,
          input: { pluginId, channel },
        });
        // `immediate` reads the atom, which starts its stream; a bare subscribe on an atom no one
        // has read yet waits for a change that never comes.
        const stop = appAtomRegistry.subscribe(
          atom,
          (result) => {
            if (AsyncResult.isSuccess(result)) onValue(result.value.value);
          },
          { immediate: true },
        );
        const untrack = track(stop);
        return () => {
          untrack();
          stop();
        };
      },
    },
    rightPanel: {
      register: (panel) => {
        if (!PANEL_NAME.test(panel.name) || typeof panel.title !== "string") {
          throw new TypeError(`"${panel.name}" needs a valid name and a text title.`);
        }
        track(
          registerPluginRightPanel({
            environmentId,
            pluginId,
            name: panel.name,
            title: panel.title,
            component: panel.component,
            owner,
          }),
        );
      },
    },
    settings: {
      get: async () => {
        const result = await runAtomCommand(
          appAtomRegistry,
          pluginEnvironment.readPluginSettings,
          { environmentId, input: { pluginId } },
          { reportFailure: false, signal },
        );
        if (result._tag === "Success") return result.value.settings;
        throw new Error(errorText(squashAtomCommandFailure(result)));
      },
      update: async (patch) => {
        if (!active()) throw new Error(`${pluginId} is no longer loaded here.`);
        const result = await runAtomCommand(
          appAtomRegistry,
          pluginEnvironment.updatePluginSettings,
          { environmentId, input: { pluginId, patch } },
          { reportFailure: false },
        );
        if (result._tag === "Failure") throw new Error(errorText(squashAtomCommandFailure(result)));
      },
      changes: () =>
        atomChanges(
          pluginEnvironment.pluginSettingsLive({ environmentId, input: { pluginId } }),
          track,
        ),
      registerPanel: (component) => {
        // A replaced start's late panel would take the current start's place, then remove it.
        if (!active()) return;
        track(registerPluginSettingsPanel({ component, owner }));
      },
    },
    commands: {
      register: (command) => {
        if (
          !COMMAND_ID.test(command.id) ||
          typeof command.title !== "string" ||
          (command.keywords !== undefined &&
            (!Array.isArray(command.keywords) ||
              !command.keywords.every((keyword) => typeof keyword === "string")))
        ) {
          throw new TypeError(
            `"${command.id}" needs an id of lowercase letters, digits and hyphens, up to 32, starting with a letter or digit, a text title, and keywords that are text.`,
          );
        }
        const keybindingCommand = `plugin.${pluginId}.${command.id}` as const;
        const run = () => runReportingFailure(command.title, command.run);
        // Checked before anything is registered, so a plugin that catches the error is left with
        // nothing half added.
        const desktopCommand =
          command.desktop === undefined || window.desktopBridge === undefined
            ? undefined
            : {
                command: keybindingCommand,
                title: command.title,
                pluginName: plugin.name,
                menu: command.desktop.menu === true,
                ...(command.desktop.tray === true ? { tray: true } : {}),
                ...(command.desktop.globalShortcut === undefined
                  ? {}
                  : { globalShortcut: command.desktop.globalShortcut }),
              };
        if (desktopCommand !== undefined && !isDesktopPluginCommand(desktopCommand)) {
          throw new TypeError(
            `Command "${command.id}" can't go in the desktop menus: it needs a title of up to 200 characters and a shortcut such as CommandOrControl+Shift+Y.`,
          );
        }
        track(
          registerPluginCommand({
            environmentId,
            pluginId,
            pluginName: plugin.name,
            command: keybindingCommand,
            title: command.title,
            keywords: command.keywords ?? [],
            run,
          }),
        );
        if (desktopCommand !== undefined) {
          track(registerDesktopPluginCommand(desktopCommand, run));
        }
        const handlers = shortcutHandlers();
        handlers[keybindingCommand] = (event) => {
          event.preventDefault();
          run();
        };
        track(() => {
          delete handlers[keybindingCommand];
        });
      },
    },
    composer: {
      showBanner: (banner) => {
        if (
          typeof banner.title !== "string" ||
          (banner.description !== undefined && typeof banner.description !== "string") ||
          (banner.variant !== undefined && !TONES.has(banner.variant))
        ) {
          throw new TypeError(
            "A banner needs a text title, a text description and a known variant.",
          );
        }
        // Banner keys restart with each start, so a replaced start's banner would take the
        // current one's place.
        if (!active()) return () => {};
        bannerCount += 1;
        // Hiding also drops the cleanup, so many short-lived banners don't pile up until unload.
        let untrack = () => {};
        const hide = () => {
          untrack();
          removeBanner();
        };
        const removeBanner: () => void = registerPluginBanner({
          key: `${pluginId}:${bannerCount}`,
          environmentId,
          pluginId,
          variant: banner.variant ?? "info",
          title: banner.title,
          ...(banner.description === undefined ? {} : { description: banner.description }),
          dismiss: hide,
        });
        untrack = track(removeBanner);
        return hide;
      },
      registerSlashCommand: (command) => {
        if (!COMMAND_ID.test(command.name)) {
          throw new TypeError(`"${command.name}" is not a valid slash command name.`);
        }
        if (T3_SLASH_COMMAND_NAMES.has(command.name)) {
          throw new TypeError(`/${command.name} is one of Ciel's own commands.`);
        }
        if (typeof command.description !== "string") {
          throw new TypeError(`/${command.name} needs a text description for the / menu.`);
        }
        track(
          registerPluginSlashCommand({
            environmentId,
            pluginId,
            pluginName: plugin.name,
            name: command.name,
            description: command.description,
            run: (context) => runReportingFailure(`/${command.name}`, () => command.run(context)),
          }),
        );
      },
      addButton: (button) => addButton("composer.buttons", button),
      setMentionItems: (items) => {
        if (!active()) return;
        // One entry per id, the first one, so chips and the menu stay unambiguous.
        const seen = new Set<string>();
        const entries = [];
        for (const item of items) {
          if (entries.length === PLUGIN_MENTION_ITEMS_MAX) break;
          const description = item.description ?? "";
          if (
            typeof item.id !== "string" ||
            typeof item.label !== "string" ||
            typeof item.text !== "string" ||
            typeof description !== "string"
          ) {
            throw new TypeError("`@` items need a text id, label and text.");
          }
          if (seen.has(item.id)) continue;
          seen.add(item.id);
          entries.push({
            key: `plugin-mention:${pluginId}:${item.id}`,
            contextId: pluginMentionContextId(environmentId, pluginId, item.id),
            pluginName: plugin.name,
            label: item.label,
            description,
            // Longer text would fail the whole send.
            text: capPluginMentionText(item.text),
          });
        }
        setPluginMentionItems(environmentId, pluginId, entries);
        if (!mentionCleanupTracked) {
          mentionCleanupTracked = true;
          track(() => setPluginMentionItems(environmentId, pluginId, []));
        }
      },
    },
    threads: {
      useThread: (threadId) => {
        const shell = useThreadShell(scopeThreadRef(environmentId, ThreadId.make(threadId)));
        return shell === null ? null : threadSnapshot(shell);
      },
      addMenuItem: (item) => {
        checkActionId(item);
        track(
          registerPluginThreadMenuItem({
            key: `plugin:${pluginId}:${item.id}`,
            environmentId,
            title: item.title,
            owner,
            run: (context) => runReportingFailure(item.title, () => item.run(context)),
          }),
        );
      },
      addHeaderButton: (button) => addButton("thread.header", button),
      setBadge: (threadId, badge) => {
        if (!active()) return;
        const threadKey = scopedThreadKey(scopeThreadRef(environmentId, ThreadId.make(threadId)));
        if (badge === null) {
          badgedThreads.delete(threadKey);
          setPluginThreadBadge(threadKey, pluginId, null);
          return;
        }
        const tone = badge.tone ?? "info";
        if (typeof badge.label !== "string" || !TONES.has(tone)) {
          throw new TypeError("A badge needs a text label and a known tone.");
        }
        setPluginThreadBadge(threadKey, pluginId, { label: badge.label, tone });
        if (!badgesTracked) {
          badgesTracked = true;
          track(() => {
            for (const key of badgedThreads) setPluginThreadBadge(key, pluginId, null);
            badgedThreads.clear();
          });
        }
        badgedThreads.add(threadKey);
      },
    },
    pages: {
      register: (page) => {
        if (!COMMAND_ID.test(page.name) || typeof page.title !== "string") {
          throw new TypeError(`"${page.name}" needs a valid name and a text title.`);
        }
        track(
          registerPluginPage(pluginPageKey(pluginId, page.name), {
            title: page.title,
            component: page.component,
            owner,
          }),
        );
      },
    },
    sidebar: {
      addSection: (section) => {
        if (!COMMAND_ID.test(section.id) || typeof section.title !== "string") {
          throw new TypeError(`"${section.id}" needs a valid id and a text title.`);
        }
        addToSlot("sidebar.sections", section.id, `Its sidebar section ${section.title}`, () => (
          <PluginSidebarSection title={section.title} component={section.component} />
        ));
      },
    },
    messages: {
      addAction: (action) => addButton("message.actions", action),
    },
    assetUrl: (name) => {
      const cached = assetUrls.get(name);
      if (cached !== undefined) return cached;
      const url = fetchPluginFile(
        environmentId,
        plugin,
        `/assets/${name.split("/").map(encodeURIComponent).join("/")}`,
        signal,
      ).then((file) => {
        if (file._tag !== "Loaded") {
          throw new Error(file._tag === "Failed" ? file.message : `${pluginId} unloaded.`);
        }
        const objectUrl = URL.createObjectURL(new Blob([file.bytes], { type: file.contentType }));
        track(() => URL.revokeObjectURL(objectUrl));
        return objectUrl;
      });
      assetUrls.set(name, url);
      // A failed fetch is asked again next time instead of failing for the plugin's lifetime.
      url.catch(() => {
        if (assetUrls.get(name) === url) assetUrls.delete(name);
      });
      return url;
    },
    markdown: {
      registerCodeBlock: (renderer) => {
        if (!CODE_LANGUAGE.test(renderer.language) || BUILT_IN_LANGUAGES.has(renderer.language)) {
          throw new TypeError(`"${renderer.language}" is not a language plugins can draw.`);
        }
        track(registerPluginCodeBlock(renderer.language, { component: renderer.component, owner }));
      },
    },
    timeline: {
      registerToolRenderer: (renderer) => {
        // The tool's own name, as the server half registered it, without the `plg_` prefix.
        if (
          typeof renderer.tool !== "string" ||
          !TOOL_NAME.test(renderer.tool) ||
          renderer.tool.startsWith(`plg_${pluginId}_`)
        ) {
          throw new TypeError(
            `"${String(renderer.tool)}" is not a tool name this plugin registers. Use the name given to api.mcp.registerTool, without plg_<id>_.`,
          );
        }
        track(
          registerPluginToolRenderer({
            environmentId,
            toolName: `plg_${pluginId}_${renderer.tool}`,
            component: renderer.component,
            owner,
          }),
        );
      },
    },
    ui: {
      replace: (part, component) => {
        track(registerPluginReplacement(part, component, owner));
      },
      addTo: (slot, component) => {
        additions += 1;
        addToSlot(slot, `ui-${additions}`, `Its addition to ${slot}`, component);
      },
    },
    injectStyles: (css) => {
      const style = document.createElement("style");
      style.dataset.plugin = pluginId;
      style.textContent = css;
      document.head.append(style);
      track(() => style.remove());
    },
    navigate: (path) => {
      if (!path.startsWith("/")) throw new TypeError(`"${path}" is not an app path.`);
      if (active()) navigate(path);
    },
    toast: (message) => {
      if (
        typeof message.title !== "string" ||
        (message.description !== undefined && typeof message.description !== "string") ||
        (message.type !== undefined && !TONES.has(message.type))
      ) {
        throw new TypeError("A toast needs a text title, text description and a known type.");
      }
      if (!active()) return;
      toastManager.add({
        type: message.type ?? "info",
        title: message.title,
        ...(message.description === undefined ? {} : { description: message.description }),
      });
    },
    onDeactivate: (cleanup) => {
      track(cleanup);
    },
  };
}

interface LoadedPlugin {
  /** Version and start revision: a change of either loads the bundle again. */
  readonly key: string;
  readonly cleanups: Set<() => void>;
  readonly abort: AbortController;
  disposed: boolean;
}

// The server gives `activate` 30 seconds; a bundle that never loads or settles fails the same way
// instead of holding up every other plugin behind it.
const WEB_PLUGIN_DEADLINE_MS = 30_000;

const withDeadline = async <A,>(work: Promise<A>, what: string) => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`${what} took longer than 30 seconds.`)),
      WEB_PLUGIN_DEADLINE_MS,
    );
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
};

const DOWNLOAD_RETRY_DELAYS_MS = [1_000, 5_000, 30_000];

const delay = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resume) => {
    const timer = setTimeout(resume, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resume();
      },
      { once: true },
    );
  });

const loadKey = (plugin: PluginState) => `${plugin.version ?? ""}:${plugin.revision ?? ""}`;

const runCleanups = (cleanups: Iterable<() => void>) => {
  for (const cleanup of [...cleanups].toReversed()) {
    try {
      cleanup();
    } catch {
      // A plugin's cleanup must not keep the others from running.
    }
  }
};

/**
 * Runs the web halves of one environment's plugins in this page. `reconcile` loads and unloads
 * them to match a plugin list; each plugin fails alone, and its failure is recorded for the
 * Plugins page until it loads again, is removed, or the loader stops.
 */
export function createPluginLoader(environmentId: EnvironmentId, navigate: (path: string) => void) {
  installHostModules();
  const shortcutHandlers: CommandHandlers = {};
  // Registered with the first plugin command, so key presses pay nothing until one exists.
  let stopShortcuts: (() => void) | undefined;
  const claimShortcutHandlers = () => {
    // A command registered after stop (a slow `activate`) must not add a scope nobody removes.
    if (!stopped) stopShortcuts ??= registerCommands(shortcutHandlers);
    return shortcutHandlers;
  };
  const loaded = new Map<string, LoadedPlugin>();
  // Plugins whose failure this loader recorded, so it can clear them however they leave.
  const failed = new Set<string>();
  let stopped = false;
  let firstRoundStarted = false;

  const setFailure = (pluginId: string, message: string | undefined) => {
    if (message === undefined) failed.delete(pluginId);
    else failed.add(pluginId);
    setPluginWebFailure(environmentId, pluginId, message);
  };

  const unload = (pluginId: string) => {
    const plugin = loaded.get(pluginId);
    if (plugin === undefined) return;
    loaded.delete(pluginId);
    // Also a part that threw while drawing, which `PluginRenderBoundary` records past `failed`.
    setFailure(pluginId, undefined);
    plugin.disposed = true;
    plugin.abort.abort();
    runCleanups(plugin.cleanups);
  };

  const load = async (plugin: PluginState) => {
    const entry: LoadedPlugin = {
      key: loadKey(plugin),
      cleanups: new Set(),
      abort: new AbortController(),
      disposed: false,
    };
    loaded.set(plugin.id, entry);
    // Cleared here rather than once `activate` resolves, so a part that throws while it awaits
    // keeps its note.
    setFailure(plugin.id, undefined);
    // Registrations that arrive after unload, from a slow `activate` or a later callback, are
    // undone at once instead of outliving the plugin.
    const track = (cleanup: () => void) => {
      if (entry.disposed) runCleanups([cleanup]);
      else entry.cleanups.add(cleanup);
      return () => {
        entry.cleanups.delete(cleanup);
      };
    };
    const signal = entry.abort.signal;
    let downloaded = false;
    try {
      let bundle: Uint8Array | undefined;
      for (const retryDelay of [...DOWNLOAD_RETRY_DELAYS_MS, undefined]) {
        const file = await fetchPluginFile(environmentId, plugin, "/web.js", signal);
        if (file._tag === "Aborted" || entry.disposed) return;
        if (file._tag === "Loaded") {
          bundle = file.bytes;
          break;
        }
        if (retryDelay === undefined || !file.passing) throw new Error(file.message);
        await delay(retryDelay, signal);
        if (entry.disposed) return;
      }
      if (bundle === undefined) return;
      downloaded = true;
      // A bundle's top-level `await` can hang too.
      const definition = await withDeadline(
        importBundle(new TextDecoder().decode(bundle)),
        "Loading the web bundle",
      );
      if (entry.disposed) return;
      await withDeadline(
        Promise.resolve(
          definition.activate(
            makeWebPluginApi({
              environmentId,
              plugin,
              track,
              shortcutHandlers: claimShortcutHandlers,
              navigate,
              active: () => !stopped && !entry.disposed,
              signal,
            }),
          ),
        ),
        "Starting the web half",
      );
    } catch (error) {
      // A load that was replaced or stopped meanwhile has nothing to report.
      if (entry.disposed) return;
      entry.disposed = true;
      entry.abort.abort();
      runCleanups(entry.cleanups);
      entry.cleanups.clear();
      // A download that still fails after its retries is tried again on the next plugin update. A
      // bundle that downloaded and then failed stays in `loaded`, so it waits for the plugin to
      // restart instead of failing again on every change.
      if (!downloaded) loaded.delete(plugin.id);
      setFailure(plugin.id, errorText(error));
      // Only the plugin's own failures reach agents. A failed download is this client's network,
      // and clients that each report a different one would republish the list back and forth.
      if (downloaded) reportWebFailure(environmentId, plugin, errorText(error));
    }
  };

  return {
    /**
     * Loads the active web plugins of `plugins` and unloads the rest. Returns each load it
     * started; they are not awaited, so a plugin that hangs until its deadline holds back neither
     * the others nor the next change.
     */
    reconcile: (plugins: ReadonlyArray<PluginState>) => {
      if (stopped) return [];
      const wanted = new Map<string, PluginState>(
        plugins.filter(isLoadableWebPlugin).map((plugin) => [plugin.id, plugin]),
      );
      for (const [pluginId, plugin] of loaded) {
        const want = wanted.get(pluginId);
        if (want === undefined || loadKey(want) !== plugin.key) unload(pluginId);
      }
      for (const pluginId of failed) {
        if (!wanted.has(pluginId)) setFailure(pluginId, undefined);
      }
      const loads = [...wanted.values()].filter((plugin) => !loaded.has(plugin.id)).map(load);
      if (!firstRoundStarted) {
        firstRoundStarted = true;
        void Promise.allSettled(loads).then(releaseDesktopPluginCommands);
      }
      return loads;
    },
    stop: () => {
      stopped = true;
      for (const pluginId of loaded.keys()) unload(pluginId);
      for (const pluginId of failed) setFailure(pluginId, undefined);
      stopShortcuts?.();
    },
  };
}

export type PluginLoader = ReturnType<typeof createPluginLoader>;
