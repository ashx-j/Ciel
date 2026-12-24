import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

export interface SshInstallProgress {
  readonly receivedBytes: number;
  /** Null when the host's downloader does not report the archive's size. */
  readonly totalBytes: number | null;
}

// The remote runner prints `CIEL_INSTALL_PROGRESS <received> <total>` to stderr while it downloads.
export const INSTALL_PROGRESS_MARKER = "CIEL_INSTALL_PROGRESS";
const INSTALL_PROGRESS_LINE = /^CIEL_INSTALL_PROGRESS (\d+) (\d+)\r?$/u;

// SSH commands report remote install progress here; the default drops it.
export const SshInstallProgressListener = Context.Reference<
  (progress: SshInstallProgress) => Effect.Effect<void>
>("@t3tools/ssh/installProgress/SshInstallProgressListener", {
  defaultValue: () => () => Effect.void,
});

const parseInstallProgressLine = (line: string): SshInstallProgress | null => {
  const match = INSTALL_PROGRESS_LINE.exec(line);
  if (match === null) return null;
  const totalBytes = Number(match[2]);
  return { receivedBytes: Number(match[1]), totalBytes: totalBytes > 0 ? totalBytes : null };
};

/**
 * Splits stderr chunks into progress reports and the text to keep. `push` returns the kept text
 * and the reports in that chunk. A trailing partial line waits for more only while it could still
 * become a progress line, so other output is kept as soon as it arrives.
 */
export const makeInstallProgressFilter = () => {
  let pending = "";
  const push = (chunk: string) => {
    const lines = (pending + chunk).split("\n");
    const last = lines.pop() ?? "";
    const prefix = last.slice(0, INSTALL_PROGRESS_MARKER.length);
    pending = INSTALL_PROGRESS_MARKER.startsWith(prefix) ? last : "";
    const reports: SshInstallProgress[] = [];
    let kept = "";
    for (const line of lines) {
      const progress = parseInstallProgressLine(line);
      if (progress === null) kept += `${line}\n`;
      else reports.push(progress);
    }
    if (pending === "") kept += last;
    return { kept, reports };
  };
  return { push, flush: () => pending };
};
