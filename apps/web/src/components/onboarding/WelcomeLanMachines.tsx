import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import type { DesktopLanServer } from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { NetworkIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { connectPairing } from "../../connection/onboarding";
import { m } from "../../i18n/messages";
import { useEnvironments } from "../../state/environments";
import { useAtomCommand } from "../../state/use-atom-command";
import { parseRemotePairingFields } from "../settings/ConnectionsSettings.logic";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Spinner } from "../ui/spinner";

// Short enough that a machine set up while the page is open shows up on its own.
const SEARCH_INTERVAL_MS = 10_000;
const NO_SERVERS: readonly DesktopLanServer[] = [];

/** The Ciel servers on the local network that this app has not added yet. */
export function useLanServers() {
  const discover = window.desktopBridge?.discoverLanServers;
  const { environments } = useEnvironments();
  const [found, setFound] = useState(NO_SERVERS);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- polls the desktop app's network search while the page is open
  useEffect(() => {
    if (!discover) return;
    let stopped = false;
    let timer: number | undefined;
    const search = async () => {
      // A failed search keeps the last list, and the next one runs anyway.
      const servers = await discover().catch(() => null);
      if (stopped) return;
      if (servers) setFound(servers);
      timer = window.setTimeout(search, SEARCH_INTERVAL_MS);
    };
    void search();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
    };
  }, [discover]);
  return found.filter(
    (server) =>
      !environments.some((environment) => environment.environmentId === server.environmentId),
  );
}

export function addMachineFailureText(cause: unknown, fallback: string) {
  return cause instanceof Error ? (thrownErrorMessage(cause, m) ?? cause.message) : fallback;
}

/**
 * The servers found on the local network, as rows of the machine list. Add opens a field in the
 * row for the token `ciel pair` prints on that machine, and the same button then adds it.
 */
export function WelcomeLanMachines({
  servers,
  onAdding,
}: {
  readonly servers: readonly DesktopLanServer[];
  readonly onAdding: () => void;
}) {
  const gt = useGT();
  const connectLink = useAtomCommand(connectPairing, { reportFailure: false });
  const [pairing, setPairing] = useState<DesktopLanServer | null>(null);
  const [token, setToken] = useState("");
  const [connecting, setConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // The server being paired stays listed when one search misses it.
  const shown =
    pairing && !servers.some((server) => server.environmentId === pairing.environmentId)
      ? [pairing, ...servers]
      : servers;
  if (shown.length === 0) return null;

  const close = () => {
    setPairing(null);
    setToken("");
    setError(null);
  };

  const connect = async (server: DesktopLanServer) => {
    const failure = (cause: unknown) =>
      addMachineFailureText(cause, gt("Could not add that machine."));
    let fields: ReturnType<typeof parseRemotePairingFields>;
    try {
      fields = parseRemotePairingFields({ host: server.origin, pairingCode: token });
    } catch (cause) {
      setError(failure(cause));
      return;
    }
    setError(null);
    setConnecting(true);
    const result = await connectLink({ ...fields, discoveredEnvironmentId: server.environmentId });
    setConnecting(false);
    if (result._tag === "Success") {
      close();
      return;
    }
    if (!isAtomCommandInterrupted(result)) setError(failure(squashAtomCommandFailure(result)));
  };

  return (
    <ul aria-label={gt("On your network")}>
      {shown.map((server) => {
        const open = pairing?.environmentId === server.environmentId;
        return (
          <li key={server.environmentId} className="animate-step-in border-b border-border/60">
            <form
              className="flex min-h-14 items-center gap-3 py-2"
              onSubmit={(event) => {
                event.preventDefault();
                if (connecting) return;
                if (token.trim().length > 0) void connect(server);
                else event.currentTarget.querySelector("input")?.focus();
              }}
              onKeyDown={(event) => {
                if (event.key === "Escape" && !connecting) close();
              }}
              // Leaving the row with nothing typed puts it back the way it was.
              onBlur={(event) => {
                if (event.currentTarget.contains(event.relatedTarget)) return;
                if (open && !connecting && token.trim().length === 0) close();
              }}
            >
              <span className="flex size-6 shrink-0 items-center justify-center">
                <NetworkIcon className="size-5 text-muted-foreground" aria-hidden />
              </span>
              <div className="min-w-0 flex-1">
                <bdi className="block truncate text-base font-medium text-foreground">
                  {server.label}
                </bdi>
                <p className="truncate text-xs leading-relaxed text-muted-foreground tabular-nums">
                  {new URL(server.origin).host}
                </p>
              </div>
              {open ? (
                <span data-welcome-token className="w-40 shrink-0">
                  <Input
                    size="sm"
                    aria-label={gt("Pairing token")}
                    autoCapitalize="none"
                    autoComplete="off"
                    autoCorrect="off"
                    autoFocus
                    spellCheck={false}
                    // Read-only, not disabled, so the field keeps focus for a second try.
                    readOnly={connecting}
                    placeholder={gt("Token from ciel pair")}
                    value={token}
                    onChange={(event) => {
                      setToken(event.target.value);
                      setError(null);
                    }}
                  />
                </span>
              ) : null}
              {/* One button in one place: it opens the token field, then adds the machine. */}
              <Button
                type={open ? "submit" : "button"}
                size="sm"
                variant="outline"
                disabled={connecting}
                aria-label={gt("Add {name}", { name: server.label })}
                onClick={
                  open
                    ? undefined
                    : () => {
                        close();
                        setPairing(server);
                        onAdding();
                      }
                }
              >
                {connecting && open ? <Spinner size="sm" /> : null}
                <T context="verb, adds a machine">Add</T>
              </Button>
            </form>
            {open && error ? (
              <p
                role="alert"
                className="pb-2.5 pl-9 text-xs leading-relaxed whitespace-pre-wrap wrap-anywhere text-destructive"
              >
                {error}
              </p>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
