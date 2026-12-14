import * as NodeModule from "node:module";

import { GitHubProvider } from "electron-updater/out/providers/GitHubProvider.js";
import { describe, expect, it } from "vite-plus/test";

type ProviderArgs = ConstructorParameters<typeof GitHubProvider>;

// electron-updater's own dependency, which apps/desktop does not declare.
const semver = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
)("semver") as { parse: (version: string) => ProviderArgs[1]["currentVersion"] };

const REPO = "/pingdotgg/t3code";
const nightly = (build: number) => `v0.1.10-nightly.20261112.${build}`;

const atomFeed = (tags: ReadonlyArray<string>, repo = REPO) =>
  `<feed xmlns="http://www.w3.org/2005/Atom">${tags
    .map(
      (tag) =>
        `<entry><link rel="alternate" type="text/html" href="https://github.com${repo}/releases/tag/${tag}"/><title>${tag}</title><content type="html">${tag} feed notes</content></entry>`,
    )
    .join("")}</feed>`;

/**
 * The release a nightly install on 4580 is offered when GitHub serves this feed, this `update-feed`
 * pointer, and this newest nightly from the REST API scan.
 */
const offeredRelease = async (
  feedTags: ReadonlyArray<string>,
  pointerTag: string | undefined,
  listedTag?: string | Error,
) => {
  let apiScans = 0;
  const request = async ({ path = "" }: { readonly path?: string | null }) => {
    if (path === `${REPO}/releases.atom`) return atomFeed(feedTags);
    if (path === `${REPO}/releases/download/update-feed/nightly.json`) {
      if (pointerTag === undefined) throw new Error("404");
      return JSON.stringify({ tag_name: pointerTag, name: pointerTag, body: "pointer notes" });
    }
    const manifest = /\/releases\/download\/v([^/]+)\/nightly\.yml$/.exec(path ?? "");
    if (manifest) return `version: ${manifest[1]}\npath: T3-Code.exe\nsha512: abc\n`;
    apiScans += 1;
    if (listedTag instanceof Error) throw listedTag;
    return JSON.stringify(listedTag ? [{ tag_name: listedTag, body: "API notes" }] : []);
  };
  const provider = new GitHubProvider(
    { provider: "github", owner: "pingdotgg", repo: "t3code" },
    // Only the four fields the provider reads; a real AppUpdater needs Electron.
    {
      allowPrerelease: true,
      channel: "nightly",
      currentVersion: semver.parse("0.1.10-nightly.20261112.4580"),
      fullChangelog: true,
    } as ProviderArgs[1],
    {
      isUseMultipleRangeRequest: false,
      platform: "win32",
      executor: { request },
    } as ProviderArgs[2],
  );
  const { tag, releaseNotes } = await provider.getLatestVersion();
  return { tag, releaseNotes, apiScans };
};

// What filled releases.atom on 2026-11-12: ten tags, none of them a nightly.
const crowdedFeed = Array.from({ length: 10 }, (_, i) => `v0.1.10-preview.20261112.${4550 + i}`);

describe("GitHubProvider nightly lookup", () => {
  it.each([
    ["other tags fill the feed", crowdedFeed],
    ["the feed's first nightly is an older one", [nightly(4603)]],
  ])("finds the newest nightly at the fixed pointer when %s", async (_case, feedTags) => {
    expect(await offeredRelease(feedTags, nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "pointer notes",
      apiScans: 0,
    });
  });

  it("still scans the API when the feed has no nightly and the pointer offers nothing new", async () => {
    expect(await offeredRelease(crowdedFeed, nightly(4580), nightly(4606))).toEqual({
      tag: nightly(4606),
      releaseNotes: "API notes",
      apiScans: 1,
    });
  });

  it("keeps the pointer's answer when the API scan fails", async () => {
    const rateLimited = new Error("403");
    expect(await offeredRelease(crowdedFeed, nightly(4580), rateLimited)).toMatchObject({
      tag: nightly(4580),
      apiScans: 1,
    });
  });

  it.each([
    ["the feed is newer than the pointer", nightly(4603)],
    ["there is no pointer", undefined],
    ["the pointer names another channel", "v0.1.10-preview.20261112.4700"],
  ])("keeps the feed's nightly when %s", async (_case, pointerTag) => {
    expect(await offeredRelease([nightly(4606)], pointerTag)).toEqual({
      tag: nightly(4606),
      releaseNotes: [{ version: nightly(4606).slice(1), note: `${nightly(4606)} feed notes` }],
      apiScans: 0,
    });
  });
});

