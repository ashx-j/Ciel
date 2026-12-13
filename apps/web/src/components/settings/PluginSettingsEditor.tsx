import { useAtomValue } from "@effect/atom-react";
import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { type ReactNode, useRef, useState } from "react";

import { PluginRenderBoundary } from "../../plugins/PluginRenderBoundary";
import type { PluginSettingsPanelEntry } from "../../plugins/pluginRegistry";
import { environmentAtomList, environmentIdsKey } from "../../state/environmentAtomList";
import { pluginEnvironment } from "../../state/plugins";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Textarea } from "../ui/textarea";
import { ProviderSettingsFields } from "./ProviderSettingsForm";
import {
  type PluginCopy,
  type PluginPermissions,
  pluginActionTargets,
  secretReferenceTargets,
} from "./PluginsSettings.logic";
import { type PluginSettingsForm, pluginSettingsPatch } from "./pluginSettingsForm";
import { SettingsRow } from "./settingsLayout";

const parseJsonObject = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.JsonObject));
const settingsListAtom = environmentAtomList(
  "plugin-settings-machines",
  serverEnvironment.settingsValueAtom,
);

/** A plugin's settings under its row: the plugin's own panel, the generated rows, or both. */
export function PluginSettingsRows(props: {
  readonly copies: ReadonlyArray<PluginCopy>;
  readonly form: PluginSettingsForm;
  /** The plugin's own panel, registered by its web half on this app's machine. */
  readonly panel: PluginSettingsPanelEntry | undefined;
  readonly labelled: boolean;
  readonly permissions: PluginPermissions;
  /** The machine whose plugins draw UI in this app; only its copy can have its own panel. */
  readonly hostEnvironmentId: EnvironmentId | null;
}) {
  const gt = useGT();
  const { panel } = props;
  const hostCopy = props.copies.find((copy) => copy.environmentId === props.hostEnvironmentId);
  const editor =
    props.form.kind === "none" ? null : (
      <PluginSettingsEditor
        copies={props.copies}
        form={props.form}
        labelled={props.labelled}
        permissions={props.permissions}
      />
    );
  if (panel === undefined || hostCopy === undefined) return editor;
  const Panel = panel.component;
  return (
    <>
      {/* Padded as a settings row, so a panel drawn as one lines up with the rows around it. */}
      <div className="px-3 py-3 sm:px-4">
        <PluginRenderBoundary
          owner={panel.owner}
          what="Its settings panel"
          resetKeys={[panel]}
          fallback={
            <p className="text-xs text-destructive">
              <T>This plugin's settings panel stopped with an error.</T>
            </p>
          }
        >
          <Panel />
        </PluginRenderBoundary>
      </div>
      {/* The plugin's own panel talks to the copy on this app's machine alone. */}
      {props.copies.length > 1 ? (
        <SettingsRow
          title={gt("This panel changes {machine} only", { machine: hostCopy.label })}
          description={editor === null ? undefined : gt("The rows below change every machine.")}
        />
      ) : null}
      {props.copies.length > 1 ? editor : null}
    </>
  );
}

/**
 * Shows the settings of the first copy a change goes to, so a save's answer matches what the rows
 * loaded. Each change goes to every copy whose machine allows it.
 */
function PluginSettingsEditor(props: {
  readonly copies: ReadonlyArray<PluginCopy>;
  readonly form: Exclude<PluginSettingsForm, { readonly kind: "none" }>;
  readonly labelled: boolean;
  readonly permissions: PluginPermissions;
}) {
  const gt = useGT();
  const targets = pluginActionTargets(props.copies, props.permissions, "settings");
  const shownCopy = targets.eligible[0] ?? props.copies[0];
  const query = useEnvironmentQuery(
    shownCopy === undefined
      ? null
      : pluginEnvironment.pluginSettings({
          environmentId: shownCopy.environmentId,
          input: { pluginId: shownCopy.plugin.id },
        }),
  );
  if (query.error) {
    return <SettingsRow title={gt("Could not load settings")} description={query.error} />;
  }
  if (!query.data) return <SettingsRow title={gt("Loading settings…")} role="status" />;
  // Keyed by machine, so a form never saves to one machine the rows it shows came from another.
  return (
    <PluginSettingsFormView
      key={shownCopy?.environmentId}
      {...props}
      {...targets}
      initial={query.data.settings}
    />
  );
}

type Settings = Readonly<Record<string, unknown>>;

