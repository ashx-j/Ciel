import { connectionErrorText } from "@t3tools/client-runtime/connection";
import { resolveProviderInstanceDisplayName as agentName } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  type DesktopDiscoveredSshHost,
  type DesktopSshEnvironmentTarget,
  type DesktopSshHostKeyPromptRequest,
  type DesktopSshInstallProgress,
  type DesktopSshPasswordPromptRequest,
  type EnvironmentId,
  resolveEnvironmentMachineKind,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, ChevronLeftIcon, CopyIcon, PlusIcon } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";

import { connectPairing, connectSshEnvironment } from "../../connection/onboarding";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { linuxServerInstallCommand } from "../../onboarding/serverInstallCommand";
import { formatBytes } from "../../lib/formatBytes";
import { useWelcomeAgents } from "../../onboarding/useWelcomeAgents";
import { welcomeAgentState } from "../../onboarding/welcomePage.logic";
import { desktopSshHostsStateAtom } from "../../state/desktopSshHosts";
import { type EnvironmentPresentation, useEnvironments } from "../../state/environments";
import { useEnvironmentQuery } from "../../state/query";
import { useAtomCommand } from "../../state/use-atom-command";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { useSshHostKeyPromptRequest } from "../desktop/SshHostKeyPromptDialog";
import { useSshPasswordPromptRequest } from "../desktop/SshPasswordPromptDialog";
import { useInlineSshPrompts } from "../desktop/sshPromptPresentation";
import { EnvironmentMachineIcon } from "../EnvironmentMachineIcon";
import {
  formatDesktopSshConnectionError,
  parseManualDesktopSshTarget,
  parseRemotePairingFields,
} from "../settings/ConnectionsSettings.logic";
import { Button, InlineButton } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";
import { addMachineFailureText, useLanServers, WelcomeLanMachines } from "./WelcomeLanMachines";
import { WelcomeSshHostKeyView, WelcomeSshPasswordView } from "./WelcomeSshPrompts";
import { WelcomeStepFooter, WelcomeStepHeader, WelcomeStepView } from "./WelcomeSteps";

const MAX_SUGGESTED_HOSTS = 5;
// How long an answered question stays up for a second one to follow it.
const ANSWER_HOLD_MS = 900;

type SshQuestion =
  | { readonly kind: "trust"; readonly request: DesktopSshHostKeyPromptRequest }
  | { readonly kind: "sign-in"; readonly request: DesktopSshPasswordPromptRequest };
const NO_SSH_HOSTS: ReadonlyArray<DesktopDiscoveredSshHost> = [];

/** The machines this app already reaches, without the computer it runs on. */
function useOtherMachines(primaryEnvironmentId: EnvironmentId) {
  const { environments } = useEnvironments();
  return environments.filter((environment) => environment.environmentId !== primaryEnvironmentId);
}

const sshAliasOf = (environment: EnvironmentPresentation) => {
  const profile = environment.entry.profile;
  return environment.entry.target._tag === "SshConnectionTarget" &&
    Option.isSome(profile) &&
    profile.value._tag === "SshConnectionProfile"
    ? profile.value.target.alias
    : null;
};

/**
 * The welcome page that adds the user's other machines: over SSH from the desktop app, which
 * installs the server there, with a pairing link from a machine that runs Ciel, or by picking a
 * server the desktop app found on the local network. A question SSH asks on the way, to trust a
 * new machine or to sign in, takes over the page until answered.
 */
