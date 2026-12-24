// The little of GitHub's runner protocol the action needs.
import { appendFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

export type Env = Record<string, string | undefined>;

export function input(env: Env, name: string): string {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}

// A `::` at the start of a line is a command to the runner, so nothing that
// came from a pull request or a model may start one.
function escapeCommand(text: string): string {
  return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}

export function log(text: string): void {
  console.log(text.replace(/[\r\n]+/g, " ").replace(/^\s*::/, ": :"));
}

export function notice(text: string): void {
  console.log(`::notice::${escapeCommand(text)}`);
}

export function warning(text: string): void {
  console.log(`::warning::${escapeCommand(text)}`);
}

export function fail(text: string): void {
  console.log(`::error::${escapeCommand(text)}`);
  process.exitCode = 1;
}

export function mask(secret: string): void {
  if (secret) console.log(`::add-mask::${escapeCommand(secret)}`);
}

function appendFile(path: string | undefined, text: string): void {
  if (path) appendFileSync(path, text);
}

export function saveState(env: Env, name: string, value: string): void {
  const end = `end-${randomUUID()}`;
  appendFile(env.GITHUB_STATE, `${name}<<${end}\n${value}\n${end}\n`);
}

export function state(env: Env, name: string): string {
  return env[`STATE_${name}`] ?? "";
}

export function summary(env: Env, markdown: string): void {
  appendFile(env.GITHUB_STEP_SUMMARY, `${markdown}\n`);
}
