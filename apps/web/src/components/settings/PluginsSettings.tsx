import { RegistryContext, useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type EnvironmentId,
  PRIMARY_LOCAL_ENVIRONMENT_ID,
  type PluginState,
} from "@t3tools/contracts";
import { AsyncResult, Atom } from "effect/reactivity";
import { T, useGT, Var } from "gt-react";
import {
  ChevronUpIcon,
  DownloadIcon,
  FolderDownIcon,
  InfoIcon,
  RotateCwIcon,
  SlidersHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import {
  type DragEvent,
  type ReactNode,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";

import { isLocalEnvironmentDisabled } from "../../localEnvironment";
import { cn } from "../../lib/utils";
import { pluginHostEnvironmentIdAtom } from "../../plugins/pluginHost";
import {
  pluginContributionKey,
  pluginSettingsPanelAtom,
  pluginWebFailureAtom,
} from "../../plugins/pluginRegistry";
import {
  droppedFolders,
  type PluginFolder,
  type PluginFolderFile,
  pickedFolder,
  pluginFolderServerPath,
} from "../../plugins/pluginFolders";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { type EnvironmentPresentation, usePrimaryEnvironmentId } from "../../state/environments";
import { pluginEnvironment } from "../../state/plugins";
import { formatEnvironmentQueryError } from "../../state/query";
import { readPreparedConnection } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { folderDropTarget } from "../chat/folderDrop";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Collapsible, CollapsiblePanel } from "../ui/collapsible";
import {
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { Popover, PopoverClose, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { Switch } from "../ui/switch";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { PluginSettingsRows } from "./PluginSettingsEditor";
import {
  PLUGIN_ACTIONS,
  type PluginAction,
  type PluginCopy,
  type PluginPermissions,
  type PluginTarget,
  pluginActionTargets,
  pluginProblems,
  pluginRows,
  updateLabel,
} from "./PluginsSettings.logic";
import { pluginSettingsForm } from "./pluginSettingsForm";
import { useSettingsScope } from "./SettingsScopeContext";
import { settingsScopeEnvironmentLabel } from "./settingsScopeAxis";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

const PLUGIN_ACTION_COMMANDS = {
  enable: pluginEnvironment.setPluginEnabled,
  reload: pluginEnvironment.reloadPlugin,
  update: pluginEnvironment.updatePlugin,
  install: pluginEnvironment.installPluginFiles,
  remove: pluginEnvironment.uninstallPlugin,
  settings: pluginEnvironment.updatePluginSettings,
  checkUpdates: pluginEnvironment.checkPluginUpdates,
  agentTools: pluginEnvironment.setAgentTools,
  rescan: pluginEnvironment.rescanPlugins,
} satisfies Record<
  PluginAction,
  { readonly permissionAtom: (environmentId: EnvironmentId) => Atom.Atom<boolean> }
>;

const pluginPermissionsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make(
    (get): ReadonlySet<PluginAction> =>
      new Set(
        PLUGIN_ACTIONS.filter((action) =>
          get(PLUGIN_ACTION_COMMANDS[action].permissionAtom(environmentId)),
        ),
      ),
  ),
);
const pluginPermissionsListAtom = environmentAtomList(
  "web-plugin-permissions",
  pluginPermissionsAtom,
);
// The host's list is the one the plugin host follower already reads, so it opens no new stream.
const pluginListsAtom = environmentAtomList("web-plugin-lists", (environmentId) =>
  pluginEnvironment.pluginsLive({ environmentId, input: {} }),
);

const runsPlugins = (environment: EnvironmentPresentation) =>
  environment.connection.phase === "connected" &&
  environment.serverConfig?.environment.capabilities.plugins === true;

/** Settings → Plugins: the plugins of every machine in the settings scope that runs them. */
export function PluginsSettings() {
  const { environments } = useSettingsScope();
  const hostEnvironmentId = useAtomValue(pluginHostEnvironmentIdAtom);
  // This app's machine comes first: installs start there, see `usePluginInstaller`.
  const targets = environments
    .filter(runsPlugins)
    .map((environment): PluginTarget => ({
      environmentId: environment.environmentId,
      label: settingsScopeEnvironmentLabel(environment, environments),
    }))
    .toSorted(
      (a, b) =>
        Number(b.environmentId === hostEnvironmentId) -
        Number(a.environmentId === hostEnvironmentId),
    );
  if (targets.length === 0) {
    return (
      <SettingsPageContainer>
        <PluginsUnavailable environments={environments} />
      </SettingsPageContainer>
    );
  }
  return <PluginsPage targets={targets} hostEnvironmentId={hostEnvironmentId} />;
}

function PluginsUnavailable({
  environments,
}: {
  readonly environments: ReadonlyArray<EnvironmentPresentation>;
}) {
  const gt = useGT();
  const [only, ...others] = environments;
  const disconnected =
    only !== undefined &&
    others.length === 0 &&
    (only.connection.phase !== "connected" || only.serverConfig === null);
  return (
    <SettingsSection title={gt("Plugins")}>
      <SettingsRow
        title={disconnected ? gt("Machine disconnected") : gt("Plugins are not available")}
        description={
          disconnected
            ? gt("Reconnect {machine} to manage its plugins.", { machine: only.label })
            : gt("No machine here runs a Ciel server with plugins turned on.")
        }
      />
    </SettingsSection>
  );
}

/** Runs one change on several machines: busy while it runs, then each machine's failure. */
function useBulkAction(labelled: boolean) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<ReadonlyArray<string>>([]);
  const run = async <Copy extends PluginTarget>(
    copies: ReadonlyArray<Copy>,
    action: (copy: Copy) => Promise<AtomCommandResult<unknown, unknown>>,
  ) => {
    setBusy(true);
    setProblems([]);
    const results = await Promise.all(
      copies.map(async (copy) => ({ copy, result: await action(copy) })),
    );
    const found = results.flatMap(({ copy, result }) => {
      if (result._tag === "Success") return [];
      const error = squashAtomCommandFailure(result);
      const message = error instanceof Error ? error.message : gt("The change failed.");
      return [labelled ? `${copy.label}: ${message}` : message];
    });
    setBusy(false);
    setProblems(found);
    return found.length === 0;
  };
  return { busy, problems, run, clearProblems: () => setProblems([]) };
}

function Problems({ problems }: { readonly problems: ReadonlyArray<string> }) {
  if (problems.length === 0) return null;
  return (
    <ul className="mt-2 space-y-1 text-destructive text-xs">
      {problems.map((problem) => (
        <li key={problem}>{problem}</li>
      ))}
    </ul>
  );
}

/** Lists the plugins in view. Plugin folders dropped anywhere on it are installed. */
function PluginsPage({
  targets,
  hostEnvironmentId,
}: {
  readonly targets: ReadonlyArray<PluginTarget>;
  readonly hostEnvironmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const key = environmentIdsKey(targets.map((target) => target.environmentId));
  const permissionsList = useAtomValue(pluginPermissionsListAtom(key));
  const permissions: PluginPermissions = new Map(
    targets.map((target, index) => [target.environmentId, permissionsList[index] ?? new Set()]),
  );
  const installer = usePluginInstaller(targets, permissions, hostEnvironmentId);
  const [adding, setAdding] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const canInstall = installer.targets.length > 0;
  const isFileDrag = (event: DragEvent) => event.dataTransfer.types.includes("Files");
  return (
    <SettingsPageContainer>
      {/* Drops on the Add plugin dialog land here too: React bubbles events out of portals. */}
      <div
        className={cn(
          "-m-3 flex flex-col gap-8 rounded-xl p-3",
          dragActive &&
            "bg-primary/5 outline-2 -outline-offset-2 outline-primary/60 outline-dashed",
        )}
        onDragEnter={(event) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          setDragActive(canInstall);
        }}
        onDragOver={(event) => {
          if (!isFileDrag(event)) return;
          // Taken even without permission, so the browser doesn't open the folder instead.
          event.preventDefault();
          event.dataTransfer.dropEffect = canInstall ? "copy" : "none";
          setDragActive(canInstall);
        }}
        onDragLeave={(event) => {
          if (!isFileDrag(event)) return;
          if (
            event.relatedTarget instanceof Node &&
            event.currentTarget.contains(event.relatedTarget)
          ) {
            return;
          }
          setDragActive(false);
        }}
        onDrop={(event) => {
          if (!isFileDrag(event)) return;
          event.preventDefault();
          setDragActive(false);
          if (!canInstall) return;
          const folders = droppedFolders(event.dataTransfer, window.desktopBridge?.getPathForFile);
          void installer.installFolders(folders).then((installed) => installed && setAdding(false));
        }}
      >
        <PluginList
          targets={targets}
          permissions={permissions}
          hostEnvironmentId={hostEnvironmentId}
        >
          <SettingsRow
            title={gt("Add a plugin")}
            description={
              installer.installing === null
                ? gt("Drop a plugin folder here or use Add plugin. Install only plugins you trust.")
                : gt("Installing {name}…", { name: installer.installing })
            }
            control={
              <Button
                size="sm"
                variant="outline"
                disabled={installer.installing !== null || !canInstall}
                onClick={() => {
                  installer.clearProblems();
                  setAdding(true);
                }}
              >
                <T>Add plugin</T>
              </Button>
            }
          >
            <Problems problems={installer.problems} />
          </SettingsRow>
        </PluginList>
        <AddPluginDialog
          open={adding}
          onOpenChange={setAdding}
          installer={installer}
          dragActive={dragActive}
          hostEnvironmentId={hostEnvironmentId}
          refused={targets.filter((target) => !installer.targets.includes(target))}
        />
      </div>
    </SettingsPageContainer>
  );
}

type InstallOutcome = { readonly plugin: PluginState } | { readonly error: string };

// A Windows desktop whose own server runs in WSL hands that server WSL paths.
const primaryRunsInWsl = () =>
  window.desktopBridge
    ?.getLocalEnvironmentBootstraps()
    .some(
      (bootstrap) =>
        bootstrap.id === PRIMARY_LOCAL_ENVIRONMENT_ID &&
        typeof bootstrap.runningDistro === "string",
    ) === true;

/**
 * Installs plugins on the machines in view that allow it, this app's machine first. The app draws
 * plugin UI only from its own machine, so a plugin without server code or agent skills changes
 * nothing on the others and goes to the first machine only. A folder installs by its path where
 * the server shares this computer's disk, and is uploaded everywhere else.
 */
function usePluginInstaller(
  targets: ReadonlyArray<PluginTarget>,
  permissions: PluginPermissions,
  hostEnvironmentId: EnvironmentId | null,
) {
  const gt = useGT();
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  const installSource = useAtomCommand(pluginEnvironment.installPlugin, {
    label: "plugin install",
    reportFailure: false,
  });
  const upload = useAtomCommand(pluginEnvironment.uploadPluginFolder, {
    label: "plugin install",
    reportFailure: false,
  });
  const [installing, setInstalling] = useState<string | null>(null);
  const [problems, setProblems] = useState<ReadonlyArray<string>>([]);
  const cancelled = useRef<AbortController | null>(null);
  const { eligible } = pluginActionTargets(targets, permissions, "install");
  const several = targets.length > 1;

  const outcomeOf = (
    result: AtomCommandResult<
      { readonly plugin: PluginState } | { readonly error: string },
      unknown
    >,
  ): InstallOutcome => {
    if (result._tag === "Success") return result.value;
    const error = squashAtomCommandFailure(result);
    return { error: error instanceof Error ? error.message : gt("Could not install the plugin.") };
  };

  const installOnTargets = async (
    install: (target: PluginTarget) => Promise<InstallOutcome>,
    report: (problem: string) => void,
  ) => {
    const [main, ...others] = eligible;
    if (main === undefined) return report(gt("No machine here lets you install plugins."));
    const reportFailure = (target: PluginTarget, outcome: InstallOutcome) => {
      if ("error" in outcome) report(several ? `${target.label}: ${outcome.error}` : outcome.error);
    };
    const first = await install(main);
    if ("error" in first) return reportFailure(main, first);
    if (!first.plugin.hasServer && first.plugin.hasSkills !== true) {
      if (main.environmentId !== hostEnvironmentId) {
        report(
          gt(
            "{plugin} only changes the app, and this app shows plugin changes only from its own machine, so it does nothing on {machine}.",
            { plugin: first.plugin.name, machine: main.label },
          ),
        );
      }
      return;
    }
    const results = await Promise.all(others.map(install));
    results.forEach((outcome, index) => reportFailure(others[index]!, outcome));
  };

  // Resolves true when everything installed everywhere it should.
  const run = async (name: string, work: (report: (problem: string) => void) => Promise<void>) => {
    const found: Array<string> = [];
    const controller = new AbortController();
    cancelled.current = controller;
    setProblems([]);
    setInstalling(name);
    await work((problem) => found.push(problem));
    cancelled.current = null;
    setInstalling(null);
    setProblems(controller.signal.aborted ? [] : found);
    return found.length === 0 && !controller.signal.aborted;
  };

  const installFolder = async (folder: PluginFolder, report: (problem: string) => void) => {
    // Read once, and only if some machine needs the files.
    let files: Promise<ReadonlyArray<PluginFolderFile>> | undefined;
    const bridge = window.desktopBridge;
    await installOnTargets(async (target) => {
      const path = await pluginFolderServerPath(
        folder,
        folderDropTarget({
          localEnvironmentDisabled: isLocalEnvironmentDisabled(),
          environmentId: target.environmentId,
          primaryEnvironmentId,
          connection: readPreparedConnection(target.environmentId),
          isDesktopRenderer: bridge !== undefined,
          primaryRunsInWsl: primaryRunsInWsl(),
        }),
        bridge?.toLocalBackendPath,
      );
      if (path !== null) {
        return outcomeOf(
          await installSource({
            environmentId: target.environmentId,
            input: { source: { type: "path", path } },
          }),
        );
      }
      if (files === undefined) files = folder.read();
      const read = await files.then(
        (contents) => ({ contents }),
        (error: unknown) => ({
          error:
            error instanceof Error
              ? error.message
              : gt("Could not read {name}.", { name: folder.name }),
        }),
      );
      if ("error" in read) return read;
      return outcomeOf(
        await upload(
          { environmentId: target.environmentId, input: { files: read.contents } },
          { signal: cancelled.current?.signal },
        ),
      );
    }, report);
  };

  return {
    targets: eligible,
    installing,
    problems,
    clearProblems: () => setProblems([]),
    cancel: () => cancelled.current?.abort(),
    installFolders: (folders: ReadonlyArray<PluginFolder>) => {
      // Outside `run`, which would end the install in progress as far as the page can tell.
      if (installing !== null) {
        setProblems([
          gt("{name} is still installing. Add more once it's done.", { name: installing }),
        ]);
        return Promise.resolve(false);
      }
      if (folders.length === 0) {
        setProblems([gt("Drop a plugin's folder, not the files in it.")]);
        return Promise.resolve(false);
      }
      return run(folders.map((folder) => folder.name).join(", "), async (report) => {
        for (const folder of folders) {
          if (cancelled.current?.signal.aborted) return;
          setInstalling(folder.name);
          await installFolder(folder, report);
        }
      });
    },
    installGit: (url: string, ref: string) =>
      run(url, (report) =>
        installOnTargets(
          async (target) =>
            outcomeOf(
              await installSource({
                environmentId: target.environmentId,
                input: { source: { type: "git", url, ...(ref === "" ? {} : { ref }) } },
              }),
            ),
          report,
        ),
      ),
  };
}

function AddPluginDialog({
  open,
  onOpenChange,
  installer,
  dragActive,
  hostEnvironmentId,
  refused,
}: {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly installer: ReturnType<typeof usePluginInstaller>;
  readonly dragActive: boolean;
  readonly hostEnvironmentId: EnvironmentId | null;
  /** Machines in view where this session may not install plugins. */
  readonly refused: ReadonlyArray<PluginTarget>;
}) {
  const gt = useGT();
  const [url, setUrl] = useState("");
  const [ref, setRef] = useState("");
  const folderInput = useRef<HTMLInputElement>(null);
  const busy = installer.installing !== null;
  const [main] = installer.targets;
  const scopeNote =
    main === undefined
      ? gt("No machine here lets you install plugins.")
      : main.environmentId !== hostEnvironmentId
        ? gt(
            "Installs on {machine}, which isn't this app's machine. The app shows plugin changes only from its own machine, so a plugin with no server code or agent skills does nothing here.",
            { machine: main.label },
          )
        : installer.targets.length > 1
          ? gt(
              "Installs on every machine here that runs plugins. A plugin with no server code or agent skills only changes the app, so it goes to {machine} only.",
              { machine: main.label },
            )
          : gt("Installs on {machine}.", { machine: main.label });
  const submit = async () => {
    if (!(await installer.installGit(url.trim(), ref.trim()))) return;
    onOpenChange(false);
    setUrl("");
    setRef("");
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>
            <T>Add a plugin</T>
          </DialogTitle>
          <DialogDescription>
            {scopeNote}{" "}
            {refused.length === 0
              ? null
              : gt("Skips {machines}, where you can't install plugins.", {
                  machines: refused.map((target) => target.label).join(", "),
                })}{" "}
            <T>Plugins run with the same access as Ciel, so install only code you trust.</T>
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div
            className={cn(
              "flex flex-col items-center gap-1.5 rounded-lg border border-dashed px-4 py-6 text-center",
              dragActive ? "border-primary bg-primary/5" : "border-border",
            )}
          >
            <FolderDownIcon className="size-5 text-muted-foreground" />
            <p className="text-sm">
              {busy ? (
                gt("Installing {name}…", { name: installer.installing ?? "" })
              ) : (
                <T>Drop plugin folders here</T>
              )}
            </p>
            <p className="text-muted-foreground text-xs">
              <T>Ciel copies each one into its plugins folder.</T>
            </p>
            {busy ? (
              <Button className="mt-2" size="sm" variant="outline" onClick={installer.cancel}>
                <T>Cancel</T>
              </Button>
            ) : (
              <Button
                className="mt-2"
                size="sm"
                variant="outline"
                disabled={main === undefined}
                onClick={() => folderInput.current?.click()}
              >
                <T>Choose folder</T>
              </Button>
            )}
            <input
              ref={(input) => {
                // Not in React's input props; it makes the picker choose folders, not files.
                if (input !== null) input.webkitdirectory = true;
                folderInput.current = input;
              }}
              type="file"
              hidden
              onChange={(event) => {
                const folder = pickedFolder(
                  Array.from(event.currentTarget.files ?? []),
                  window.desktopBridge?.getPathForFile,
                );
                // Cleared so picking the same folder again still reports a change.
                event.currentTarget.value = "";
                if (folder === undefined) return;
                void installer
                  .installFolders([folder])
                  .then((installed) => installed && onOpenChange(false));
              }}
            />
          </div>
          <form
            className="space-y-3"
            onSubmit={(event) => {
              event.preventDefault();
              void submit();
            }}
          >
            <div className="space-y-1.5">
              <Label htmlFor="plugin-install-url">
                <T>Or install from a git repository</T>
              </Label>
              <Input
                id="plugin-install-url"
                value={url}
                placeholder="https://github.com/me/my-plugin.git"
                onChange={(event) => setUrl(event.target.value)}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="plugin-install-ref">
                <T>Branch or tag (optional)</T>
              </Label>
              <Input
                id="plugin-install-ref"
                value={ref}
                onChange={(event) => setRef(event.target.value)}
              />
            </div>
            <Button
              type="submit"
              size="sm"
              disabled={busy || main === undefined || url.trim() === ""}
            >
              {busy ? gt("Installing…") : gt("Install", { $context: "button, installs a plugin" })}
            </Button>
          </form>
          <Problems problems={installer.problems} />
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/**
 * The page's own settings, with `children` first, then each plugin once, however many machines
 * have it. Actions on a row go to every copy whose machine allows them.
 */
function PluginList({
  targets,
  permissions,
  hostEnvironmentId,
  children,
}: {
  readonly targets: ReadonlyArray<PluginTarget>;
  readonly permissions: PluginPermissions;
  readonly hostEnvironmentId: EnvironmentId | null;
  readonly children: ReactNode;
}) {
  const gt = useGT();
  const lists = useAtomValue(
    pluginListsAtom(environmentIdsKey(targets.map((target) => target.environmentId))),
  );
  const several = targets.length > 1;
  const remoteInView = targets.some((target) => target.environmentId !== hostEnvironmentId);
  const loaded = targets.map((target, index) => {
    const result = lists[index] ?? AsyncResult.initial(true);
    const value = AsyncResult.getOrElse(result, () => null);
    return {
      target,
      plugins: value?.plugins ?? null,
      agentTools: value?.agentTools,
      error: result._tag === "Failure" ? formatEnvironmentQueryError(result.cause) : null,
    };
  });
  const copies = loaded.flatMap(({ target, plugins }) =>
    (plugins ?? []).map((plugin): PluginCopy => ({ ...target, plugin })),
  );
  const rows = pluginRows(copies);
  const errors = loaded.flatMap(({ target, error }) =>
    error === null ? [] : [several ? `${target.label}: ${error}` : error],
  );
  const fromGit = copies.filter((copy) => copy.plugin.installSource?.type === "git");
  const agentTools = loaded.flatMap(({ target, agentTools: value }) =>
    value === undefined ? [] : [{ ...target, value }],
  );
  return (
    <>
      <SettingsSection title={gt("Plugins")} id="plugins">
        {children}
        {agentTools.length === 0 ? null : (
          <AgentToolsRow machines={agentTools} permissions={permissions} labelled={several} />
        )}
        {fromGit.length === 0 ? null : (
          <CheckPluginUpdates copies={fromGit} permissions={permissions} labelled={several} />
        )}
      </SettingsSection>
      {targets.map((target) =>
        permissions.get(target.environmentId)?.has("rescan") ? (
          <ScanPluginsFolder key={target.environmentId} environmentId={target.environmentId} />
        ) : null,
      )}
      <SettingsSection title={gt("Installed plugins")}>
        {errors.map((error) => (
          <SettingsRow key={error} title={gt("Could not load plugins")} description={error} />
        ))}
        {loaded.every(({ plugins, error }) => plugins === null && error === null) ? (
          <SettingsRow title={gt("Loading plugins…")} role="status" />
        ) : rows.length === 0 && errors.length === 0 ? (
          <SettingsRow
            title={gt("No plugins installed")}
            description={gt("Drop a plugin folder here to add it.")}
          />
        ) : (
          rows.map((row) => (
            <PluginRow
              key={row.key}
              copies={row.copies}
              shadowed={row.shadowed}
              labelled={several}
              remoteInView={remoteInView}
              permissions={permissions}
              hostEnvironmentId={hostEnvironmentId}
            />
          ))
        )}
      </SettingsSection>
    </>
  );
}

/** Has the server look at its plugins folder again, so folders copied there by hand are listed. */
function ScanPluginsFolder({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const registry = useContext(RegistryContext);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The server reads its plugins folder only when asked, so opening the page asks it.
  useEffect(() => {
    void runAtomCommand(
      registry,
      pluginEnvironment.rescanPlugins,
      { environmentId, input: {} },
      { label: "plugin folder scan", reportFailure: false, reportDefect: false },
    );
  }, [registry, environmentId]);
  return null;
}

/** Whether agents get the tools that list, install, check and change plugins. Off by default. */
function AgentToolsRow(props: {
  readonly machines: ReadonlyArray<PluginTarget & { readonly value: boolean }>;
  readonly permissions: PluginPermissions;
  readonly labelled: boolean;
}) {
  const gt = useGT();
  const setAgentTools = useAtomCommand(pluginEnvironment.setAgentTools, {
    label: "plugin tools for agents",
    reportFailure: false,
  });
  const bulk = useBulkAction(props.labelled);
  const { eligible } = pluginActionTargets(props.machines, props.permissions, "agentTools");
  return (
    <SettingsRow
      title={gt("Plugin tools for agents")}
      description={gt("Lets agents manage plugins. Changes need a thread in Full access.")}
      status={bulk.problems.length === 0 ? undefined : <Problems problems={bulk.problems} />}
      control={
        <Switch
          checked={props.machines.every((machine) => machine.value)}
          disabled={bulk.busy || eligible.length === 0}
          aria-label={gt("Plugin tools for agents")}
          onCheckedChange={(enabled) =>
            void bulk.run(eligible, (machine) =>
              setAgentTools({ environmentId: machine.environmentId, input: { enabled } }),
            )
          }
        />
      }
    />
  );
}

/** Checks plugins installed from git now; the server also checks once a day. */
function CheckPluginUpdates(props: {
  readonly copies: ReadonlyArray<PluginCopy>;
  readonly permissions: PluginPermissions;
  readonly labelled: boolean;
}) {
  const gt = useGT();
  const check = useAtomCommand(pluginEnvironment.checkPluginUpdates, {
    label: "plugin update check",
    reportFailure: false,
  });
  const update = useAtomCommand(pluginEnvironment.updatePlugin, {
    label: "plugin update",
    reportFailure: false,
  });
  const bulk = useBulkAction(props.labelled);
  const [checked, setChecked] = useState(false);
  const machines = [
    ...new Map(
      props.copies.map((copy) => [
        copy.environmentId,
        { environmentId: copy.environmentId, label: copy.label },
      ]),
    ).values(),
  ];
  const checkable = pluginActionTargets(machines, props.permissions, "checkUpdates").eligible;
  const outdated = props.copies.filter((copy) => copy.plugin.availableUpdate !== undefined);
  const updatable = pluginActionTargets(outdated, props.permissions, "update").eligible;
  const updates = new Set(outdated.map((copy) => copy.plugin.id)).size;
  return (
    <SettingsRow
      title={gt("Updates")}
      description={
        updates > 0
          ? gt(
              "{count, plural, =1 {1 plugin has an update.} other {{count} plugins have an update.}}",
              {
                count: updates,
              },
            )
          : checked
            ? gt("Plugins from git are up to date.")
            : gt("Plugins from git are checked once a day.")
      }
      status={bulk.problems.length === 0 ? undefined : <Problems problems={bulk.problems} />}
      control={
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            disabled={bulk.busy || checkable.length === 0}
            onClick={async () => {
              setChecked(
                await bulk.run(checkable, (machine) =>
                  check({ environmentId: machine.environmentId, input: {} }),
                ),
              );
            }}
          >
            <T>Check for updates</T>
          </Button>
          {updatable.length > 0 ? (
            <Button
              size="sm"
              disabled={bulk.busy}
              onClick={() =>
                void bulk.run(updatable, (copy) =>
                  update({
                    environmentId: copy.environmentId,
                    input: { pluginId: copy.plugin.id },
                  }),
                )
              }
            >
              <T>Update all</T>
            </Button>
          ) : null}
        </div>
      }
    />
  );
}

function PluginRow({
  copies,
  shadowed,
  labelled,
  remoteInView,
  permissions,
  hostEnvironmentId,
}: {
  readonly copies: ReadonlyArray<PluginCopy>;
  /** Another copy of this plugin is used instead, so the row only explains why. */
  readonly shadowed: boolean;
  /** Problems name their machine, because several are in view. */
  readonly labelled: boolean;
  /** A machine other than this app's is in view, so the row says where app changes run. */
  readonly remoteInView: boolean;
  readonly permissions: PluginPermissions;
  readonly hostEnvironmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const [first] = copies;
  const plugin = first?.plugin;
  const setEnabled = useAtomCommand(pluginEnvironment.setPluginEnabled, {
    label: "plugin enabled",
    reportFailure: false,
  });
  const reload = useAtomCommand(pluginEnvironment.reloadPlugin, {
    label: "plugin reload",
    reportFailure: false,
  });
  const uninstall = useAtomCommand(pluginEnvironment.uninstallPlugin, {
    label: "plugin removal",
    reportFailure: false,
  });
  const update = useAtomCommand(pluginEnvironment.updatePlugin, {
    label: "plugin update",
    reportFailure: false,
  });
  const bulk = useBulkAction(labelled);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Plugin UI loads from this app's machine only, so its settings panel and web failure do too.
  const hostKey =
    hostEnvironmentId === null ||
    plugin === undefined ||
    !copies.some((copy) => copy.environmentId === hostEnvironmentId)
      ? ""
      : pluginContributionKey(hostEnvironmentId, plugin.id);
  const localWebFailure = useAtomValue(pluginWebFailureAtom(hostKey));
  const panel = useAtomValue(pluginSettingsPanelAtom(hostKey));
  if (first === undefined || plugin === undefined) return null;
  const form = pluginSettingsForm(plugin.settingsSchema);
  const hasSettings = form.kind !== "none" || panel !== undefined;
  const targetsFor = (action: PluginAction, on: ReadonlyArray<PluginCopy> = copies) =>
    pluginActionTargets(on, permissions, action);
  const enable = targetsFor("enable");
  const reloadTargets = targetsFor("reload");
  const remove = targetsFor("remove");
  const updatable = targetsFor(
    "update",
    copies.filter((copy) => copy.plugin.installSource !== undefined),
  );
  // A plugin an agent linked from its own folder is unlinked instead; the folder stays.
  const unlink = copies.every((copy) => copy.plugin.source === "dev");
  // Only a shadowed link can be dropped on its own, by its folder; see `pluginRows`.
  const shadowedLink = shadowed && plugin.source === "dev" ? plugin.linkedFolder : undefined;
  const availableUpdate = copies.find((copy) => copy.plugin.availableUpdate !== undefined)?.plugin
    .availableUpdate;
  const problems = [
    ...pluginProblems({ copies, labelled, shadowed, localWebFailure }),
    ...bulk.problems,
  ];
  // Machines a change on this row skips, named before anyone makes one.
  const skipped = enable.refused.length > 0 && enable.eligible.length > 0 ? enable.refused : [];
  const reach = remoteInView
    ? !plugin.hasServer && plugin.hasSkills !== true
      ? gt(
          "Changes only this app. It runs from this app's own machine and isn't installed on other machines.",
        )
      : plugin.hasWeb
        ? gt(
            "Its web part runs in this app from this app's own machine only. Other machines get just its server side.",
          )
        : null
    : null;
  const row = (
    <SettingsRow
      title={
        reach === null ? (
          plugin.name
        ) : (
          <span className="inline-flex items-center gap-1">
            {plugin.name}
            <Tooltip>
              <TooltipTrigger
                delay={200}
                render={
                  <Button
                    size="icon-micro"
                    variant="ghost-muted"
                    aria-label={gt("Where {plugin} runs", { plugin: plugin.name })}
                  >
                    <InfoIcon className="size-3.5" />
                  </Button>
                }
              />
              <TooltipPopup side="top">{reach}</TooltipPopup>
            </Tooltip>
          </span>
        )
      }
      description={
        <>
          {plugin.description}
          {plugin.permissions.length > 0 ? (
            <span className="block">
              <T>
                Permissions: <Var>{plugin.permissions.join(", ")}</Var>
              </T>
            </span>
          ) : null}
          {skipped.length > 0 ? (
            <span className="block">
              {gt("Changes skip {machines}, where you can't manage plugins.", {
                machines: skipped.map((copy) => copy.label).join(", "),
              })}
            </span>
          ) : null}
        </>
      }
      status={
        availableUpdate === undefined && problems.length === 0 ? undefined : (
          <div className="flex flex-wrap items-center gap-2">
            {availableUpdate === undefined ? null : (
              <Badge variant="info">
                {gt("Update available: {version}", {
                  version: updateLabel(availableUpdate.version),
                })}
              </Badge>
            )}
            {problems.map((problem) => (
              <span key={problem} className="text-destructive">
                {problem}
              </span>
            ))}
          </div>
        )
      }
      control={
        shadowed ? (
          shadowedLink === undefined ? undefined : (
            <RemovePluginPopover
              name={plugin.name}
              unlink
              linkedFolder={shadowedLink}
              offerDataRemoval={false}
              disabled={bulk.busy || targetsFor("remove", [first]).eligible.length === 0}
              onRemove={() =>
                bulk.run(targetsFor("remove", [first]).eligible, (copy) =>
                  uninstall({
                    environmentId: copy.environmentId,
                    input: { pluginId: plugin.id, linkedFolder: shadowedLink },
                  }),
                )
              }
            />
          )
        ) : (
          <>
            {hasSettings ? (
              <Button
                size="icon-sm"
                variant="ghost"
                aria-label={gt("Settings for {plugin}", { plugin: plugin.name })}
                aria-expanded={settingsOpen}
                onClick={() => setSettingsOpen((open) => !open)}
              >
                {settingsOpen ? (
                  <ChevronUpIcon className="size-4" />
                ) : (
                  <SlidersHorizontalIcon className="size-4" />
                )}
              </Button>
            ) : null}
            <Button
              size="icon-sm"
              variant="ghost"
              disabled={bulk.busy || reloadTargets.eligible.length === 0}
              aria-label={gt("Reload {plugin}", { plugin: plugin.name })}
              onClick={() =>
                void bulk.run(reloadTargets.eligible, (copy) =>
                  reload({ environmentId: copy.environmentId, input: { pluginId: plugin.id } }),
                )
              }
            >
              <RotateCwIcon className="size-4" />
            </Button>
            {updatable.eligible.length === 0 ? null : (
              <Button
                size="icon-sm"
                variant="ghost"
                disabled={bulk.busy}
                aria-label={gt("Update {plugin}", { plugin: plugin.name })}
                title={
                  availableUpdate === undefined
                    ? gt("Update from its source")
                    : gt("Update to {version}", { version: updateLabel(availableUpdate.version) })
                }
                onClick={() =>
                  void bulk.run(updatable.eligible, (copy) =>
                    update({ environmentId: copy.environmentId, input: { pluginId: plugin.id } }),
                  )
                }
              >
                <DownloadIcon className="size-4" />
              </Button>
            )}
            <RemovePluginPopover
              name={plugin.name}
              unlink={unlink}
              linkedFolder={plugin.linkedFolder}
              offerDataRemoval
              disabled={bulk.busy || remove.eligible.length === 0}
              onRemove={(removeData) =>
                bulk.run(remove.eligible, (copy) =>
                  uninstall({
                    environmentId: copy.environmentId,
                    input: { pluginId: plugin.id, removeData },
                  }),
                )
              }
            />
            <Switch
              checked={copies.every((copy) => copy.plugin.enabled)}
              disabled={bulk.busy || enable.eligible.length === 0}
              aria-label={gt("Turn on {plugin}", { plugin: plugin.name })}
              onCheckedChange={(enabled) =>
                void bulk.run(enable.eligible, (copy) =>
                  setEnabled({
                    environmentId: copy.environmentId,
                    input: { pluginId: plugin.id, enabled },
                  }),
                )
              }
            />
          </>
        )
      }
    />
  );
  if (shadowed || !hasSettings) return row;
  return (
    <>
      {row}
      {/* `contents`, so the card's line between rows falls inside the panel and slides in with it. */}
      <Collapsible open={settingsOpen} onOpenChange={setSettingsOpen} className="contents">
        <CollapsiblePanel>
          <div className="border-t border-border/50 [&>*+*]:border-t [&>*+*]:border-border/50">
            {settingsOpen ? (
              <PluginSettingsRows
                copies={copies}
                form={form}
                panel={panel}
                labelled={labelled}
                permissions={permissions}
                hostEnvironmentId={hostEnvironmentId}
              />
            ) : null}
          </div>
        </CollapsiblePanel>
      </Collapsible>
    </>
  );
}

/** The remove button and the popup that confirms it, or Unlink for a plugin loaded from a folder. */
function RemovePluginPopover({
  name,
  unlink,
  linkedFolder,
  offerDataRemoval,
  disabled,
  onRemove,
}: {
  readonly name: string;
  readonly unlink: boolean;
  readonly linkedFolder: string | undefined;
  readonly offerDataRemoval: boolean;
  readonly disabled: boolean;
  readonly onRemove: (removeData: boolean) => Promise<unknown>;
}) {
  const gt = useGT();
  const [removeData, setRemoveData] = useState(false);
  const checkboxId = useId();
  return (
    // Each opening starts unticked, so a cancelled choice to delete data can't carry over.
    <Popover onOpenChange={(open) => open && setRemoveData(false)}>
      <PopoverTrigger
        render={
          <Button
            size="icon-sm"
            variant="ghost"
            disabled={disabled}
            aria-label={
              unlink
                ? gt("Unlink {plugin}", { plugin: name })
                : gt("Remove {plugin}", { plugin: name })
            }
          />
        }
      >
        <Trash2Icon className="size-4" />
      </PopoverTrigger>
      <PopoverPopup side="top" align="end" width="md">
        <div className="flex flex-col gap-3">
          {unlink && linkedFolder !== undefined ? (
            <p className="text-muted-foreground text-xs">
              <T>
                Stops loading{" "}
                <span className="break-all font-mono">
                  <Var>{linkedFolder}</Var>
                </span>
                . The folder stays.
              </T>
            </p>
          ) : null}
          {offerDataRemoval ? (
            <div className="flex items-center gap-2">
              <Checkbox
                id={checkboxId}
                checked={removeData}
                onCheckedChange={(checked) => setRemoveData(checked === true)}
              />
              <Label htmlFor={checkboxId}>
                <T>Also delete its settings and stored data</T>
              </Label>
            </div>
          ) : null}
          <div className="flex justify-end gap-2">
            <PopoverClose render={<Button size="sm" variant="ghost" disabled={disabled} />}>
              <T>Cancel</T>
            </PopoverClose>
            <Button
              size="sm"
              variant="destructive"
              disabled={disabled}
              onClick={() => void onRemove(removeData)}
            >
              {unlink
                ? gt("Unlink {plugin}", { plugin: name })
                : gt("Remove {plugin}", { plugin: name })}
            </Button>
          </div>
        </div>
      </PopoverPopup>
    </Popover>
  );
}
