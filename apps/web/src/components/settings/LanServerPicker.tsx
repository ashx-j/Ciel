import type { DesktopBridge, DesktopLanServer } from "@t3tools/contracts";
import { NetworkIcon } from "lucide-react";
import { useState } from "react";
import { T, useGT } from "gt-react";

import type { EnvironmentPresentation } from "~/state/environments";
import { Button } from "../ui/button";

export function LanServerPicker({
  discover,
  disabled,
  environments,
  onSelect,
}: {
  readonly discover: DesktopBridge["discoverLanServers"];
  readonly disabled: boolean;
  readonly environments: readonly EnvironmentPresentation[];
  readonly onSelect: (server: DesktopLanServer) => void;
}) {
  const gt = useGT();
  const [results, setResults] = useState<
    "idle" | "searching" | "error" | readonly DesktopLanServer[]
  >("idle");
  const search = async () => {
    setResults("searching");
    try {
      setResults(await discover());
    } catch {
      setResults("error");
    }
  };
  const servers =
    typeof results === "string"
      ? null
      : results.filter(
          (server) => !environments.some((entry) => entry.environmentId === server.environmentId),
        );

  return (
    <div className="space-y-2">
      <Button
        variant="outline"
        size="sm"
        disabled={disabled || results === "searching"}
        onClick={search}
      >
        <NetworkIcon aria-hidden />
        {results === "searching" ? gt("Searching…") : gt("Find servers on the local network")}
      </Button>
      <div role="status" className="text-xs text-muted-foreground empty:hidden">
        {results === "error" ? (
          <T>Could not search the local network. Try again or enter the host below.</T>
        ) : servers?.length === 0 ? (
          <T>
            No new servers found. Check that network access is on and both devices are on the same
            network.
          </T>
        ) : null}
      </div>
      {servers && servers.length > 0 ? (
        <div className="max-h-40 divide-y overflow-y-auto rounded-lg border">
          {servers.map((server) => (
            <button
              type="button"
              className="flex w-full cursor-pointer items-center gap-3 px-3 py-2 text-left hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
              key={server.environmentId}
              disabled={disabled}
              onClick={() => {
                onSelect(server);
                setResults("idle");
              }}
            >
              <bdi className="min-w-0 flex-1 truncate text-sm font-medium">{server.label}</bdi>
              <span className="shrink-0 font-mono text-xs text-muted-foreground">
                {server.origin}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
