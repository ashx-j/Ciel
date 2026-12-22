import type { OrchestrationV2TurnItem } from "@t3tools/contracts";
import type { ReactNode } from "react";

import type { JsonObject, JsonValue } from "./shared.ts";

/** Anything React can draw: an element, text, or null for nothing. */
export type WebPluginNode = ReactNode;

/**
 * A React function component. Only React's types are needed: build with
 * `@ciel/plugin-sdk/vite` so the bundle uses Ciel's React instead of its own copy.
 */
export type WebPluginComponent<Props = Record<string, never>> = (props: Props) => WebPluginNode;

export interface WebPluginRightPanel {
  /** Unique within the plugin. Letters, digits, `_` and `-`. */
  readonly name: string;
  /** Shown on the panel's tab and in the panel's add menu. */
  readonly title: string;
  /** Rendered in the right panel of the thread the user opened it in. */
  readonly component: WebPluginComponent<{ readonly threadId: string }>;
}

export interface WebPluginCommand {
  /**
   * Unique within the plugin: lowercase letters, digits and hyphens. Keybindings name the command
   * `plugin.<pluginId>.<id>`.
   */
  readonly id: string;
  /** Shown in the command palette. */
  readonly title: string;
  /** Extra words the command palette matches. */
  readonly keywords?: ReadonlyArray<string>;
  /**
   * Desktop app only; ignored in a browser. On Windows and Linux, Ciel quits when its last window
   * closes, and the tray icon and global shortcuts go with it. On macOS they stay.
   */
  readonly desktop?: {
    /**
     * Lists the command under Plugins in the macOS menu bar. Windows and Linux show no app menu, so
     * there the tray, a global shortcut or the command palette is the way in.
     */
    readonly menu?: boolean;
    /**
     * Lists the command in a tray icon's menu, which brings Ciel to the front when picked. The
     * icon shows only while some command asks for it. The plugin's name joins the title only when
     * 2 commands share a title.
     */
    readonly tray?: boolean;
    /**
     * An Electron accelerator, such as `CommandOrControl+Shift+Y`, that runs the command from any
     * app; Ciel stays in the background unless it has no window. Needs Ctrl or Alt, or Command on
     * macOS, the only place Command and Super work. F13 to F24 and media keys need none. Refused
     * with a notice when another app, another command or SnapShot holds it, and on Wayland.
     */
    readonly globalShortcut?: string;
  };
  readonly run: () => void | Promise<void>;
}

/**
 * Where the user acted. `threadId` is null in a new thread, which the server doesn't know until
 * its first message, and `projectId` is null where no project is chosen yet.
 */
export interface WebPluginThreadContext {
  readonly threadId: string | null;
  readonly projectId: string | null;
}

export interface WebPluginSlashCommand {
  /** Typed after `/` in the composer: lowercase letters, digits and hyphens. */
  readonly name: string;
  readonly description: string;
  /** Runs when the user picks the command; the typed `/name` is removed from the composer first. */
  readonly run: (context: WebPluginThreadContext) => void | Promise<void>;
}

export interface WebPluginBanner {
  readonly title: string;
  readonly description?: string;
  readonly variant?: "info" | "success" | "warning" | "error";
}

export interface WebPluginToolRenderer {
  /** The name the server half passed to `mcp.registerTool`. */
  readonly tool: string;
  /** Replaces the tool call's details in the timeline. `output` is the tool's text result. */
  readonly component: WebPluginComponent<{
    readonly input: unknown;
    readonly output: string | null;
    readonly status: string;
  }>;
}

export interface WebPluginCodeBlockRenderer {
  /**
   * The fence language, such as `chart` for ```chart blocks. `mermaid`, `math` and the shell
   * languages Ciel can run are Ciel's own.
   */
  readonly language: string;
  /** Draws a closed fence in chat messages; while the fence is still streaming, it shows as code. */
  readonly component: WebPluginComponent<{ readonly code: string }>;
}

