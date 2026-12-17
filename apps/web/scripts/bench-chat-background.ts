// @effect-diagnostics nodeBuiltinImport:off - plain Node script run by hand against a built client.
// Times how long the chat background image takes to reach the screen when the built web client
// loads, and how long the app itself takes. docs/building.md says how to run it.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeUtil from "node:util";
import { chromium, type BrowserContext, type Page } from "playwright";

const VIEWPORT = { width: 1440, height: 900 };
const FRAME_WIDTH = 720;
// The image is still on screen this long after the app shell mounts, or it never came.
const SETTLE_MS = 2_000;
const RUN_TIMEOUT_MS = 60_000;
// The test image is magenta, so red far above green marks it, even under the dimming veil.
const IMAGE_SIGNAL = 25;

interface ImageSpec {
  readonly width: number;
  readonly height: number;
  readonly type: "image/jpeg" | "image/png";
}

interface Scenario {
  readonly id: string;
  readonly label: string;
  readonly image: ImageSpec | null;
}

const SCENARIOS: ReadonlyArray<Scenario> = [
  { id: "none", label: "No background", image: null },
  {
    id: "jpeg-1080p",
    label: "1920 x 1080 JPEG",
    image: { width: 1920, height: 1080, type: "image/jpeg" },
  },
  {
    id: "jpeg-4k",
    label: "3840 x 2160 JPEG",
    image: { width: 3840, height: 2160, type: "image/jpeg" },
  },
  {
    id: "png-4k",
    label: "3840 x 2160 PNG",
    image: { width: 3840, height: 2160, type: "image/png" },
  },
];

const { values: flags } = NodeUtil.parseArgs({
  options: {
    url: { type: "string" },
    "pair-url": { type: "string" },
    out: { type: "string" },
    label: { type: "string", default: "run" },
    runs: { type: "string", default: "15" },
    scenarios: { type: "string" },
  },
});

if (!flags.url || !flags["pair-url"] || !flags.out) {
  console.error(
    "Usage: node scripts/bench-chat-background.ts --url <web UI> --pair-url <pairing link> --out <folder> [--label <name>] [--runs 15] [--scenarios jpeg-4k,png-4k]",
  );
  process.exit(1);
}

const appUrl = flags.url;
const outDir = NodePath.resolve(flags.out);
const runCount = Number(flags.runs);
const wantedScenarios = flags.scenarios?.split(",");
const scenarios = SCENARIOS.filter(
  (scenario) => !wantedScenarios || wantedScenarios.includes(scenario.id),
);

/** In-page marks, in milliseconds since the page's time origin. */
interface PageMarks {
  readonly timeOrigin: number;
  readonly appShellAt: number | null;
  readonly backdropAt: number | null;
}

// Runs before any page script. The corner marker turns green in the same frame that first shows
// the app shell, so recorded frames say when the app became visible.
const INIT_SCRIPT = `(() => {
  if (location.protocol !== "http:" && location.protocol !== "https:") return;
  const bench = (window.__bench = { appShellAt: null, backdropAt: null });
  const marker = document.createElement("div");
  marker.style.cssText =
    "position:fixed;right:0;bottom:0;width:32px;height:32px;z-index:2147483647;background:#0000ff;pointer-events:none";
  const observer = new MutationObserver(check);
  function check() {
    if (!marker.isConnected && document.documentElement) document.documentElement.append(marker);
    if (bench.appShellAt === null && document.querySelector('[data-slot="sidebar-wrapper"]')) {
      bench.appShellAt = performance.now();
      marker.style.background = "#00ff00";
      setTimeout(() => observer.disconnect(), 5000);
    }
    if (bench.backdropAt === null && document.querySelector("[data-chat-backdrop]")) {
      bench.backdropAt = performance.now();
    }
    if (bench.appShellAt !== null && bench.backdropAt !== null) observer.disconnect();
  }
  observer.observe(document, { childList: true, subtree: true });
  check();
})();`;

function launch(profileDir: string): Promise<BrowserContext> {
  return chromium.launchPersistentContext(profileDir, {
    headless: true,
    viewport: VIEWPORT,
    colorScheme: "dark",
  });
}

async function waitForAppShell(page: Page): Promise<void> {
  await page.waitForSelector('[data-slot="sidebar-wrapper"]', { timeout: RUN_TIMEOUT_MS });
}

/**
 * Pairs the profile with the server, marks onboarding done, and opens a new thread. Resolves with
 * the session cookies and the thread's address: the background shows on thread pages only.
 */
