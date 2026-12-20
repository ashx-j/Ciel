import type { ChatComposerProps } from "./ChatComposer";
import type { PromptUltrathink } from "./TraitsPicker";
import type { ProviderInstanceEntry } from "../../providerInstances";
import { type AppModelOption } from "../../modelSelection";
import { useGT, useMessages } from "gt-react";
import { CircleAlertIcon } from "lucide-react";
import { CompactComposerControlsMenu } from "./CompactComposerControlsMenu";
import { ComposerControl } from "./ComposerControl";
import { TraitsPicker } from "./TraitsPicker";
import {
  ComposerFooterModeControls,
  ComposerModelPicker,
  type RuntimeModeOption,
} from "./ComposerFooterControls";
import {
  type EnvironmentId,
  type ModelSelection,
  type ProjectId,
  type ProviderDriverKind,
  type ProviderInstanceId,
  type RuntimeMode,
  type ServerProvider,
} from "@t3tools/contracts";
import type { EffortDisplay } from "@t3tools/contracts/settings";
import { cn } from "~/lib/utils";
import { resolveComposerTraitsInput, resolveModelRowTraitsInput } from "./composerProviderState";
import { useComposerDraftStore } from "../../composerDraftStore";
import { useApplyThreadModelPick } from "./useApplyThreadModelPick";
import { useStableCallback } from "../../hooks/useStableCallback";
import {
  ComposerPickerOptions,
  ComposerUltracodeToggle,
  ModelRowSpeedToggle,
  describeComposerEffort,
  describeModelRowEffort,
  ModelLevelsMenu,
  withReasoningLevel,
} from "./ComposerModelEffort";
import {
  NEW_PROJECT_EFFORT_LEVEL,
  projectEffortModelKey,
  rememberProjectEffortLevel,
  useProjectEffortLevels,
} from "../../projectEffortStore";
import type { useComposerProviderModel } from "./useComposerProviderModel";
import { resolveComposerControlsOwnership } from "./composerControlsOwnership";
import { resolveRuntimeModeOption } from "./runtimeModeConfig";

// Model and effort share one trigger; it stays filled while its popup is open.
const MODEL_TRIGGER_STATES = "data-popup-open:bg-accent data-popup-open:text-foreground";

/**
 * The composer footer controls: the model picker (which also holds effort, speed and
 * permissions), mode controls and the overflow menu for blocks that do not fit. Rendered in the
 * expanded footer or the resting controls host.
 */
