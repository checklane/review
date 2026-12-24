// A fake GitHub and a fake Messages API, and a way to run the built action
// against them.
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, type ServerResponse } from "node:http";
import { providers } from "./providers.ts";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import tar from "tar-stream";

export interface Entry {
  content?: string | Buffer;
  link?: string;
}

export async function tarball(entries: Record<string, Entry>): Promise<Buffer> {
  const pack = tar.pack();
  for (const [name, entry] of Object.entries(entries)) {
    if (entry.link) pack.entry({ name: `o-r-abc/${name}`, type: "symlink", linkname: entry.link });
    else pack.entry({ name: `o-r-abc/${name}` }, entry.content ?? "");
  }
  pack.finalize();
  const chunks: Buffer[] = [];
  for await (const chunk of pack) chunks.push(chunk as Buffer);
  return gzipSync(Buffer.concat(chunks));
}

// One turn of the model: the blocks it answers with, or a way to fail.
export type Turn =
  | { tools: { name: string; input: unknown }[] }
  | { end: true }
  | { stop: string }
  | { status: number }
  | { hang: true };

export interface World {
  head: string;
  headRepository: string;
  draft: boolean;
  body: string;
  files: { filename: string; status: string; additions: number; deletions: number; patch?: string }[];
  base: Record<string, string>;
  tree: Record<string, Entry>;
  turns: Turn[];
  // For OpenRouter's list, and for what a provider says a call cost.
  listed?: unknown[];
  cost?: number;
  keepsQuiet?: boolean;
}

export interface Seen {
  comments: { id: number; body: string; user: { type: string } }[];
  reviews: { commit_id: string; event: string; comments: { path: string; line: number; body: string }[] }[];
  model: { headers: Record<string, unknown>; body: Record<string, any> }[];
  github: string[];
}

