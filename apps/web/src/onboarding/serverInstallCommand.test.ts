// @effect-diagnostics nodeBuiltinImport:off - runs the generated shell step against a stand-in ciel.
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { expect, it } from "vite-plus/test";

import { linuxServerInstallCommand } from "./serverInstallCommand";

it("checks the download before it runs anything from it, then sets up and pairs", () => {
  const steps = linuxServerInstallCommand("1.2.3")?.split(" && ");
  const release = "https://github.com/ashx-j/Ciel/releases/download/v1.2.3";
  expect(steps).toEqual([
    'cd "$(mktemp -d)"',
    `curl -fLO ${release}/ciel-1.2.3-linux-x64.tar.gz`,
    `curl -fLO ${release}/SHA256SUMS`,
    "sha256sum -c --ignore-missing SHA256SUMS",
    "tar -xzf ciel-1.2.3-linux-x64.tar.gz",
    "./ciel-1.2.3-linux-x64/ciel up --lan",
    expect.stringContaining("./ciel-1.2.3-linux-x64/ciel pair"),
  ]);
});

// Runs the command's last step with a `ciel pair` that fails until its `startsAfter`-th call.
function runPairStep(startsAfter: number, error = "No running Ciel server found.") {
  const directory = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ciel-pair-step-"));
  try {
    const cliDirectory = NodePath.join(directory, "ciel-1.2.3-linux-x64");
    const bin = NodePath.join(directory, "bin");
    NodeFS.mkdirSync(cliDirectory);
    NodeFS.mkdirSync(bin);
    NodeFS.writeFileSync(
      NodePath.join(cliDirectory, "ciel"),
      `#!/bin/sh
n=$(($(cat calls 2>/dev/null || echo 0) + 1)); echo "$n" > calls
if [ "$n" -lt ${startsAfter} ]; then echo "${error}" >&2; exit 1; fi
echo "Pairing URL: link-$n"
`,
    );
    NodeFS.chmodSync(NodePath.join(cliDirectory, "ciel"), 0o755);
    NodeFS.writeFileSync(NodePath.join(bin, "sleep"), "#!/bin/sh\n");
    NodeFS.chmodSync(NodePath.join(bin, "sleep"), 0o755);
    const pairStep = linuxServerInstallCommand("1.2.3")?.split(" && ").at(-1) ?? "";
    return NodeChildProcess.spawnSync("sh", ["-c", pairStep], {
      cwd: directory,
      env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
      encoding: "utf8",
    });
  } finally {
    NodeFS.rmSync(directory, { recursive: true, force: true });
  }
}

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "waits for the new service to start and prints one pairing link",
  () => {
    const result = runPairStep(5);
    expect(result.status).toBe(0);
    expect(result.stdout).toBe("Pairing URL: link-5\n");
    expect(result.stderr).toBe("");
  },
);

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "stops waiting after a bounded number of tries and shows why pairing failed",
  () => {
    const result = runPairStep(1_000);
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("No running Ciel server found.\n");
  },
);

it.skipIf(HostProcess.Platform.defaultValue() === "win32")(
  "reports an incompatible server immediately instead of retrying",
  () => {
    const result = runPairStep(2, "Incompatible server protocol.");
    expect(result.status).toBe(1);
    expect(result.stdout).toBe("");
    expect(result.stderr).toBe("Incompatible server protocol.\n");
  },
);

it("builds no command from a version that is not a release version", () => {
  expect(linuxServerInstallCommand("0.2.0-preview.20261215.1")).toContain(
    "v0.2.0-preview.20261215.1/",
  );
  for (const version of ["1.2.3; rm -rf ~", "1.2.3 && id", "$(id)", "1.2", "../1.2.3", ""]) {
    expect(linuxServerInstallCommand(version)).toBeNull();
  }
});