async function prepareProfile(profileDir: string, pairUrl: string) {
  const context = await launch(profileDir);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(pairUrl);
    await page.waitForURL((url) => url.pathname !== "/pair", { timeout: RUN_TIMEOUT_MS });
    // A fresh workspace redirects to the Welcome page, and a navigation during the call throws.
    for (let attempt = 0; ; attempt += 1) {
      try {
        await page.waitForLoadState("networkidle");
        await page.evaluate(() => {
          const key = "t3code:client-settings:v1";
          const settings = JSON.parse(localStorage.getItem(key) ?? "{}") as Record<string, unknown>;
          settings.onboardingCompletedAt = new Date().toISOString();
          localStorage.setItem(key, JSON.stringify(settings));
        });
        break;
      } catch (error) {
        if (attempt === 5) throw error;
      }
    }
    await page.goto(appUrl);
    await waitForAppShell(page);
    // A workspace with a project opens a new thread by itself. An empty one offers this button.
    const start = page.getByRole("button", { name: "Start without a project" });
    const thread = page.locator('[data-chat-backdrop-surface="veil"]');
    await start.or(thread).waitFor({ timeout: RUN_TIMEOUT_MS });
    if (await start.isVisible()) await start.click();
    await thread.waitFor({ timeout: RUN_TIMEOUT_MS });
    return { cookies: await context.cookies(), threadUrl: page.url() };
  } finally {
    await context.close();
  }
}

/** Saves the scenario's image the way the Backgrounds settings page does, or clears it. */
async function seedBackground(
  profileDir: string,
  threadUrl: string,
  image: ImageSpec | null,
): Promise<number> {
  const context = await launch(profileDir);
  try {
    const page = context.pages()[0] ?? (await context.newPage());
    await page.goto(threadUrl);
    await waitForAppShell(page);
    return await page.evaluate(async (spec) => {
      let file: File | null = null;
      if (spec) {
        const canvas = new OffscreenCanvas(spec.width, spec.height);
        const context2d = canvas.getContext("2d")!;
        const gradient = context2d.createLinearGradient(0, 0, spec.width, spec.height);
        gradient.addColorStop(0, "rgb(255, 0, 200)");
        gradient.addColorStop(1, "rgb(200, 0, 255)");
        context2d.fillStyle = gradient;
        context2d.fillRect(0, 0, spec.width, spec.height);
        // Photo-like grain, so the file size and decode cost are those of a real picture.
        const grain = new ImageData(512, 512);
        for (let index = 0; index < grain.data.length; index += 4) {
          grain.data[index] = 255;
          grain.data[index + 1] = 0;
          grain.data[index + 2] = Math.random() * 255;
          grain.data[index + 3] = Math.random() * 110;
        }
        const tile = new OffscreenCanvas(512, 512);
        tile.getContext("2d")!.putImageData(grain, 0, 0);
        context2d.fillStyle = context2d.createPattern(tile, "repeat")!;
        context2d.fillRect(0, 0, spec.width, spec.height);
        const blob = await canvas.convertToBlob({ type: spec.type, quality: 0.92 });
        file = new File([blob], "bench-background", { type: spec.type });
      }
      const open = indexedDB.open("ciel-chat-backgrounds", 1);
      open.addEventListener("upgradeneeded", () => open.result.createObjectStore("images"));
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        open.addEventListener("success", () => resolve(open.result));
        open.addEventListener("error", () => reject(open.error));
      });
      const transaction = database.transaction("images", "readwrite");
      const store = transaction.objectStore("images");
      store.clear();
      if (file) store.put(file, "dark");
      await new Promise<void>((resolve, reject) => {
        transaction.addEventListener("complete", () => resolve());
        transaction.addEventListener("abort", () => reject(transaction.error));
      });
      database.close();
      // The app keeps a preview of the last image here, which would stand in for this one.
      for (const slot of ["dark", "light"]) {
        localStorage.removeItem(`ciel:chat-background-preview:${slot}`);
      }
      return file?.size ?? 0;
    }, image);
  } finally {
    await context.close();
  }
}

interface RecordedFrame {
  /** Milliseconds since the Unix epoch. */
  readonly at: number;
  readonly jpegBase64: string;
}

interface RecordedRun {
  readonly marks: PageMarks;
  readonly frames: ReadonlyArray<RecordedFrame>;
}

