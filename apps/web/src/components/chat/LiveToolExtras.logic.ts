const MAX_OUTPUT_LINE_LENGTH = 160;
// CSI sequences (colors, cursor moves) and OSC sequences (titles, links).
const ANSI_PATTERN = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g;

/** The newest line of command output worth showing in one row, or "" when there is none. */
export function lastOutputLine(output: string): string {
  const lines = output.replace(ANSI_PATTERN, "").split("\n");
  for (let index = lines.length - 1; index >= 0; index--) {
    // A carriage return redraws the line, as progress bars do, so the last segment is what shows.
    const line = (lines[index]!.split("\r").findLast((part) => part.trim() !== "") ?? "").trim();
    if (line !== "") return line.slice(0, MAX_OUTPUT_LINE_LENGTH);
  }
  return "";
}