export interface WebPluginPage {
  /** Lowercase letters, digits and hyphens. The page opens at `/plugins/<pluginId>/<name>`. */
  readonly name: string;
  /** Shown in the page's header. */
  readonly title: string;
  readonly component: WebPluginComponent;
}

export interface WebPluginSidebarSection {
  /** Unique within the plugin: lowercase letters, digits and hyphens. */
  readonly id: string;
  /** Shown above the section. */
  readonly title: string;
  /** Drawn between the thread list and the sidebar's footer buttons. Keep it short. */
  readonly component: WebPluginComponent;
}

/** A button or menu item a plugin adds to one of Ciel's own toolbars or menus. */
export interface WebPluginAction<Context> {
  /** Unique within the plugin and the place it is added: lowercase letters, digits and hyphens. */
  readonly id: string;
  /** The menu item's label, or the button's tooltip and accessible name. */
  readonly title: string;
  /** The button's icon, about 16px. Buttons without one show Ciel's plugin icon. Menus ignore it. */
  readonly icon?: WebPluginComponent;
  readonly run: (context: Context) => void | Promise<void>;
}

/** The message a message action was used on. */
export interface WebPluginMessage {
  readonly threadId: string;
  readonly projectId: string | null;
  readonly messageId: string;
  readonly role: "user" | "assistant";
  /** The message's text as shown, in Markdown. */
  readonly text: string;
}

/** What a thread looks like in the sidebar. */
export interface WebPluginThread {
  readonly id: string;
  readonly title: string;
  /** The sidebar's status for the thread. */
  readonly status:
    | "approval"
    | "input"
    | "request"
    | "preparing"
    | "working"
    | "waiting"
    | "failed"
    | "limited"
    | "ready";
  readonly projectId: string | null;
}

/**
 * Places in Ciel's own UI where `ui.addTo` draws a plugin's component, with the props it gets
 * there. Several plugins can add to the same place; each draws in the order it was added.
 */
export interface WebPluginSlots {
  /** Small controls after the thread's title in its header. */
  readonly "thread.header": { readonly threadId: string; readonly projectId: string | null };
  /** Small controls beside the composer's attach button. */
  readonly "composer.buttons": WebPluginThreadContext;
  /** Small controls among the actions under each user and assistant message. */
  readonly "message.actions": WebPluginMessage;
  /** The sidebar between the thread list and its footer buttons. */
  readonly "sidebar.sections": Record<string, never>;
}

/**
 * Ciel's own parts a plugin can draw its own way with `ui.replace`. Each piece is a React element
 * Ciel has already wired up: place it, wrap it or leave it out. `original` is Ciel's own drawing.
 */