/** One cold launch: a new browser process on the warm profile, like starting the app. */
async function recordRun(
  profileDir: string,
  { cookies, threadUrl }: Awaited<ReturnType<typeof prepareProfile>>,
): Promise<RecordedRun> {
  const context = await launch(profileDir);
  try {
    await context.addCookies(cookies);
    await context.addInitScript(INIT_SCRIPT);
    const page = context.pages()[0] ?? (await context.newPage());
    const session = await context.newCDPSession(page);
    const frames: RecordedFrame[] = [];
    session.on("Page.screencastFrame", (frame) => {
      frames.push({ at: (frame.metadata.timestamp ?? 0) * 1000, jpegBase64: frame.data });
      void session.send("Page.screencastFrameAck", { sessionId: frame.sessionId }).catch(() => {});
    });
    await session.send("Page.startScreencast", {
      format: "jpeg",
      quality: 80,
      maxWidth: FRAME_WIDTH,
      maxHeight: FRAME_WIDTH,
      everyNthFrame: 1,
    });
    await page.goto(threadUrl, { waitUntil: "commit" });
    await page.waitForFunction("window.__bench?.appShellAt != null", null, {
      timeout: RUN_TIMEOUT_MS,
    });
    await page.waitForTimeout(SETTLE_MS);
    const marks = (await page.evaluate(
      "({ timeOrigin: performance.timeOrigin, ...window.__bench })",
    )) as PageMarks;
    await session.send("Page.stopScreencast");
    return { marks, frames };
  } finally {
    await context.close();
  }
}

interface FrameReading {
  /** Mean red minus mean green over the chat area. */
  readonly imageSignal: number;
  readonly marker: "none" | "loading" | "app";
}

/** Reads each frame's pixels in a scratch page, which has an image decoder and a canvas. */
async function readFrames(
  reader: Page,
  frames: ReadonlyArray<RecordedFrame>,
): Promise<FrameReading[]> {
  return reader.evaluate(
    async (encoded) => {
      const readings: FrameReading[] = [];
      for (const jpegBase64 of encoded) {
        const blob = await (await fetch(`data:image/jpeg;base64,${jpegBase64}`)).blob();
        const bitmap = await createImageBitmap(blob);
        const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
        const context2d = canvas.getContext("2d")!;
        context2d.drawImage(bitmap, 0, 0);
        // The chat area right of the sidebar, above the composer.
        const area = context2d.getImageData(
          Math.floor(bitmap.width * 0.4),
          Math.floor(bitmap.height * 0.12),
          Math.floor(bitmap.width * 0.5),
          Math.floor(bitmap.height * 0.4),
        ).data;
        let red = 0;
        let green = 0;
        for (let index = 0; index < area.length; index += 4) {
          red += area[index]!;
          green += area[index + 1]!;
        }
        const [markerRed, markerGreen, markerBlue] = context2d.getImageData(
          bitmap.width - 6,
          bitmap.height - 6,
          1,
          1,
        ).data;
        readings.push({
          imageSignal: (red - green) / (area.length / 4),
          marker:
            markerGreen! > 180 && markerBlue! < 100 && markerRed! < 100
              ? "app"
              : markerBlue! > 180 && markerGreen! < 100 && markerRed! < 100
                ? "loading"
                : "none",
        });
        bitmap.close();
      }
      return readings;
    },
    frames.map((frame) => frame.jpegBase64),
  );
}

/** One run's times, in milliseconds since navigation started. */
interface RunTimes {
  /** The first frame of the page, which is the splash. */
  readonly firstFrame: number;
  /** The first frame showing the app shell. */
  readonly appVisible: number;
  /** The first frame showing the background image. Null when it never showed. */
  readonly imageVisible: number | null;
  /** How long the app shell was on screen without its image. */
  readonly appWithoutImage: number | null;
  /** Frames after the image first showed in which it was gone again. */
  readonly imageDropFrames: number;
  /** When the app shell entered the DOM, from the page's own clock. */
  readonly appShellInDom: number;
}

function timeRun(run: RecordedRun, readings: ReadonlyArray<FrameReading>): RunTimes {
  const frames = run.frames
    .map((frame, index) => ({ at: frame.at - run.marks.timeOrigin, ...readings[index]! }))
    .filter((frame) => frame.marker !== "none");
  const firstFrame = frames[0];
  const appFrame = frames.find((frame) => frame.marker === "app");
  if (!firstFrame || !appFrame || run.marks.appShellAt === null) {
    throw new Error("The recording never showed the app shell.");
  }
  const imageIndex = frames.findIndex((frame) => frame.imageSignal > IMAGE_SIGNAL);
  const imageFrame = frames[imageIndex];
  return {
    firstFrame: firstFrame.at,
    appVisible: appFrame.at,
    imageVisible: imageFrame?.at ?? null,
    appWithoutImage: imageFrame ? Math.max(0, imageFrame.at - appFrame.at) : null,
    imageDropFrames: imageFrame
      ? frames.slice(imageIndex).filter((frame) => frame.imageSignal <= IMAGE_SIGNAL).length
      : 0,
    appShellInDom: run.marks.appShellAt,
  };
}

