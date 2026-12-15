import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliReleaseAssetUrl,
} from "@t3tools/shared/cliRelease";

/**
 * One command to paste on a Linux machine that has no Ciel yet. It downloads and checks the
 * server of `version`, sets it up as a service the local network can reach, and prints a
 * pairing link. These are the steps of docs/releasing.md joined into one line.
 */
export function linuxServerInstallCommand(version: string): string {
  const archive = cliArchiveFileName(version, "linux-x64");
  const ciel = `./${archive.replace(/\.tar\.gz$/u, "")}/ciel`;
  return [
    'cd "$(mktemp -d)"',
    `curl -fLO ${cliReleaseAssetUrl(version, archive)}`,
    `curl -fLO ${cliReleaseAssetUrl(version, CLI_RELEASE_CHECKSUMS_FILE)}`,
    `sha256sum -c --ignore-missing ${CLI_RELEASE_CHECKSUMS_FILE}`,
    `tar -xzf ${archive}`,
    `${ciel} up --lan`,
    `${ciel} pair`,
  ].join(" && ");
}