export function WelcomeMachinesStep({
  primaryEnvironmentId,
  renderAgents,
  onAdding,
  onBack,
  onContinue,
}: {
  readonly primaryEnvironmentId: EnvironmentId;
  /** The agent setup for one machine, shown under a machine that has no ready agent. */
  readonly renderAgents: (environmentId: EnvironmentId, label: string) => ReactNode;
  /** The user started to add a machine, by typing or by picking a suggestion. */
  readonly onAdding: () => void;
  readonly onBack: () => void;
  readonly onContinue: () => void;
}) {
  const gt = useGT();
  const desktopBridge = window.desktopBridge;
  useInlineSshPrompts();
  const hostKeyRequest = useSshHostKeyPromptRequest();
  const passwordRequest = useSshPasswordPromptRequest();
  const asked: SshQuestion | null = hostKeyRequest
    ? { kind: "trust", request: hostKeyRequest }
    : passwordRequest
      ? { kind: "sign-in", request: passwordRequest }
      : null;
  // An answered question stays on the page for a moment. SSH often asks a second one right
  // after, and it then follows directly instead of the machine list flashing in between.
  const [answered, setAnswered] = useState<SshQuestion | null>(null);
  if (
    answered !== null &&
    asked !== null &&
    asked.request.requestId !== answered.request.requestId
  ) {
    setAnswered(null);
  }
  const waitingOnAnswer = answered !== null && asked === null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- drops the answered question once no second one followed it in time
  useEffect(() => {
    if (!waitingOnAnswer) return;
    const timer = window.setTimeout(() => setAnswered(null), ANSWER_HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [waitingOnAnswer]);
  const question = asked ?? answered;
  // After a question, the machine list comes back from the left.
  const [questionShown, setQuestionShown] = useState(false);
  if (question !== null && !questionShown) setQuestionShown(true);
  const { environments } = useEnvironments();
  const primary = environments.find(
    (environment) => environment.environmentId === primaryEnvironmentId,
  );
  const others = useOtherMachines(primaryEnvironmentId);
  const lanServers = useLanServers();
  const connectSsh = useAtomCommand(connectSshEnvironment, { reportFailure: false });
  const connectLink = useAtomCommand(connectPairing, { reportFailure: false });
  const [mode, setMode] = useState<"ssh" | "link">(desktopBridge ? "ssh" : "link");
  const [value, setValue] = useState("");
  const [connectingTo, setConnectingTo] = useState<string | null>(null);
  const [installProgress, setInstallProgress] = useState<DesktopSshInstallProgress | null>(null);
  const [error, setError] = useState<string | null>(null);

  const sshHosts = useEnvironmentQuery(
    desktopBridge && mode === "ssh" ? desktopSshHostsStateAtom : null,
    useMessages(),
  );
  const addedAliases = new Set(others.map(sshAliasOf));
  const suggestedHosts = (sshHosts.data ?? NO_SSH_HOSTS)
    .filter((host) => host.source === "ssh-config" && !addedAliases.has(host.alias))
    .slice(0, MAX_SUGGESTED_HOSTS);

  const connectTarget = async (target: DesktopSshEnvironmentTarget) => {
    onAdding();
    const stopProgress = desktopBridge?.onSshInstallProgress((progress) => {
      if (progress.alias === target.alias) setInstallProgress(progress);
    });
    const result = await connectSsh({ target, label: "" });
    stopProgress?.();
    setInstallProgress(null);
    setConnectingTo(null);
    if (result._tag === "Success") {
      setValue("");
      return;
    }
    if (!isAtomCommandInterrupted(result)) {
      setError(formatDesktopSshConnectionError(squashAtomCommandFailure(result)));
    }
  };

  const addSshHost = async () => {
    let target: DesktopSshEnvironmentTarget;
    try {
      target = parseManualDesktopSshTarget({ host: value, username: "", port: "" });
    } catch (cause) {
      setError(formatDesktopSshConnectionError(cause));
      return;
    }
    setError(null);
    setConnectingTo(value.trim());
    await connectTarget(target);
  };

  // The same as typing the name: ssh reads the rest from the user's config on every connect.
  const addSuggestedHost = async (host: DesktopDiscoveredSshHost) => {
    setError(null);
    setConnectingTo(host.alias);
    await connectTarget(parseManualDesktopSshTarget({ host: host.alias, username: "", port: "" }));
  };

  const addPairingLink = async () => {
    const failure = (cause: unknown) =>
      addMachineFailureText(cause, gt("Could not add that machine."));
    let fields: ReturnType<typeof parseRemotePairingFields>;
    try {
      fields = parseRemotePairingFields({ host: value, pairingCode: "" });
    } catch (cause) {
      setError(failure(cause));
      return;
    }
    setError(null);
    setConnectingTo(fields.host);
    const result = await connectLink(fields);
    setConnectingTo(null);
    if (result._tag === "Success") {
      setValue("");
      return;
    }
    if (!isAtomCommandInterrupted(result)) setError(failure(squashAtomCommandFailure(result)));
  };

  const busy = connectingTo !== null;
  const switchMode = (next: "ssh" | "link") => {
    setMode(next);
    setValue("");
    setError(null);
  };

  const serverVersion = primary?.serverConfig?.environment.serverVersion;
  const installCommand =
    serverVersion === undefined ? null : linuxServerInstallCommand(serverVersion);
  const addForm = (
    <form
      className="flex items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (busy || value.trim().length === 0) return;
        void (mode === "ssh" ? addSshHost() : addPairingLink());
      }}
    >
      <Input
        aria-label={mode === "ssh" ? gt("Machine to add over SSH") : gt("Pairing link")}
        autoCapitalize="none"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        disabled={busy}
        placeholder={
          mode === "ssh" ? gt("user@host, or a name from your SSH config") : gt("Pairing link")
        }
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
          onAdding();
        }}
      />
      <Button type="submit" variant="outline" disabled={busy || value.trim().length === 0}>
        <PlusIcon />
        <T context="verb, adds a machine">Add</T>
      </Button>
    </form>
  );
  const addError = error ? (
    <p role="alert" className="mt-3 text-sm whitespace-pre-wrap wrap-anywhere text-destructive">
      {error}
    </p>
  ) : null;

  return (
    <>
      {/* The list stays mounted under a question, so an agent setup running in it carries on. */}
      <WelcomeStepView
        viewKey="machines"
        hidden={question !== null}
        direction={questionShown ? -1 : null}
      >
        <WelcomeStepHeader title={<T>Add your other machines</T>}>
          {desktopBridge && mode === "ssh" ? (
            <T>
              Ciel can run agents on your other machines. Enter one you reach over SSH, and Ciel
              installs its server there and connects to it.
            </T>
          ) : (
            <T>
              Ciel can run agents on your other machines. Each one needs Ciel's server, and one
              command installs it.
            </T>
          )}
        </WelcomeStepHeader>

        <div className="mt-8">
          {primary ? (
            <MachineRow environment={primary} detail={gt("This computer")} renderAgents={null} />
          ) : null}
          {others.map((environment) => (
            <MachineRow
              key={environment.environmentId}
              environment={environment}
              detail={null}
              renderAgents={renderAgents}
            />
          ))}
          {connectingTo !== null ? (
            <div className="flex min-h-14 animate-step-in items-center gap-3 border-b border-border/60 py-2">
              <span className="flex size-6 shrink-0 items-center justify-center">
                {installProgress === null || installProgress.totalBytes === null ? (
                  <Spinner size="md" tone="muted" />
                ) : null}
              </span>
              <div className="min-w-0 flex-1">
                <span className="block truncate text-base font-medium text-foreground">
                  {connectingTo}
                </span>
                {installProgress === null ? (
                  <p className="text-xs leading-relaxed text-muted-foreground">
                    {mode === "ssh" ? (
                      <T>
                        Connecting. The first time, Ciel installs there, which can take a minute.
                      </T>
                    ) : (
                      <T>Connecting.</T>
                    )}
                  </p>
                ) : (
                  <InstallProgress progress={installProgress} />
                )}
              </div>
            </div>
          ) : null}
          <WelcomeLanMachines servers={lanServers} onAdding={onAdding} />

          {mode === "link" && installCommand !== null ? (
            <ol className="mt-5 space-y-5">
              <li className="flex gap-3">
                <StepNumber>1</StepNumber>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-foreground">
                    <T>Run this in a terminal on the other machine</T>
                  </p>
                  <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                    <T>
                      It installs Ciel on Linux, lets your local network reach it, and prints a
                      pairing link.
                    </T>
                  </p>
                  <InstallCommand command={installCommand} />
                </div>
              </li>
              <li className="flex gap-3">
                <StepNumber>2</StepNumber>
                <div className="min-w-0 flex-1">
                  <p className="mb-2 text-sm font-medium text-foreground">
                    <T>Paste the link it prints</T>
                  </p>
                  {addForm}
                  {addError}
                  <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
                    <T>
                      Ciel is already on that machine? Run <code>ciel pair</code> there for a link.
                    </T>
                  </p>
                </div>
              </li>
            </ol>
          ) : (
            <div className="mt-4">
              {addForm}
              {suggestedHosts.length > 0 ? (
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                  <span className="mr-1 text-xs text-muted-foreground">
                    <T>From your SSH config</T>
                  </span>
                  {suggestedHosts.map((host) => (
                    <Button
                      key={`${host.alias}:${host.port ?? ""}`}
                      variant="dashed"
                      size="sm-pill"
                      disabled={busy}
                      onClick={() => void addSuggestedHost(host)}
                    >
                      {host.alias}
                    </Button>
                  ))}
                </div>
              ) : null}
              {addError}
            </div>
          )}
          {desktopBridge ? (
            <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
              <InlineButton
                tone="muted"
                disabled={busy}
                onClick={() => switchMode(mode === "ssh" ? "link" : "ssh")}
              >
                {mode === "ssh" ? (
                  <T>No SSH on that machine? Use a pairing link</T>
                ) : (
                  <T>Use SSH instead</T>
                )}
              </InlineButton>
            </p>
          ) : null}
        </div>
        <WelcomeStepFooter>
          <Button
            size="xl"
            variant={others.length > 0 ? "default" : "outline"}
            onClick={onContinue}
          >
            {others.length > 0 ? gt("Continue") : gt("Skip for now")}
          </Button>
          <div className="flex items-center justify-between gap-3">
            <Button variant="ghost-muted" onClick={onBack}>
              <ChevronLeftIcon />
              <T>Back</T>
            </Button>
            {others.length > 0 ? null : (
              <span className="text-right text-xs text-muted-foreground">
                <T>You can add machines later in Settings.</T>
              </span>
            )}
          </div>
        </WelcomeStepFooter>
      </WelcomeStepView>
      {question === null ? null : (
        <WelcomeStepView viewKey={`${question.kind}:${question.request.requestId}`} direction={1}>
          {question.kind === "trust" ? (
            <WelcomeSshHostKeyView
              request={question.request}
              waiting={waitingOnAnswer}
              onAccepted={() => setAnswered(question)}
              onCancelled={() => setAnswered(null)}
            />
          ) : (
            <WelcomeSshPasswordView
              request={question.request}
              waiting={waitingOnAnswer}
              onAccepted={() => setAnswered(question)}
              onCancelled={() => setAnswered(null)}
            />
          )}
        </WelcomeStepView>
      )}
    </>
  );
}