export interface WebPluginParts {
  /**
   * The row under the composer's text box. While no provider is available, `model` offers to open
   * provider settings and `effort` and `access` draw nothing. Only Ciel's own row folds the
   * controls into a menu as it narrows; pieces placed elsewhere keep their full width.
   */
  readonly "composer.controls": {
    readonly original: WebPluginNode;
    /** The attach button, or null where the composer offers no attachments. */
    readonly attach: WebPluginNode;
    /** Ciel's grouped model, effort and permissions controls. */
    readonly controls: WebPluginNode;
    /** A picker that only chooses the model. */
    readonly model: WebPluginNode;
    /** The reasoning effort picker; draws nothing when the model has no options. */
    readonly effort: WebPluginNode;
    /** The permissions picker, always labelled. */
    readonly access: WebPluginNode;
    /** Send, stop and the other primary actions. */
    readonly actions: WebPluginNode;
    /** What plugins added to `composer.buttons`; draws nothing when there is none. */
    readonly buttons: WebPluginNode;
  };
  /** An assistant message's text in the timeline, drawn as Markdown. */
  readonly "message.assistant": {
    readonly original: WebPluginNode;
    /** The message's Markdown, growing while it streams. */
    readonly text: string;
    readonly messageId: string;
    /** Null outside a thread. */
    readonly threadId: string | null;
    readonly streaming: boolean;
  };
  /** A user message's text in the timeline, drawn as Markdown. */
  readonly "message.user": {
    readonly original: WebPluginNode;
    /** The message's Markdown. Each chip in it is a link to a `t3-context:` address. */
    readonly text: string;
    readonly messageId: string;
    /** Null outside a thread. */
    readonly threadId: string | null;
  };
  /** The details shown when a tool call, command or other step of an agent's work is expanded. */
  readonly "timeline.item": {
    readonly original: WebPluginNode;
    /**
     * The step as Ciel sends it to clients. `type` names the kind, such as `command_execution`,
     * `file_change`, `web_search` or `dynamic_tool`, and narrows the other fields.
     */
    readonly item: OrchestrationV2TurnItem;
    /**
     * The step's text output, when Ciel has it as text. A command's output streams instead, so for
     * commands this is null where `commandOutput` draws it.
     */
    readonly output: string | null;
    /** Ciel's live output panel for a command, or null for other steps. */
    readonly commandOutput: WebPluginNode;
  };
  /** The file diffs in the diff panel. */
  readonly "diff.view": {
    readonly original: WebPluginNode;
    /** The selection's unified diff, or null while Ciel loads it file by file. */
    readonly patch: string | null;
  };
  /** The frame Settings and Usage open in. Ciel draws a large window over the thread. */
  readonly "app.pageFrame": {
    readonly original: WebPluginNode;
    /**
     * The page itself, with its section list, header and close button. Its close button closes
     * the page; Esc is up to the frame the plugin draws.
     */
    readonly content: WebPluginNode;
    /**
     * The page in place of the thread, beside the sidebar, without its section list: draw `nav`
     * here, or `app.sidebar`'s `nav` in the sidebar. Esc goes back. Its header is the window's
     * title bar row, with room for the window controls, and its close button hides while the
     * sidebar beside it shows `app.sidebar`'s `back`.
     */
    readonly page: WebPluginNode;
    /** The page's section list, such as Settings' sections and search; null when it has none. */
    readonly nav: WebPluginNode;
    /** Which page this is. Compare this, not `label`, which is text for people. */
    readonly kind: "settings" | "usage";
    /** The page's name as shown, such as `Settings`. */
    readonly label: string;
    /** Goes back to where the page was opened. */
    readonly close: () => void;
  };
  /**
   * The sidebar's content, on wide screens and in the phone's sheet. To give a page shown through
   * `app.pageFrame`'s `page` its own sidebar, draw `nav` in place of `threads` and `back` in place
   * of `footer`.
   */
  readonly "app.sidebar": {
    readonly original: WebPluginNode;
    /** The top row: the Ciel name, back and forward buttons, and the toggle on phones. */
    readonly header: WebPluginNode;
    /** The thread list with its search row, and what plugins added to `sidebar.sections`. */
    readonly threads: WebPluginNode;
    /** The bottom row: Settings and the other page buttons, and Ciel's update button. */
    readonly footer: WebPluginNode;
    /** `footer` with a Back button in place of its page buttons. */
    readonly back: WebPluginNode;
    /** Ciel's update button and update notices alone; `footer` and `back` already have them. */
    readonly update: WebPluginNode;
    /** The open page's section list, made for the sidebar, while `page` is `settings`; else null. */
    readonly nav: WebPluginNode;
    /** The page shown through `app.pageFrame`'s `page` beside the sidebar, otherwise null. */
    readonly page: "settings" | "usage" | null;
  };
}

