// Posting what was found: line comments where the diff shows the line.
import { hunks } from "./diff.ts";
import { shown, type Finding } from "./findings.ts";
import { GitHubError, type ChangedFile, type GitHub, type LineComment } from "./github.ts";
import { warning } from "./actions.ts";
import { lineComment } from "./render.ts";

export function lineComments(findings: Finding[], files: ChangedFile[]): LineComment[] {
  const comments: LineComment[] = [];
  for (const finding of shown(findings)) {
    const patch = files.find((file) => file.filename === finding.path)?.patch;
    const hunk = hunks(patch).find((lines) => lines.has(finding.line));
    if (!hunk) continue;
    const ranged = finding.start_line !== undefined && hunk.has(finding.start_line);
    // A suggestion replaces the lines the comment is on, so not a range we lost.
    const suggest = finding.start_line === undefined || ranged;
    comments.push({
      path: finding.path,
      line: finding.line,
      side: "RIGHT",
      ...(ranged ? { start_line: finding.start_line, start_side: "RIGHT" as const } : {}),
      body: lineComment(finding, suggest),
    });
  }

  return comments;
}

export async function postLineComments(
  github: GitHub,
  number: number,
  sha: string,
  findings: Finding[],
  files: ChangedFile[],
): Promise<void> {
  const comments = lineComments(findings, files);
  if (comments.length === 0) return;
  try {
    await github.createReview(number, sha, comments);
  } catch (error) {
    // The summary lists every finding, so the review is not lost.
    if (!(error instanceof GitHubError && error.status === 422)) throw error;
    warning(`GitHub refused the line comments, so the findings are in the summary only. ${error.message}`);
  }
}
