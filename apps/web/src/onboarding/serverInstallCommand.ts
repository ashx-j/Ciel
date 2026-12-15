import {
  CLI_RELEASE_CHECKSUMS_FILE,
  cliArchiveFileName,
  cliReleaseAssetUrl,
} from "@t3tools/shared/cliRelease";

const RELEASE_VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z]+(?:\.[0-9A-Za-z]+)*)?$/u;

/**
 * One command to paste on a Linux machine that has no Ciel yet. It downloads and checks the
 * server of `version`, sets it up as a service the local network can reach, and prints a
 * pairing link. These are the steps of docs/releasing.md joined into one line. Null when
 * `version` is not a release version.
 */
export function linuxServerInstallCommand(version: string): string | null {
  // The version comes from a server, and the user pastes the result into a shell.
  if (!RELEASE_VERSION.test(version)) return null;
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