/** What a web plugin's `activate` receives. Everything is released when the plugin unloads. */
export interface WebPluginApi {
  readonly version: 1;
  readonly id: string;
  /** The environment whose server this plugin was loaded from: the machine the app runs on. */
  readonly environmentId: string;
  readonly rpc: {
    /**
     * Calls a method the plugin's server half registered. A failure rejects with the server's
     * reason, such as the message the handler threw.
     */
    readonly invoke: (method: string, input?: JsonValue) => Promise<JsonValue>;
    /** Follows a channel the plugin's server half publishes to; returns the unsubscribe function. */
    readonly subscribe: (channel: string, onValue: (value: JsonValue) => void) => () => void;
  };
  readonly rightPanel: {
    readonly register: (panel: WebPluginRightPanel) => void;
  };
  /**
   * The plugin's settings on its environment, as the Plugins page sees them: only saved fields,
   * with a secret that holds a value read as the server's redaction marker.
   */
  readonly settings: {
    readonly get: () => Promise<JsonObject>;
    /**
     * Saves `patch` over the saved settings at the top level, checked against `settingsSchema`
     * like a save from the Plugins page; `null` resets a key to its default. Needs a client that
     * may change settings.
     */
    readonly update: (patch: JsonObject) => Promise<void>;
    /**
     * Yields the settings as `get` reads them, first the current ones and then after each change,
     * until the plugin unloads. Unlike the server half's `changes`, it starts with the current
     * settings, so a change between a `get` and this call is never missed.
     */
    readonly changes: () => AsyncIterable<JsonObject>;
    /**
     * Shows on the Plugins page in place of the generated settings form. On a plugin installed on
     * several machines it changes this machine's copy, and the generated form, when the schema
     * has fields, stays below it for every copy.
     */
    readonly registerPanel: (component: WebPluginComponent) => void;
  };
  readonly commands: {
    /** Adds a command to the command palette that users can also bind to a key. */
    readonly register: (command: WebPluginCommand) => void;
  };
  readonly composer: {
    /**
     * Shows a banner above the composer in every thread of this environment until it is hidden,
     * the user dismisses it, or the plugin unloads. Returns the function that hides it.
     */
    readonly showBanner: (banner: WebPluginBanner) => () => void;
    /** Adds a command to the composer's `/` menu. */
    readonly registerSlashCommand: (command: WebPluginSlashCommand) => void;
    /**
     * Offers items in the composer's `@` menu, matched against what the user types. A picked item
     * shows as a chip, and the agent gets its `text`, as it is when the message is sent, beside
     * the message. Each call replaces the plugin's list; past 500 items the rest are left out.
     */
    readonly setMentionItems: (
      items: ReadonlyArray<{
        /** Unique within the plugin. */
        readonly id: string;
        readonly label: string;
        readonly description?: string;
        /**
         * What the agent reads for the chip, up to 30,000 characters, or fewer when much of it
         * is control characters such as ANSI codes. The rest is cut.
         */
        readonly text: string;
      }>,
    ) => void;
    /** Adds a button beside the composer's attach button. */
    readonly addButton: (button: WebPluginAction<WebPluginThreadContext>) => void;
  };
  readonly threads: {
    /**
     * The thread as the sidebar shows it, or null while it is unknown here. A React hook: call it
     * in a component, which redraws when the thread changes.
     */
    readonly useThread: (threadId: string) => WebPluginThread | null;
    /**
     * Adds an item to the thread's actions menu, in its header, on right-click in the sidebar and
     * in the command palette.
     */
    readonly addMenuItem: (
      item: WebPluginAction<{ readonly threadId: string; readonly projectId: string | null }>,
    ) => void;
    /** Adds an icon button to the thread's header, after its title. */
    readonly addHeaderButton: (
      button: WebPluginAction<{ readonly threadId: string; readonly projectId: string | null }>,
    ) => void;
    /**
     * Shows a short badge on the thread's sidebar row and in its header, or removes it with
     * `null`. Each plugin has one badge per thread; badges go away when the plugin unloads.
     */
    readonly setBadge: (
      threadId: string,
      badge: {
        readonly label: string;
        readonly tone?: "info" | "success" | "warning" | "error";
      } | null,
    ) => void;
  };
  readonly pages: {
    /**
     * Adds a full page beside the sidebar, in place of the thread, until the plugin unloads.
     * Open it with `navigate("/plugins/<pluginId>/<name>")`, or from outside the app with a
     * `ciel://plugins/<pluginId>/<name>` link, which opens the desktop app on it.
     */
    readonly register: (page: WebPluginPage) => void;
  };
  readonly sidebar: {
    /** Adds a titled section to the sidebar, under the thread list. */
    readonly addSection: (section: WebPluginSidebarSection) => void;
  };
  readonly messages: {
    /** Adds a button to the actions shown under each user and assistant message. */
    readonly addAction: (action: WebPluginAction<WebPluginMessage>) => void;
  };
  /**
   * A URL for a file in the plugin's `assets/` folder, such as `icon.svg`, usable in `src` and
   * `href`. It stays valid until the plugin unloads. The desktop app loads no stylesheet from it;
   * pass CSS to `injectStyles`.
   */
  readonly assetUrl: (name: string) => Promise<string>;
  readonly markdown: {
    readonly registerCodeBlock: (renderer: WebPluginCodeBlockRenderer) => void;
  };
  readonly timeline: {
    /** Draws this plugin's agent tool calls in the timeline instead of the generic view. */
    readonly registerToolRenderer: (renderer: WebPluginToolRenderer) => void;
  };
  readonly ui: {
    /**
     * Draws one of Ciel's parts until the plugin unloads. When several plugins replace the same
     * part, the one whose id sorts first wins. If the component throws, Ciel draws its own part.
     */
    readonly replace: <Part extends keyof WebPluginParts>(
      part: Part,
      component: WebPluginComponent<WebPluginParts[Part]>,
    ) => void;
    /**
     * Draws a component in one of Ciel's places until the plugin unloads. If it throws, the place
     * goes on without it.
     */
    readonly addTo: <Slot extends keyof WebPluginSlots>(
      slot: Slot,
      component: WebPluginComponent<WebPluginSlots[Slot]>,
    ) => void;
  };
  /**
   * Adds a stylesheet until the plugin unloads. Rules that reach Ciel's own elements restyle the
   * app; the selectors in the theme guide stay stable, and others can stop matching when Ciel
   * changes its markup.
   */
  readonly injectStyles: (css: string) => void;
  /** Opens a path in the app, such as `/settings/plugins`. */
  readonly navigate: (path: string) => void;
  readonly toast: (message: {
    readonly title: string;
    readonly description?: string;
    readonly type?: "info" | "success" | "warning" | "error";
  }) => void;
  /** Runs when the plugin is disabled, reloaded or unloaded. */
  readonly onDeactivate: (cleanup: () => void) => void;
}

