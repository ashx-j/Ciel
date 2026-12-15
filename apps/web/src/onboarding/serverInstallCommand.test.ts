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
    "./ciel-1.2.3-linux-x64/ciel pair",
  ]);
});

it("builds no command from a version that is not a release version", () => {
  expect(linuxServerInstallCommand("0.2.0-preview.20261215.1")).toContain(
    "v0.2.0-preview.20261215.1/",
  );
  for (const version of ["1.2.3; rm -rf ~", "1.2.3 && id", "$(id)", "1.2", "../1.2.3", ""]) {
    expect(linuxServerInstallCommand(version)).toBeNull();
  }
});