function StepNumber({ children }: { readonly children: ReactNode }) {
  return (
    <span
      className="flex size-6 shrink-0 items-center justify-center rounded-full border border-border text-xs font-medium text-muted-foreground"
      aria-hidden
    >
      {children}
    </span>
  );
}

// The whole command is long, so the box shows its start and Copy takes all of it.
function InstallCommand({ command }: { readonly command: string }) {
  const gt = useGT();
  const { copyToClipboard, isCopied } = useCopyToClipboard<void>();
  return (
    <div className="mt-2 flex items-center gap-2">
      <code className="min-w-0 flex-1 truncate rounded-md border border-border/60 bg-muted/50 px-2.5 py-1.5 font-mono text-xs text-foreground select-all">
        {command}
      </code>
      <Button variant="outline" onClick={() => copyToClipboard(command)}>
        <CopyIcon />
        {isCopied ? gt("Copied") : gt("Copy", { $context: "verb, copies a command" })}
      </Button>
    </div>
  );
}

function InstallProgress({ progress }: { readonly progress: DesktopSshInstallProgress }) {
  const gt = useGT();
  const { receivedBytes, totalBytes } = progress;
  const received = formatBytes(receivedBytes);
  return (
    <>
      <p role="status" className="text-xs leading-relaxed text-muted-foreground tabular-nums">
        {totalBytes === null ? (
          <T>
            Downloading Ciel. <Var>{received}</Var> so far.
          </T>
        ) : receivedBytes < totalBytes ? (
          <T>
            Downloading Ciel. <Var>{received}</Var> of <Var>{formatBytes(totalBytes)}</Var>.
          </T>
        ) : (
          <T>Starting Ciel.</T>
        )}
      </p>
      {totalBytes === null ? null : (
        <progress
          aria-label={gt("Ciel download")}
          // Matches the Antigravity download bar in ProviderSetupSection.tsx, forced colors included.
          className="mt-1.5 block h-1 w-full appearance-none overflow-hidden rounded-full bg-muted forced-colors:border [&::-moz-progress-bar]:rounded-full [&::-moz-progress-bar]:bg-primary forced-colors:[&::-moz-progress-bar]:bg-[Highlight] [&::-webkit-progress-bar]:rounded-full [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary forced-colors:[&::-webkit-progress-value]:bg-[Highlight]"
          value={Math.min(receivedBytes, totalBytes)}
          max={totalBytes}
        />
      )}
    </>
  );
}