export interface WebPluginDefinition {
  readonly activate: (api: WebPluginApi) => void | Promise<void>;
}

/** `@effect/atom-react` exports Ciel shares with web plugins. Other exports are not available. */
export const HOST_ATOM_REACT_EXPORTS = [
  "RegistryContext",
  "useAtomMount",
  "useAtomRefresh",
  "useAtomSet",
  "useAtomSubscribe",
  "useAtomValue",
] as const;

/** Components Ciel shares with web plugins through `@ciel/plugin-sdk/ui`. */
export const HOST_UI_EXPORTS = [
  "Badge",
  "Button",
  "Checkbox",
  "Dialog",
  "DialogClose",
  "DialogDescription",
  "DialogFooter",
  "DialogHeader",
  "DialogPanel",
  "DialogPopup",
  "DialogTitle",
  "DialogTrigger",
  "Empty",
  "EmptyContent",
  "EmptyDescription",
  "EmptyHeader",
  "EmptyMedia",
  "EmptyTitle",
  "Input",
  "Label",
  "Menu",
  "MenuCheckboxItem",
  "MenuGroup",
  "MenuGroupLabel",
  "MenuItem",
  "MenuPopup",
  "MenuRadioGroup",
  "MenuRadioItem",
  "MenuSeparator",
  "MenuTrigger",
  "Select",
  "SelectGroup",
  "SelectGroupLabel",
  "SelectItem",
  "SelectPopup",
  "SelectTrigger",
  "SelectValue",
  "Switch",
  "Tabs",
  "TabsList",
  "TabsPanel",
  "TabsTab",
  "Textarea",
  "Tooltip",
  "TooltipPopup",
  "TooltipTrigger",
] as const;

/** Types a web plugin. The ESM bundle's default export is the result. */
export const defineWebPlugin = (definition: WebPluginDefinition): WebPluginDefinition => definition;
