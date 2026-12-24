// What the post step needs when the main step was stopped, kept in the
// runner's temporary folder. No tool of the model can read it.
import { readFileSync, renameSync, writeFileSync } from "node:fs";
import type { Finding } from "./findings.ts";

export interface State {
  number: number;
  commentId: number;
  run: string;
  sha: string;
  model: string;
  cost?: number | "unknown";
  findings: Finding[];
  leftOut: string[];
  files: number;
  linesPosted: boolean;
  // The main step wrote its own ending on the pull request.
  done: boolean;
}

export function write(path: string, state: State): void {
  // Renamed into place, so a kill leaves the old file or the new one.
  writeFileSync(`${path}.tmp`, JSON.stringify(state));
  renameSync(`${path}.tmp`, path);
}

export function read(path: string): State | undefined {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as State;
  } catch {
    return undefined;
  }
}