function MachineRow({
  environment,
  detail,
  renderAgents,
}: {
  readonly environment: EnvironmentPresentation;
  readonly detail: string | null;
  readonly renderAgents: ((environmentId: EnvironmentId, label: string) => ReactNode) | null;
}) {
  const gt = useGT();
  const resolve = useMessages();
  const { providers, serverConfig, checking, readyCount } = useWelcomeAgents(
    environment.environmentId,
  );
  const [settingUpAgents, setSettingUpAgents] = useState(false);
  const { phase } = environment.connection;
  const connected = phase === "connected";
  const readyProviders = (providers ?? []).filter(
    (provider) => welcomeAgentState(provider, serverConfig?.settings) === "ready",
  );
  const status = connected
    ? detail
    : phase === "connecting" || phase === "reconnecting"
      ? gt("Connecting…")
      : (connectionErrorText(environment.connection, resolve) ?? gt("Not connected"));

  return (
    <div className="animate-step-in border-b border-border/60">
      <div className="flex min-h-14 items-center gap-3 py-2">
        <span className="flex size-6 shrink-0 items-center justify-center">
          <EnvironmentMachineIcon
            kind={resolveEnvironmentMachineKind(environment.serverConfig)}
            className="size-5 text-muted-foreground"
          />
        </span>
        <div className="min-w-0 flex-1">
          <span className="block truncate text-base font-medium text-foreground">
            {environment.label}
          </span>
          {status ? (
            <p className="line-clamp-2 text-xs leading-relaxed wrap-anywhere text-muted-foreground">
              {status}
            </p>
          ) : null}
        </div>
        {connected ? (
          <div className="flex shrink-0 items-center gap-2.5">
            {readyProviders.length > 0 ? (
              <>
                <span className="flex items-center gap-1.5" aria-hidden>
                  {readyProviders.slice(0, 4).map((provider) => (
                    <ProviderInstanceIcon
                      key={provider.instanceId}
                      driverKind={provider.driver}
                      displayName={agentName(provider)}
                      iconClassName="size-4"
                    />
                  ))}
                </span>
                <span className="flex items-center gap-1.5 text-sm font-medium text-success-foreground">
                  <CheckIcon className="size-4" strokeWidth={2.25} />
                  <T context="machine status">Ready</T>
                </span>
              </>
            ) : checking ? (
              <span className="text-xs text-muted-foreground">
                <T>Checking…</T>
              </span>
            ) : renderAgents ? (
              <Button
                size="xs"
                variant="outline"
                aria-expanded={settingUpAgents}
                onClick={() => setSettingUpAgents((open) => !open)}
              >
                <T>Set up an agent</T>
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>
      {connected && renderAgents && settingUpAgents && readyCount === 0 ? (
        <div className="pb-3 pl-9">
          {renderAgents(environment.environmentId, environment.label)}
        </div>
      ) : null}
    </div>
  );
}
