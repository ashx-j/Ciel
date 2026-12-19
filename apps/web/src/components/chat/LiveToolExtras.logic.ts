const MAX_OUTPUT_LINE_LENGTH = 160;
// CSI sequences (colors, cursor moves) and OSC sequences (titles, links).
const ANSI_PATTERN = /\u001B(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001B]*(?:\u0007|\u001B\\))/g;

function visibleText(line: string): string {
  // A carriage return redraws the line, as progress bars do, so the last segment is what shows.
  return (
    line
      .replace(ANSI_PATTERN, "")
      .split("\r")
      .findLast((part) => part.trim() !== "") ?? ""
  ).trim();
}

/**
 * The newest line of command output worth showing in one row, or "" when there is none. It reads
 * back from the end, so a long tail costs only the lines after the last one with text.
 */
export function lastOutputLine(output: string): string {
  for (let end = output.length; end > 0;) {
    const start = output.lastIndexOf("\n", end - 1) + 1;
    const line = visibleText(output.slice(start, end));
    if (line !== "") return line.slice(0, MAX_OUTPUT_LINE_LENGTH);
    end = start - 1;
  }
  return "";
}