function PluginSettingsFormView(props: {
  readonly copies: ReadonlyArray<PluginCopy>;
  readonly form: Exclude<PluginSettingsForm, { readonly kind: "none" }>;
  readonly labelled: boolean;
  readonly eligible: ReadonlyArray<PluginCopy>;
  readonly refused: ReadonlyArray<PluginCopy>;
  readonly initial: Schema.JsonObject;
}) {
  const gt = useGT();
  const update = useAtomCommand(pluginEnvironment.updatePluginSettings, {
    label: "plugin settings",
    reportFailure: false,
  });
  const { eligible, refused } = props;
  const machineSettings = useAtomValue(
    settingsListAtom(environmentIdsKey(eligible.map((copy) => copy.environmentId))),
  );
  const secretProviders = new Map(
    eligible.map((copy, index) => [copy.environmentId, machineSettings[index]?.secretProviders]),
  );
  // Machines the last save skipped because they lack the secret provider of a reference it set.
  const [withoutProvider, setWithoutProvider] = useState<ReadonlyArray<PluginCopy>>([]);
  // What the server last saved, and what the rows show: that plus changes still saving.
  const saved = useRef(props.initial);
  const [shown, setShown] = useState<Settings>(props.initial);
  const [problem, setProblem] = useState<string | null>(null);
  // Saves run one after another, each patch holding only its own change, so a slow save cannot
  // land after a later one and undo it.
  const queue = useRef<Promise<void>>(Promise.resolve());
  const pending = useRef(0);
  const [first] = eligible;

  const save = (patch: Schema.JsonObject) => {
    if (Object.keys(patch).length === 0 || first === undefined) return;
    const reached = secretReferenceTargets(eligible, patch, (copy, provider) =>
      Object.hasOwn(secretProviders.get(copy.environmentId) ?? {}, provider),
    );
    setWithoutProvider(reached.refused);
    if (reached.eligible.length === 0) {
      setProblem(gt("No machine has the secret provider this reference names."));
      setShown(saved.current);
      return;
    }
    pending.current += 1;
    queue.current = queue.current.then(async () => {
      const results = await Promise.all(
        reached.eligible.map(async (copy) => ({
          copy,
          result: await update({
            environmentId: copy.environmentId,
            input: { pluginId: copy.plugin.id, patch },
          }),
        })),
      );
      const problems = results.flatMap(({ copy, result }) => {
        if (result._tag === "Success") return [];
        const error = squashAtomCommandFailure(result);
        const message = error instanceof Error ? error.message : gt("Could not save the settings.");
        return [props.labelled ? `${copy.label}: ${message}` : message];
      });
      const mine = results.find((saved) => saved.copy === first)?.result;
      if (mine?._tag === "Success") saved.current = mine.value.settings;
      setProblem(problems.length === 0 ? null : problems.join(" "));
      pending.current -= 1;
      // Once nothing else is saving, the rows show what the server kept.
      if (pending.current === 0 || problems.length > 0) setShown(saved.current);
    });
  };

  const onChange = (next: Settings | undefined) => {
    const patch = pluginSettingsPatch(shown, next);
    setShown(next ?? {});
    save(patch);
  };

  const notes = [
    refused.length > 0 && eligible.length > 0
      ? gt("Changes skip {machines}, where you can't change settings.", {
          machines: refused.map((copy) => copy.label).join(", "),
        })
      : null,
    withoutProvider.length > 0
      ? gt("The last change skipped {machines}, which don't have its secret provider.", {
          machines: withoutProvider.map((copy) => copy.label).join(", "),
        })
      : null,
  ].filter((note) => note !== null);
  const status =
    problem !== null ? (
      <span className="text-destructive">{problem}</span>
    ) : notes.length > 0 ? (
      notes.join(" ")
    ) : undefined;

  if (props.form.kind === "json") {
    return (
      <JsonSettingsRow
        label={props.copies[0]?.plugin.name ?? ""}
        settings={props.initial}
        disabled={first === undefined}
        status={status}
        onSave={(json) => {
          const parsed = parseJsonObject(json);
          if (Option.isNone(parsed)) return setProblem(gt("Settings must be a JSON object."));
          setProblem(null);
          onChange(parsed.value);
        }}
      />
    );
  }
  return (
    <>
      {status === undefined ? null : (
        <SettingsRow
          title={problem === null ? gt("Some machines are skipped") : gt("Settings not saved")}
          status={status}
        />
      )}
      <div inert={first === undefined} className={first === undefined ? "opacity-50" : undefined}>
        <ProviderSettingsFields
          fields={props.form.fields}
          value={shown}
          idPrefix={`plugin-setting-${props.copies[0]?.plugin.id ?? ""}`}
          variant="settings"
          onChange={onChange}
          environmentId={first?.environmentId}
        />
      </div>
    </>
  );
}

/** For settings whose schema doesn't fit the rows: the settings as JSON, saved together. */
function JsonSettingsRow(props: {
  readonly label: string;
  readonly settings: Schema.JsonObject;
  readonly disabled: boolean;
  readonly status: ReactNode;
  readonly onSave: (json: string) => void;
}) {
  const gt = useGT();
  const [json, setJson] = useState(() => JSON.stringify(props.settings, null, 2));
  return (
    <SettingsRow
      title={gt("Settings as JSON")}
      description={gt("These settings don't fit a form.")}
      status={props.status}
    >
      <div className="space-y-2 pb-2">
        <Textarea
          aria-label={gt("{plugin} settings as JSON", { plugin: props.label })}
          rows={8}
          value={json}
          onChange={(event) => setJson(event.target.value)}
        />
        <div className="flex justify-end">
          <Button size="sm" disabled={props.disabled} onClick={() => props.onSave(json)}>
            <T>Save</T>
          </Button>
        </div>
      </div>
    </SettingsRow>
  );
}