// builder-util-runtime is electron-updater's own dependency too; its 404 is the HttpError it checks.
const { HttpError } = NodeModule.createRequire(
  NodeModule.createRequire(import.meta.url).resolve("electron-updater"),
)("builder-util-runtime") as { HttpError: new (statusCode: number) => Error };

const CIEL = "/ashx-j/Ciel";
const preview = (version: string, build: number) => `v${version}-preview.20261214.${build}`;

/**
 * The release an install of `currentVersion` is offered when the feed lists `feedTags`, GitHub's
 * latest Stable release is `stableTag`, and only the releases in `withUpdateFile` hold latest.yml.
 * The options are the ones DesktopUpdates.ts sets, with channel preview on a preview build.
 */
const cielOffer = async (input: {
  readonly currentVersion: string;
  readonly feedTags: ReadonlyArray<string>;
  readonly stableTag?: string;
  readonly withUpdateFile: ReadonlyArray<string>;
}) => {
  const previewBuild = input.currentVersion.includes("-preview.");
  const requested: Array<string> = [];
  const request = async ({ path = "" }: { readonly path?: string | null }) => {
    requested.push(path ?? "");
    if (path === `${CIEL}/releases.atom`) return atomFeed(input.feedTags, CIEL);
    if (path === `${CIEL}/releases/latest`) return JSON.stringify({ tag_name: input.stableTag });
    const updateFile = /\/releases\/download\/([^/]+)\/latest\.yml$/.exec(path ?? "");
    if (updateFile && input.withUpdateFile.includes(updateFile[1]!)) {
      return `version: ${updateFile[1]!.slice(1)}\npath: Ciel.exe\nsha512: abc\n`;
    }
    throw new HttpError(404);
  };
  const provider = new GitHubProvider(
    { provider: "github", owner: "ashx-j", repo: "Ciel" },
    {
      allowPrerelease: previewBuild,
      channel: previewBuild ? "preview" : "latest",
      currentVersion: semver.parse(input.currentVersion),
      fullChangelog: previewBuild,
    } as ProviderArgs[1],
    {
      isUseMultipleRangeRequest: false,
      platform: "win32",
      executor: { request },
    } as ProviderArgs[2],
  );
  const offer = await provider.getLatestVersion().then(
    ({ tag }) => ({ tag }),
    (error: Error & { code?: string }) => ({ error: error.code }),
  );
  return { ...offer, requested };
};

describe("GitHubProvider on Ciel's tracks", () => {
  it("offers a preview build the feed's first preview, whatever its version", async () => {
    const offer = await cielOffer({
      currentVersion: "0.0.1-preview.20261214.1",
      feedTags: [preview("0.0.1", 2), preview("0.2.0", 1)],
      withUpdateFile: [preview("0.0.1", 2), preview("0.2.0", 1)],
    });

    expect(offer).toMatchObject({ tag: preview("0.0.1", 2) });
  });

  it("fails a preview build's check when the feed's first preview has no latest.yml", async () => {
    // The Windows release test's feed: 2 server-only previews above its own 2.
    const offer = await cielOffer({
      currentVersion: "0.0.1-preview.20261214.1",
      feedTags: [
        preview("0.2.0", 2),
        preview("0.2.0", 1),
        preview("0.0.1", 2),
        preview("0.0.1", 1),
      ],
      withUpdateFile: [preview("0.0.1", 2), preview("0.0.1", 1)],
    });

    expect(offer).toMatchObject({ error: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
    expect(offer.requested.filter((path) => path.includes("/download/v"))).toEqual([
      `${CIEL}/releases/download/${preview("0.2.0", 2)}/preview.yml`,
      `${CIEL}/releases/download/${preview("0.2.0", 2)}/latest.yml`,
    ]);
  });

  it("offers a Stable build GitHub's latest release, and fails when it has no latest.yml", async () => {
    const feedTags = ["v0.3.0", preview("0.3.0", 1), "v0.2.0"];
    const offered = await cielOffer({
      currentVersion: "0.2.0",
      feedTags,
      stableTag: "v0.3.0",
      withUpdateFile: ["v0.3.0", "v0.2.0"],
    });
    const serverOnly = await cielOffer({
      currentVersion: "0.2.0",
      feedTags,
      stableTag: "v0.3.0",
      withUpdateFile: ["v0.2.0"],
    });

    expect(offered).toMatchObject({ tag: "v0.3.0" });
    expect(serverOnly).toMatchObject({ error: "ERR_UPDATER_CHANNEL_FILE_NOT_FOUND" });
  });
});
