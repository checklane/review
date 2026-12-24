// What is written on the pull request. Everything a model or a pull request
// wrote goes through `safe` first.
import { shown, type Finding } from "./findings.ts";

const BREAK = "\u200b";

// A pull request can steer what the model writes, so the text may not link or
// load anything, notify anyone or hide markup. A zero-width space breaks each
// of those and reads the same.
export function safe(text: string): string {
  return text
    .replace(/<(?=[a-zA-Z!/?])/g, `<${BREAK}`)
    .replace(/!\[/g, `!${BREAK}[`)
    .replace(/\]([(:[])/g, `]${BREAK}$1`)
    .replace(/:\/\//g, `:${BREAK}//`)
    .replace(/\bwww\./gi, (found) => `${found.slice(0, 3)}${BREAK}.`)
    .replace(/@(?=[\w-])/g, `@${BREAK}`)
    .replace(/&(?=#?\w+;)/g, `&${BREAK}`);
}

const oneLine = (text: string) => safe(text.replace(/\s+/g, " ").trim());
const code = (text: string) => `\`${text.replace(/[`\r\n]/g, "")}\``;
const short = (sha: string) => sha.slice(0, 7);
const severity = (finding: Finding) => (finding.severity === "must_fix" ? "Must fix" : "Minor");

export const MARKER = "<!-- checklane-review ";

export interface Mark {
  run: string;
  sha: string;
}

export function marker(mark: Mark): string {
  return `${MARKER}${JSON.stringify(mark)} -->`;
}

export function readMark(body: string): Mark | undefined {
  if (!body.startsWith(MARKER)) return undefined;
  try {
    return JSON.parse(body.slice(MARKER.length, body.indexOf(" -->"))) as Mark;
  } catch {
    return undefined;
  }
}

export function reviewing(mark: Mark): string {
  return `${marker(mark)}\nReviewing ${short(mark.sha)}…`;
}

export function couldNot(mark: Mark, reason: string): string {
  return `${marker(mark)}\n**Couldn't review** ${short(mark.sha)}: ${oneLine(reason)}`;
}

export interface Report {
  mark: Mark;
  findings: Finding[];
  files: number;
  // Why it did not finish, if it did not.
  ending?: { heading: string; why?: string };
  leftOut: string[];
  model: string;
  seconds?: number;
  cost?: number | "unknown";
}

export const PROMOTION = "Want several reviewers, memory, or no API key? [Checklane Review](https://checklane.sh/?utm_source=review-action)";

function count(number: number, word: string): string {
  return `${number} ${word}${number === 1 ? "" : "s"}`;
}

function took(seconds: number): string {
  return seconds < 90 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`;
}

export function report(report: Report): string {
  const lines = [marker(report.mark), `${report.ending?.heading ?? "**Review** of"} ${short(report.mark.sha)}`, ""];
  if (report.ending?.why) lines.push(`${oneLine(report.ending.why).replace(/^./, (first) => first.toUpperCase())}.`, "");

  const list = shown(report.findings);
  if (list.length === 0) {
    // A review that did not finish never says all is well.
    lines.push(report.ending ? "No findings so far." : "No problems found.");
  } else {
    lines.push(`${count(list.length, "finding")}${report.ending ? " so far" : ` in ${count(report.files, "file")}`}.`);
    for (const finding of list) {
      lines.push(`- **${severity(finding)}** · ${code(`${finding.path}:${finding.line}`)} ${oneLine(finding.title)}`);
    }
  }

  if (report.leftOut.length > 0) {
    const named = report.leftOut.slice(0, 20).map(code).join(", ");
    const more = report.leftOut.length > 20 ? ` and ${report.leftOut.length - 20} more` : "";
    lines.push("", `Too large to include the diff of: ${named}${more}.`);
  }

  const facts = [report.model];
  if (report.seconds !== undefined) facts.push(took(report.seconds));
  if (report.cost === "unknown") facts.push("cost unknown");
  else if (report.cost !== undefined) facts.push(`about $${report.cost.toFixed(2)}`);
  lines.push("", `<sub>${facts.join(" · ")}<br>${PROMOTION}</sub>`);

  return lines.join("\n");
}

export function lineComment(finding: Finding, suggest: boolean): string {
  const parts = [`**${severity(finding)}: ${oneLine(finding.title)}**`, safe(finding.body)];
  if (suggest && finding.suggestion !== undefined) {
    // A fence longer than any run of backticks inside cannot be closed early.
    const longest = Math.max(2, ...(finding.suggestion.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    parts.push(`${fence}suggestion\n${finding.suggestion.replace(/\n$/, "")}\n${fence}`);
  }

  return parts.join("\n\n");
}