export function ComposerControlsBar(props: {
  environmentId: EnvironmentId;
  /** The thread's project, which remembers the effort level each model last got there. */
  projectId: ProjectId | null;
  workspaceCwd: string | null;
  routeKind: ChatComposerProps["routeKind"];
  routeThreadRef: ChatComposerProps["routeThreadRef"];
  draftId: ChatComposerProps["draftId"];
  selectedProvider: ProviderDriverKind;
  selectedInstanceId: ProviderInstanceId;
  selectedModel: string;
  selectedProviderModels: ServerProvider["models"];
  composerModelOptions: ReturnType<typeof useComposerProviderModel>["composerModelOptions"];
  reportedModelSelection: ChatComposerProps["reportedModelSelection"];
  promptUltrathink: PromptUltrathink;
  onPromptEdit: (edit: (prompt: string) => string) => void;
  effortDisplay: EffortDisplay;
  /** The strip under a new thread names the permissions, so the row does not repeat them. */
  permissionsShownInStrip: boolean;
  compatibleRuntimeMode: RuntimeMode;
  defaultRuntimeMode: RuntimeMode | undefined;
  compatibleRuntimeModeOptions: ReadonlyArray<RuntimeModeOption>;
  handleRuntimeModeChange: (mode: RuntimeMode) => void;
  composerControlsCollapsed: boolean;
  composerControlsHidden: boolean;
  restingHiddenBlockCount: number;
  iconOnlyBlockCount: number;
  showProviderUnavailable: boolean;
  providerSetupInstanceId: ProviderInstanceId | undefined;
  onOpenProviderSetup: ChatComposerProps["onOpenProviderSetup"];
  providerCatalogPending: boolean;
  isSendBusy: boolean;
  multipleModelsEnabled: boolean;
  multipleModelSelections: ChatComposerProps["multipleModelSelections"];
  onMultipleModelSelectionsChange: ChatComposerProps["onMultipleModelSelectionsChange"];
  selectedModelSelection: ModelSelection;
  onProviderModelSelect: ChatComposerProps["onProviderModelSelect"];
  activeThreadModelSelection: ChatComposerProps["activeThreadModelSelection"];
  selectedModelForPickerWithCustomFallback: string;
  lockedProvider: ChatComposerProps["lockedProvider"];
  lockedContinuationGroupKey: string | null;
  providerInstanceEntries: ReadonlyArray<ProviderInstanceEntry>;
  keybindings: ChatComposerProps["keybindings"];
  modelOptionsByInstance: ReadonlyMap<ProviderInstanceId, ReadonlyArray<AppModelOption>>;
  terminalOpen: boolean;
  modelPickerOpen: boolean;
  onModelPickerOpenChange: (open: boolean) => void;
  modelPickerIconClassName: string | undefined;
  getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];
  /** Renders one control on its own, for a plugin that lays out the row itself. */
  piece?: "model" | "effort" | "access" | undefined;
  /**
   * The single control under a thread's composer bar: model, effort and an access icon in one
   * trigger, whose picker also holds permissions. No separate permissions chip or overflow menu.
   */
  ledge?: boolean;
}) {
  const {
    environmentId,
    routeKind,
    routeThreadRef,
    draftId,
    selectedProvider,
    selectedInstanceId,
    selectedModel,
    selectedProviderModels,
    composerModelOptions,
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
    compatibleRuntimeMode,
    defaultRuntimeMode,
    compatibleRuntimeModeOptions,
    handleRuntimeModeChange,
    composerControlsCollapsed,
    composerControlsHidden,
    restingHiddenBlockCount: measuredHiddenBlockCount,
    iconOnlyBlockCount,
    showProviderUnavailable,
    providerSetupInstanceId,
    onOpenProviderSetup,
    providerCatalogPending,
    isSendBusy,
    multipleModelsEnabled,
    multipleModelSelections,
    onMultipleModelSelectionsChange,
    selectedModelSelection,
    onProviderModelSelect,
    activeThreadModelSelection,
    selectedModelForPickerWithCustomFallback,
    lockedProvider,
    lockedContinuationGroupKey,
    providerInstanceEntries,
    keybindings,
    modelOptionsByInstance,
    terminalOpen,
    modelPickerOpen,
    onModelPickerOpenChange,
    modelPickerIconClassName,
    getModelDisabledReason,
    piece,
    ledge = false,
  } = props;
  const accessMatchesDefault = compatibleRuntimeMode === defaultRuntimeMode;
  const {
    accessDisplay,
    showModeBlock,
    hiddenBlockCount: restingHiddenBlockCount,
    hiddenBlockIds: hiddenRestingBlockIds,
    overflowShowsPermissions,
    pickerOwnsModeShortcut,
  } = resolveComposerControlsOwnership({
    matchesDefault: accessMatchesDefault || props.permissionsShownInStrip || ledge,
    collapsed: composerControlsCollapsed,
    measuredHiddenBlockCount,
  });
  const controlSize = composerControlsCollapsed ? "xs" : "sm";
  const gt = useGT();
  const m = useMessages();
  const applyThreadModelPick = useApplyThreadModelPick();
  const applyRouteThreadModelPick = useStableCallback(() => applyThreadModelPick(routeThreadRef));
  const traitsInput = resolveComposerTraitsInput({
    provider: selectedProvider,
    instanceId: selectedInstanceId,
    ...(routeKind === "server"
      ? { threadRef: routeThreadRef, onDraftModelOptionsChange: applyRouteThreadModelPick }
      : {}),
    ...(routeKind === "draft" && draftId ? { draftId } : {}),
    model: selectedModel,
    models: selectedProviderModels,
    modelOptions: composerModelOptions?.[selectedInstanceId],
    reportedModelSelection,
    promptUltrathink,
    onPromptEdit,
  });
  const effort = describeComposerEffort(traitsInput, props.effortDisplay, controlSize, m);
  const access =
    compatibleRuntimeModeOptions.find((option) => option.mode === compatibleRuntimeMode) ??
    resolveRuntimeModeOption(compatibleRuntimeMode, m);
  const AccessIcon = access.icon;
  const triggerSuffix = ledge ? (
    <>
      <span data-composer-ledge-detail className="contents">
        {effort.suffix}
      </span>
      <AccessIcon aria-hidden="true" className="ms-px size-3.5 text-current" />
    </>
  ) : (
    effort.suffix
  );
  const triggerDetail = ledge
    ? [effort.detail, gt("Permissions: {mode}", { mode: access.label })].filter(Boolean).join(", ")
    : effort.detail;
  const rememberedOptionsByModel = useComposerDraftStore(
    (store) => store.stickyOptionsByModelByProvider,
  );
  const rememberModelOptions = useComposerDraftStore((store) => store.rememberModelOptions);
  const project = props.projectId === null ? null : { environmentId, id: props.projectId };
  const projectEffortLevels = useProjectEffortLevels(project);
  /**
   * A model row's effort: the selected model's own. Another model would run at the level it last
   * got in this project, or at High in a project where it has none. A change to another model's
   * options picks it, unless `pick` is false, which only remembers them for its next pick.
   */
  const rowTraits = (
    model: { instanceId: ProviderInstanceId; slug: string; active: boolean },
    pick = true,
  ) => {
    if (model.active) return traitsInput;
    // Several picked models share the selected model's options, so only its row offers levels.
    if (!traitsInput || multipleModelSelections !== null) return null;
    const entry = providerInstanceEntries.find((entry) => entry.instanceId === model.instanceId);
    if (!entry) return null;
    const traits = resolveModelRowTraitsInput({
      provider: entry.driverKind,
      instanceId: model.instanceId,
      model: model.slug,
      models: entry.models,
      // The options a pick of this model restores.
      modelOptions:
        rememberedOptionsByModel[model.instanceId]?.[model.slug] ??
        (activeThreadModelSelection?.instanceId === model.instanceId &&
        activeThreadModelSelection.model === model.slug
          ? activeThreadModelSelection.options
          : undefined),
      // The prompt's Ultrathink sets the level of whichever model runs it.
      promptUltrathink,
      onPromptEdit,
      onModelOptionsChange: (options) => {
        // The pick reads the remembered options, so a refused pick changes no thread.
        rememberModelOptions(model.instanceId, model.slug, options);
        if (pick) onProviderModelSelect(model.instanceId, model.slug);
      },
    });
    return withReasoningLevel(
      traits,
      projectEffortLevels?.[projectEffortModelKey(model.instanceId, model.slug)] ??
        NEW_PROJECT_EFFORT_LEVEL,
      m,
    );
  };
  /** A pick without the levels popup, such as a jump shortcut, runs at the level its row shows. */
  const selectModelAtRowLevel: typeof onProviderModelSelect = (instanceId, model, options) => {
    const shown = instanceId === selectedInstanceId && model === selectedModel;
    const traits = shown ? null : rowTraits({ instanceId, slug: model, active: false });
    if (traits) rememberModelOptions(instanceId, model, traits.modelOptions ?? undefined);
    onProviderModelSelect(instanceId, model, options);
  };
  // A standalone model picker leaves effort and permissions to their own pieces.
  const modelOnly = piece === "model";
  const restingBlockDefs = showModeBlock
    ? [
        {
          id: "mode",
          content: (
            <ComposerFooterModeControls
              runtimeMode={compatibleRuntimeMode}
              runtimeModeOptions={compatibleRuntimeModeOptions}
              size={controlSize}
              hidden={composerControlsHidden || restingHiddenBlockCount > 0}
              accessDisplay={accessDisplay}
              emphasized={!accessMatchesDefault}
              onRuntimeModeChange={handleRuntimeModeChange}
            />
          ),
        },
      ]
    : [];
  // Its own element, so typing (which rebuilds the controls around it) leaves it cached.
  const composerModelPicker = (
    <ComposerModelPicker
      environmentId={environmentId}
      workspaceCwd={props.workspaceCwd}
      compact={false}
      isComposerOwned
      // The trigger grows away from this edge when its model or effort label changes.
      popupAlign={composerControlsCollapsed ? "start" : "end"}
      disabled={providerCatalogPending || isSendBusy}
      multipleModelsEnabled={multipleModelsEnabled}
      multipleModelSelections={multipleModelSelections}
      onMultipleModelSelectionsChange={onMultipleModelSelectionsChange}
      selectedModelSelection={selectedModelSelection}
      onProviderModelSelect={selectModelAtRowLevel}
      activeInstanceId={
        providerCatalogPending
          ? (activeThreadModelSelection?.instanceId ?? selectedInstanceId)
          : selectedInstanceId
      }
      model={
        providerCatalogPending
          ? (activeThreadModelSelection?.model ?? selectedModelForPickerWithCustomFallback)
          : selectedModelForPickerWithCustomFallback
      }
      lockedProvider={lockedProvider}
      lockedContinuationGroupKey={lockedContinuationGroupKey}
      instanceEntries={providerInstanceEntries}
      keybindings={keybindings}
      modelOptionsByInstance={modelOptionsByInstance}
      size={controlSize}
      triggerClassName={cn(
        "group/model-trigger",
        MODEL_TRIGGER_STATES,
        ledge
          ? "h-6.5 min-w-13 gap-1.5 rounded-lg px-1.75 font-normal text-current hover:text-current [&_svg]:mx-0"
          : composerControlsCollapsed
            ? "min-w-13 shrink text-xs!"
            : "min-w-13",
      )}
      {...(modelOnly
        ? { tooltip: true }
        : {
            triggerSuffix,
            triggerDetail,
            triggerShortcuts: pickerOwnsModeShortcut
              ? "composer.effort composer.mode"
              : "composer.effort",
            rowOptions: (model) => {
              const traits = rowTraits(model);
              if (!traits) return null;
              const { detail, hasLevels } = describeModelRowEffort(traits, m);
              return {
                detail,
                // The bolt switches a model's speed and leaves the selection as it is.
                speed: <ModelRowSpeedToggle traits={rowTraits(model, false)} />,
                menu: hasLevels
                  ? (close) => (
                      <ModelLevelsMenu
                        traits={traits}
                        onPicked={(level) => {
                          if (level !== null && project) {
                            rememberProjectEffortLevel(
                              project,
                              model.instanceId,
                              model.slug,
                              level,
                            );
                          }
                          close();
                        }}
                      />
                    )
                  : null,
              };
            },
            providerRowEnd: <ComposerUltracodeToggle traits={traitsInput} />,
            renderOptions: (showModelOptions: boolean) => (
              <ComposerPickerOptions
                traits={showModelOptions ? traitsInput : null}
                runtimeMode={compatibleRuntimeMode}
                runtimeModeOptions={compatibleRuntimeModeOptions}
                onRuntimeModeChange={handleRuntimeModeChange}
              />
            ),
          })}
      terminalOpen={terminalOpen}
      open={modelPickerOpen}
      instanceIndicatorBackground={
        composerControlsCollapsed ? "var(--chat-composer-glass-surface)" : "var(--contrast-input)"
      }
      {...(modelPickerIconClassName
        ? { activeProviderIconClassName: modelPickerIconClassName }
        : {})}
      onOpenChange={onModelPickerOpenChange}
      getModelDisabledReason={getModelDisabledReason}
      onOpenProviderSetup={onOpenProviderSetup}
    />
  );
  const providerUnavailableControl = (
    <ComposerControl
      type="button"
      disabled={!providerSetupInstanceId}
      onClick={() => {
        if (providerSetupInstanceId) {
          onOpenProviderSetup(providerSetupInstanceId);
        }
      }}
      data-chat-provider-unavailable="true"
      className="shrink-0"
    >
      <CircleAlertIcon className="size-4" />
      {providerSetupInstanceId ? gt("Open provider settings") : gt("No provider available")}
    </ComposerControl>
  );
  if (piece !== undefined) {
    if (showProviderUnavailable) return piece === "model" ? providerUnavailableControl : null;
    switch (piece) {
      case "model":
        return composerModelPicker;
      case "effort":
        return traitsInput ? (
          <TraitsPicker
            {...traitsInput}
            size={controlSize}
            hidden={composerControlsHidden}
            disabled={providerCatalogPending || isSendBusy}
            triggerShortcuts="composer.effort"
            isComposerOwned
          />
        ) : null;
      case "access":
        return (
          <ComposerFooterModeControls
            runtimeMode={compatibleRuntimeMode}
            runtimeModeOptions={compatibleRuntimeModeOptions}
            size={controlSize}
            hidden={composerControlsHidden}
            accessDisplay="label"
            emphasized={!accessMatchesDefault}
            onRuntimeModeChange={handleRuntimeModeChange}
          />
        );
    }
  }
  return showProviderUnavailable ? (
    providerUnavailableControl
  ) : (
    <>
      {composerModelPicker}

      <>
        {restingBlockDefs.map((def, index) => {
          const hidden = index >= restingBlockDefs.length - restingHiddenBlockCount;
          return (
            <div
              key={def.id}
              data-resting-block={def.id}
              data-composer-block-icon-only={
                index >= restingBlockDefs.length - iconOnlyBlockCount ? "true" : "false"
              }
              aria-hidden={hidden || undefined}
              inert={hidden || undefined}
              className={cn(
                "flex w-max min-w-max shrink-0 items-center gap-1",
                hidden && "pointer-events-none invisible absolute",
                index >= restingBlockDefs.length - iconOnlyBlockCount &&
                  "[&_[data-composer-control-label]]:pointer-events-none [&_[data-composer-control-label]]:invisible [&_[data-composer-control-label]]:absolute [&_[data-composer-control-label]]:w-max [&_[data-composer-control-label]]:max-w-none [&_[data-composer-control-compact-icon]]:[visibility:inherit] [&_[data-composer-control-compact-icon]]:relative",
              )}
            >
              {def.content}
            </div>
          );
        })}
        <div
          data-resting-controls-overflow
          aria-hidden={hiddenRestingBlockIds.length === 0 || undefined}
          inert={hiddenRestingBlockIds.length === 0 || undefined}
          className={cn(
            "min-w-0 shrink-0",
            hiddenRestingBlockIds.length === 0 && "pointer-events-none invisible absolute",
          )}
        >
          <CompactComposerControlsMenu
            runtimeMode={compatibleRuntimeMode}
            runtimeModeOptions={compatibleRuntimeModeOptions}
            size={controlSize}
            hidden={composerControlsHidden || hiddenRestingBlockIds.length === 0}
            // Permissions join the overflow only when their normal home is in it.
            showPermissions={overflowShowsPermissions}
            onRuntimeModeChange={handleRuntimeModeChange}
          />
        </div>
      </>
    </>
  );
}