function summarize(values: ReadonlyArray<number>) {
  const sorted = values.toSorted((left, right) => left - right);
  const at = (fraction: number) =>
    sorted[Math.min(sorted.length - 1, Math.floor(fraction * sorted.length))]!;
  return {
    median: Math.round(at(0.5)),
    p90: Math.round(at(0.9)),
    min: Math.round(sorted[0]!),
    max: Math.round(sorted.at(-1)!),
  };
}

const TIMED = [
  "firstFrame",
  "appVisible",
  "imageVisible",
  "appWithoutImage",
  "appShellInDom",
] as const;

NodeFS.mkdirSync(outDir, { recursive: true });
const profileDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "ciel-bench-profile-"));
const readerBrowser = await chromium.launch();
try {
  const reader = await readerBrowser.newPage();
  const profile = await prepareProfile(profileDir, flags["pair-url"]);
  const results = [];
  for (const scenario of scenarios) {
    const fileBytes = await seedBackground(profileDir, profile.threadUrl, scenario.image);
    // The first loads after a save fill the browser's code and disk caches.
    for (let warmup = 0; warmup < 2; warmup += 1) await recordRun(profileDir, profile);
    const runs: Array<{ times: RunTimes; run: RecordedRun; readings: FrameReading[] }> = [];
    for (let index = 0; index < runCount; index += 1) {
      const run = await recordRun(profileDir, profile);
      const readings = await readFrames(reader, run.frames);
      const times = timeRun(run, readings);
      runs.push({ times, run, readings });
      console.log(
        `${scenario.id} ${index + 1}/${runCount}: app ${Math.round(times.appVisible)} ms, image ${
          times.imageVisible === null ? "never" : `${Math.round(times.imageVisible)} ms`
        }`,
      );
    }
    const summary = Object.fromEntries(
      TIMED.map((metric) => {
        const values = runs.flatMap(({ times }) => times[metric] ?? []);
        return [metric, values.length > 0 ? summarize(values) : null];
      }),
    );
    // Keep the frames of the run closest to the median, for a filmstrip.
    const rank = (times: RunTimes) => times.imageVisible ?? times.appVisible;
    const typical = runs.toSorted((left, right) => rank(left.times) - rank(right.times))[
      Math.floor(runs.length / 2)
    ]!;
    const frameDir = NodePath.join(outDir, `${flags.label}-${scenario.id}-frames`);
    NodeFS.rmSync(frameDir, { recursive: true, force: true });
    NodeFS.mkdirSync(frameDir, { recursive: true });
    const frames = typical.run.frames.flatMap((frame, index) => {
      const reading = typical.readings[index]!;
      if (reading.marker === "none") return [];
      const at = Math.round(frame.at - typical.run.marks.timeOrigin);
      const file = `${String(at).padStart(5, "0")}.jpg`;
      NodeFS.writeFileSync(NodePath.join(frameDir, file), Buffer.from(frame.jpegBase64, "base64"));
      return [{ at, file, ...reading }];
    });
    results.push({
      id: scenario.id,
      label: scenario.label,
      fileBytes,
      summary,
      imageDropFrames: runs.reduce((total, { times }) => total + times.imageDropFrames, 0),
      runs: runs.map(({ times }) => times),
      typicalRun: { times: typical.times, frames },
    });
    console.log(scenario.id, JSON.stringify(summary));
  }
  const report = {
    label: flags.label,
    recordedAt: new Date().toISOString(),
    machine: `${NodeOS.cpus()[0]?.model ?? "unknown CPU"}, ${NodeOS.cpus().length} threads`,
    viewport: VIEWPORT,
    runsPerScenario: runCount,
    scenarios: results,
  };
  const reportPath = NodePath.join(outDir, `${flags.label}.json`);
  NodeFS.writeFileSync(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`Wrote ${reportPath}`);
} finally {
  await readerBrowser.close();
  NodeFS.rmSync(profileDir, { recursive: true, force: true });
}
