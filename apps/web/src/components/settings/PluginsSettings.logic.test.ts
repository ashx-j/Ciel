import { EnvironmentId, PluginId, type PluginState, SecretProviderId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  type PluginAction,
  type PluginCopy,
  pluginActionTargets,
  pluginProblems,
  pluginRows,
  secretReferenceTargets,
} from "./PluginsSettings.logic";

const plugin = (overrides: Partial<PluginState> = {}): PluginState => ({
  id: PluginId.make("notes"),
  name: "Notes",
  permissions: [],
  source: "installed",
  enabled: true,
  status: "active",
  hasServer: true,
  hasWeb: true,
  ...overrides,
});
const copyOn = (machine: string, overrides: Partial<PluginState> = {}): PluginCopy => ({
  environmentId: EnvironmentId.make(machine),
  label: machine,
  plugin: plugin(overrides),
});

describe("pluginActionTargets", () => {
  const permissions = new Map<EnvironmentId, ReadonlySet<PluginAction>>([
    // Settings write only: can remove and configure, but not run plugin code.
    [EnvironmentId.make("guest-box"), new Set<PluginAction>(["remove", "settings"])],
    [EnvironmentId.make("laptop"), new Set<PluginAction>(["enable", "remove", "settings"])],
  ]);
  const copies = [copyOn("laptop"), copyOn("guest-box"), copyOn("offline")];

  it("sends each change only to the machines whose session allows it", () => {
    const enable = pluginActionTargets(copies, permissions, "enable");
    expect(enable.eligible.map((copy) => copy.label)).toEqual(["laptop"]);
    expect(enable.refused.map((copy) => copy.label)).toEqual(["guest-box", "offline"]);
    const remove = pluginActionTargets(copies, permissions, "remove");
    expect(remove.eligible.map((copy) => copy.label)).toEqual(["laptop", "guest-box"]);
  });
});

describe("secretReferenceTargets", () => {
  const vault = SecretProviderId.make("vault");
  const copies = [copyOn("laptop"), copyOn("server")];
  const hasProvider = (copy: PluginCopy, provider: SecretProviderId) =>
    copy.label === "laptop" && provider === vault;

  it("sends a secret reference only to machines that have its provider", () => {
    const reference = secretReferenceTargets(
      copies,
      { name: "a", token: { provider: vault, reference: "op://work/token" } },
      hasProvider,
    );
    expect(reference.eligible.map((copy) => copy.label)).toEqual(["laptop"]);
    expect(reference.refused.map((copy) => copy.label)).toEqual(["server"]);
    expect(secretReferenceTargets(copies, { token: "typed" }, hasProvider).eligible).toEqual(
      copies,
    );
  });
});

describe("pluginRows", () => {
  it("joins copies on several machines and keeps a shadowed copy apart", () => {
    const rows = pluginRows([
      copyOn("laptop"),
      copyOn("server"),
      copyOn("server", {
        source: "dev",
        failure: { stage: "discovery", message: "Another copy is used." },
      }),
    ]);
    expect(rows.map((row) => [row.copies.map((copy) => copy.label), row.shadowed])).toEqual([
      [["laptop", "server"], false],
      [["server"], true],
    ]);
  });
});

describe("pluginProblems", () => {
  it("names every stage, the server's web failure and this app's own once", () => {
    expect(
      pluginProblems({
        copies: [
          copyOn("laptop", { failure: { stage: "crash", message: "It threw." } }),
          copyOn("server", {
            failure: { stage: "skipped", message: "--no-plugins" },
            webFailure: "Panel broke.",
          }),
        ],
        labelled: true,
        shadowed: false,
        localWebFailure: "Panel broke.",
      }),
    ).toEqual([
      "laptop: Turned off after it stopped the server: It threw.",
      "server: Not started: --no-plugins",
      "server: Web part failed: Panel broke.",
    ]);
    expect(
      pluginProblems({
        copies: [copyOn("laptop")],
        labelled: false,
        shadowed: false,
        localWebFailure: "Bundle missing.",
      }),
    ).toEqual(["Web part failed in this app: Bundle missing."]);
  });
});
