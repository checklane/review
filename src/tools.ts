// The only things the model can do: list, read and search the head commit,
// and report a finding. No shell, no network, no writing.
import type { Tool } from "./chat/chat.ts";
import type { Finding } from "./findings.ts";
import { glob, matchAny } from "./glob.ts";
import type { Snapshot } from "./snapshot.ts";

const MOST_CHARACTERS = 40_000;
const MOST_LINES = 600;
const MOST_MATCHES = 100;

export const TOOLS: Tool[] = [
  {
    name: "list_files",
    description: "Lists the repository's files at the pull request's head, optionally those matching a path pattern such as `src/**/*.go` or a folder.",
    parameters: {
      type: "object",
      properties: { pattern: { type: "string" } },
      additionalProperties: false,
    },
  },
  {
    name: "read_file",
    description: `Reads a file at the pull request's head, with line numbers, at most ${MOST_LINES} lines from \`offset\`.`,
    parameters: {
      type: "object",
      properties: { path: { type: "string" }, offset: { type: "integer" }, limit: { type: "integer" } },
      required: ["path"],
      additionalProperties: false,
    },
  },
  {
    name: "search",
    description: "Finds lines containing a text, exactly and case-sensitively (not a regular expression), optionally only in files matching a pattern.",
    parameters: {
      type: "object",
      properties: { text: { type: "string" }, pattern: { type: "string" } },
      required: ["text"],
      additionalProperties: false,
    },
  },
  {
    name: "report_finding",
    description:
      "Reports one defect. Call it as soon as you are sure of one: what is reported is kept even if the review is cut short. `line` is the line in the new file. `suggestion` is the exact new text for the lines from `start_line` (or `line`) to `line`, only when that replacement alone fixes it.",
    parameters: {
      type: "object",
      properties: {
        severity: { type: "string", enum: ["must_fix", "minor"] },
        path: { type: "string" },
        line: { type: "integer" },
        start_line: { type: "integer" },
        title: { type: "string" },
        body: { type: "string" },
        suggestion: { type: "string" },
      },
      required: ["severity", "path", "line", "title", "body"],
      additionalProperties: false,
    },
  },
];

// For models that must say they are done (see review.ts).
export const FINISH: Tool = {
  name: "finish_review",
  description: "Ends the review. Call it once, after every finding is reported, or at once if there is none.",
  parameters: { type: "object", properties: {}, additionalProperties: false },
};

export interface Scope {
  paths: string[];
  ignore: string[];
}

export function inScope(scope: Scope, path: string): boolean {
  return (scope.paths.length === 0 || matchAny(scope.paths, path)) && !matchAny(scope.ignore, path);
}

export interface ToolResult {
  text: string;
  error?: boolean;
}

const refuse = (text: string): ToolResult => ({ text, error: true });

function capped(text: string): string {
  return text.length > MOST_CHARACTERS ? `${text.slice(0, MOST_CHARACTERS)}\n… cut off. Ask for less.` : text;
}

export async function runTool(
  name: string,
  raw: unknown,
  snapshot: Snapshot,
  scope: Scope,
  findings: Finding[],
): Promise<ToolResult> {
  const given = (raw ?? {}) as Record<string, unknown>;
  const text = (key: string) => (typeof given[key] === "string" ? (given[key] as string) : "");
  const number = (key: string) => (Number.isInteger(given[key]) ? (given[key] as number) : undefined);
  const path = text("path").replace(/^\.?\//, "");

  switch (name) {
    case "list_files": {
      const pattern = text("pattern");
      const matcher = pattern ? glob(pattern) : undefined;
      const found = snapshot.paths().filter((each) => !matcher || matcher.test(each));
      return { text: capped(found.join("\n") || "No files.") };
    }
    case "read_file": {
      const content = await snapshot.read(path);
      if (content === undefined) return refuse(`No readable file at ${path}. It may be missing, binary, a symlink or over 1 MB.`);
      const lines = content.split("\n");
      const from = Math.max(1, number("offset") ?? 1);
      const count = Math.min(MOST_LINES, Math.max(1, number("limit") ?? MOST_LINES));
      const slice = lines.slice(from - 1, from - 1 + count).map((line, index) => `${from + index}\t${line}`);
      const more = from - 1 + count < lines.length ? `\n… ${lines.length} lines in all.` : "";
      return { text: capped(slice.join("\n") + more) };
    }
    case "search": {
      if (!snapshot.files) return refuse("This repository is too large to search. Use list_files and read_file.");
      const wanted = text("text");
      if (!wanted) return refuse("Give the text to search for.");
      const pattern = text("pattern");
      const matcher = pattern ? glob(pattern) : undefined;
      const matches: string[] = [];
      for (const [file, content] of snapshot.files) {
        if (matcher && !matcher.test(file)) continue;
        if (!content.includes(wanted)) continue;
        for (const [index, line] of content.split("\n").entries()) {
          if (line.includes(wanted)) matches.push(`${file}:${index + 1}: ${line.slice(0, 300)}`);
          if (matches.length >= MOST_MATCHES) break;
        }
        if (matches.length >= MOST_MATCHES) break;
      }
      return { text: capped(matches.join("\n") || "No matches.") };
    }
    case "report_finding": {
      const severity = text("severity");
      const line = number("line");
      const title = text("title").trim();
      const body = text("body").trim();
      if ((severity !== "must_fix" && severity !== "minor") || !line || line < 1 || !title || !body) {
        return refuse("A finding needs a severity, a path, a line, a title and a body.");
      }
      if (!snapshot.has(path)) return refuse(`${path} is not a file at the head commit.`);
      if (!inScope(scope, path)) return refuse(`${path} is not under review. Leave it out.`);
      if (findings.some((each) => each.path === path && each.line === line)) {
        return refuse("That line already has a finding.");
      }
      const start = number("start_line");
      findings.push({
        severity,
        path,
        line,
        ...(start && start > 0 && start < line ? { start_line: start } : {}),
        title: title.slice(0, 200),
        body: body.slice(0, 2000),
        ...(typeof given.suggestion === "string" && given.suggestion !== "" ? { suggestion: text("suggestion").slice(0, 4000) } : {}),
      });
      return { text: "Reported." };
    }
    default:
      return refuse(`There is no tool ${name}.`);
  }
}