export async function serve(world: World) {
  const seen: Seen = { comments: [], reviews: [], model: [], github: [] };
  const others = providers(world, seen);
  const archive = await tarball(world.tree);
  const pull = () => ({
    number: 7,
    title: "Charge at zero",
    body: world.body,
    draft: world.draft,
    head: { sha: world.head, repo: { full_name: world.headRepository } },
    base: { sha: "base000", repo: { full_name: "o/r" } },
  });

  const server = createServer(async (request, response) => {
    const url = new URL(request.url!, "http://x");
    let raw = "";
    for await (const chunk of request) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };

    const host = request.headers["x-host"] as string | undefined;
    if (host) return others(host, url.pathname, request.headers, body, response);

    if (url.pathname.startsWith("/v1/")) {
      if (url.pathname === "/v1/messages/count_tokens") return json({ input_tokens: 1000 });
      seen.model.push({ headers: request.headers, body });
      const turn = world.turns.shift() ?? { end: true };
      if ("status" in turn) return json({ type: "error", error: { type: "x", message: "no" } }, turn.status);
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
      const usage = { input_tokens: 500, output_tokens: 100, cache_creation_input_tokens: 500, cache_read_input_tokens: 0 };
      send("message_start", {
        message: { id: "m", type: "message", role: "assistant", model: body.model, content: [], stop_reason: null, usage },
      });
      if ("hang" in turn) return;
      const blocks = "tools" in turn ? turn.tools : [];
      blocks.forEach((block, index) => {
        send("content_block_start", { index, content_block: { type: "tool_use", id: `t${seen.model.length}-${index}`, name: block.name, input: {} } });
        send("content_block_delta", { index, delta: { type: "input_json_delta", partial_json: JSON.stringify(block.input) } });
        send("content_block_stop", { index });
      });
      const stop = "tools" in turn ? "tool_use" : "stop" in turn ? turn.stop : "end_turn";
      send("message_delta", { delta: { stop_reason: stop }, usage: { output_tokens: 100 } });
      send("message_stop", {});
      return response.end();
    }

    const path = url.pathname.replace("/repos/o/r", "");
    seen.github.push(`${request.method} ${path}`);
    if (path === "/pulls/7") return json(pull());
    if (path === "/pulls/7/files") return json(world.files);
    if (path === "/pulls/7/reviews") {
      seen.reviews.push(body);
      return json({});
    }
    if (path.startsWith("/contents/")) {
      const content = world.base[path.slice("/contents/".length)];
      if (content === undefined || url.searchParams.get("ref") !== "base000") return json({ message: "Not Found" }, 404);
      response.writeHead(200, { "content-type": "text/plain" });
      return response.end(content);
    }
    if (path === `/tarball/${world.head}`) {
      response.writeHead(200, { "content-type": "application/gzip" });
      return response.end(archive);
    }
    if (path === "/issues/7/comments" && request.method === "GET") return json(seen.comments);
    if (path === "/issues/7/comments") {
      const comment = { id: 1 + seen.comments.length, body: body.body, user: { type: "Bot" } };
      seen.comments.push(comment);
      return json(comment, 201);
    }
    const one = /^\/issues\/comments\/(\d+)$/.exec(path);
    if (one) {
      const comment = seen.comments.find((each) => each.id === Number(one[1]))!;
      if (request.method === "PATCH") comment.body = body.body;
      return json(comment);
    }
    return json({ message: "Not Found" }, 404);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return { seen, url, close: () => (server.closeAllConnections(), server.close()) };
}

export interface Run {
  code: number | null;
  out: string;
  state: Record<string, string>;
  summary: string;
}

export function job(world: World, url: string, inputs: Record<string, string> = {}, event = "pull_request") {
  const folder = mkdtempSync(join(tmpdir(), "review-"));
  const file = (name: string) => join(folder, name);
  writeFileSync(
    file("event.json"),
    JSON.stringify({
      pull_request: {
        number: 7,
        title: "Charge at zero",
        body: world.body,
        draft: world.draft,
        head: { sha: world.head, repo: { full_name: world.headRepository } },
        base: { sha: "base000", repo: { full_name: "o/r" } },
      },
    }),
  );
  writeFileSync(file("state"), "");
  writeFileSync(file("summary"), "");
  // Sends the SDK's calls to the fake, as nothing in the action may.
  writeFileSync(
    file("redirect.mjs"),
    // Anthropic keeps its own paths; the rest say which host they meant.
    `const real = fetch;
const fake = ${JSON.stringify(url)};
globalThis.fetch = (input, init = {}) => {
  const asked = new URL(String(input.url ?? input));
  if (asked.host === new URL(fake).host) return real(input, init);
  const headers = new Headers(init.headers);
  if (asked.host !== "api.anthropic.com") headers.set("x-host", asked.host);
  return real(fake + asked.pathname + asked.search, { ...init, headers });
};`,
  );
  const env: Record<string, string> = {
    PATH: process.env.PATH!,
    GITHUB_EVENT_NAME: event,
    GITHUB_EVENT_PATH: file("event.json"),
    GITHUB_REPOSITORY: "o/r",
    GITHUB_API_URL: url,
    GITHUB_RUN_ID: "100",
    GITHUB_STATE: file("state"),
    GITHUB_STEP_SUMMARY: file("summary"),
    RUNNER_TEMP: folder,
    ANTHROPIC_BASE_URL: "http://not-used.invalid",
    "INPUT_GITHUB-TOKEN": "ghs_token",
    "INPUT_ANTHROPIC-API-KEY": "sk-test",
  };
  // A test of another provider sets its own key only.
  if (Object.keys(inputs).some((name) => name.endsWith("-api-key") || name === "endpoint-url")) delete env["INPUT_ANTHROPIC-API-KEY"];
  for (const [name, value] of Object.entries(inputs)) env[`INPUT_${name.toUpperCase()}`] = value;

  const saved = () => {
    const state: Record<string, string> = {};
    for (const match of readFileSync(file("state"), "utf8").matchAll(/^(\w+)<<(\S+)\n([\s\S]*?)\n\2$/gm)) {
      state[`STATE_${match[1]}`] = match[3]!;
    }
    return state;
  };
  const start = (script: "main" | "post") => {
    const child = spawn(process.execPath, ["--import", file("redirect.mjs"), `dist/${script}.mjs`], {
      env: script === "post" ? { ...env, ...saved() } : env,
    });
    let out = "";
    child.stdout.on("data", (data) => (out += data));
    child.stderr.on("data", (data) => (out += data));
    const done = new Promise<Run>((resolve) =>
      child.on("close", (code) => resolve({ code, out, state: saved(), summary: readFileSync(file("summary"), "utf8") })),
    );
    return { child, done };
  };

  return { start, main: () => start("main").done, post: () => start("post").done };
}
