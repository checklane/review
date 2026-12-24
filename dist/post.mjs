import { createRequire } from "node:module"; const require = createRequire(import.meta.url);

// src/actions.ts
function input(env, name) {
  return (env[`INPUT_${name.replace(/ /g, "_").toUpperCase()}`] ?? "").trim();
}
function escapeCommand(text) {
  return text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");
}
function log(text) {
  console.log(text.replace(/[\r\n]+/g, " ").replace(/^\s*::/, ": :"));
}
function warning(text) {
  console.log(`::warning::${escapeCommand(text)}`);
}
function mask(secret) {
  if (secret) console.log(`::add-mask::${escapeCommand(secret)}`);
}
function state(env, name) {
  return env[`STATE_${name}`] ?? "";
}

// src/github.ts
var GitHubError = class extends Error {
  status;
  constructor(status, message) {
    super(message);
    this.status = status;
  }
};
var GitHub = class {
  token;
  repository;
  api;
  constructor(token, repository, api = "https://api.github.com") {
    this.token = token;
    this.repository = repository;
    this.api = api.replace(/\/$/, "");
  }
  async request(path, init = {}) {
    const method = init.method ?? "GET";
    for (let attempt = 1; ; attempt++) {
      const response = await fetch(`${this.api}/repos/${this.repository}${path}`, {
        method,
        headers: {
          Accept: init.accept ?? "application/vnd.github+json",
          Authorization: `Bearer ${this.token}`,
          "User-Agent": "checklane-review-action",
          "X-GitHub-Api-Version": "2022-11-28"
        },
        body: init.body === void 0 ? void 0 : JSON.stringify(init.body),
        signal: AbortSignal.timeout(12e4)
      });
      if (response.ok) return response;
      if (method === "GET" && response.status >= 500 && attempt < 3) {
        await new Promise((resolve) => setTimeout(resolve, attempt * 1e3));
        continue;
      }
      const text = await response.text();
      throw new GitHubError(response.status, `GitHub answered ${response.status} to ${method} ${path.split("?")[0]}: ${text.slice(0, 300)}`);
    }
  }
  async json(path, init) {
    return await (await this.request(path, init)).json();
  }
  async pages(path, most) {
    const items = [];
    for (let page = 1; items.length < most; page++) {
      const batch = await this.json(`${path}${path.includes("?") ? "&" : "?"}per_page=100&page=${page}`);
      items.push(...batch);
      if (batch.length < 100) break;
    }
    return items;
  }
  pullRequest(number) {
    return this.json(`/pulls/${number}`);
  }
  // GitHub lists 3000 files at most.
  changedFiles(number) {
    return this.pages(`/pulls/${number}/files`, 3e3);
  }
  // A file's text at a commit, or undefined when there is none.
  async file(path, ref) {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    try {
      const response = await this.request(`/contents/${encoded}?ref=${ref}`, { accept: "application/vnd.github.raw+json" });
      if (response.headers.get("content-type")?.includes("application/json")) return void 0;
      return await response.text();
    } catch (error) {
      if (error instanceof GitHubError && error.status === 404) return void 0;
      throw error;
    }
  }
  async tree(sha) {
    const tree = await this.json(`/git/trees/${sha}?recursive=1`);
    return tree.tree.filter((entry) => entry.type === "blob" && entry.mode !== "120000").map((entry) => entry.path);
  }
  async tarball(sha) {
    const response = await this.request(`/tarball/${sha}`);
    if (!response.body) throw new Error("GitHub sent an empty tarball.");
    return response.body;
  }
  comments(number) {
    return this.pages(`/issues/${number}/comments`, 3e3);
  }
  comment(id) {
    return this.json(`/issues/comments/${id}`);
  }
  createComment(number, body) {
    return this.json(`/issues/${number}/comments`, { method: "POST", body: { body } });
  }
  updateComment(id, body) {
    return this.json(`/issues/comments/${id}`, { method: "PATCH", body: { body } });
  }
  async createReview(number, commit, comments) {
    await this.request(`/pulls/${number}/reviews`, {
      method: "POST",
      body: { commit_id: commit, event: "COMMENT", comments }
    });
  }
};

// src/diff.ts
function hunks(patch) {
  const result = [];
  let line = 0;
  for (const text of (patch ?? "").split("\n")) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(text);
    if (header) {
      line = Number(header[1]);
      result.push(/* @__PURE__ */ new Set());
    } else if (text.startsWith("+") || text.startsWith(" ")) {
      result.at(-1)?.add(line);
      line++;
    }
  }
  return result;
}

// src/findings.ts
var MOST_SHOWN = 5;
function shown(findings) {
  return [...findings].sort((a, b) => Number(a.severity === "minor") - Number(b.severity === "minor")).slice(0, MOST_SHOWN);
}

// src/render.ts
var BREAK = "\u200B";
function safe(text) {
  return text.replace(/<(?=[a-zA-Z!/?])/g, `<${BREAK}`).replace(/!\[/g, `!${BREAK}[`).replace(/\]([(:[])/g, `]${BREAK}$1`).replace(/:\/\//g, `:${BREAK}//`).replace(/\bwww\./gi, (found) => `${found.slice(0, 3)}${BREAK}.`).replace(/@(?=[\w-])/g, `@${BREAK}`).replace(/&(?=#?\w+;)/g, `&${BREAK}`);
}
var oneLine = (text) => safe(text.replace(/\s+/g, " ").trim());
var code = (text) => `\`${text.replace(/[`\r\n]/g, "")}\``;
var short = (sha) => sha.slice(0, 7);
var severity = (finding) => finding.severity === "must_fix" ? "Must fix" : "Minor";
var MARKER = "<!-- checklane-review ";
function marker(mark) {
  return `${MARKER}${JSON.stringify(mark)} -->`;
}
function readMark(body) {
  if (!body.startsWith(MARKER)) return void 0;
  try {
    return JSON.parse(body.slice(MARKER.length, body.indexOf(" -->")));
  } catch {
    return void 0;
  }
}
var PROMOTION = "Want several reviewers, memory, or no API key? [Checklane Review](https://checklane.sh/?utm_source=review-action)";
function count(number, word) {
  return `${number} ${word}${number === 1 ? "" : "s"}`;
}
function took(seconds) {
  return seconds < 90 ? `${Math.round(seconds)} s` : `${Math.round(seconds / 60)} min`;
}
function report(report2) {
  const lines = [marker(report2.mark), `${report2.ending?.heading ?? "**Review** of"} ${short(report2.mark.sha)}`, ""];
  if (report2.ending?.why) lines.push(`${oneLine(report2.ending.why).replace(/^./, (first) => first.toUpperCase())}.`, "");
  const list = shown(report2.findings);
  if (list.length === 0) {
    lines.push(report2.ending ? "No findings so far." : "No problems found.");
  } else {
    lines.push(`${count(list.length, "finding")}${report2.ending ? " so far" : ` in ${count(report2.files, "file")}`}.`);
    for (const finding of list) {
      lines.push(`- **${severity(finding)}** \xB7 ${code(`${finding.path}:${finding.line}`)} ${oneLine(finding.title)}`);
    }
  }
  if (report2.leftOut.length > 0) {
    const named = report2.leftOut.slice(0, 20).map(code).join(", ");
    const more = report2.leftOut.length > 20 ? ` and ${report2.leftOut.length - 20} more` : "";
    lines.push("", `Too large to include the diff of: ${named}${more}.`);
  }
  const facts = [report2.model];
  if (report2.seconds !== void 0) facts.push(took(report2.seconds));
  if (report2.cost === "unknown") facts.push("cost unknown");
  else if (report2.cost !== void 0) facts.push(`about $${report2.cost.toFixed(2)}`);
  lines.push("", `<sub>${facts.join(" \xB7 ")}<br>${PROMOTION}</sub>`);
  return lines.join("\n");
}
function lineComment(finding, suggest) {
  const parts = [`**${severity(finding)}: ${oneLine(finding.title)}**`, safe(finding.body)];
  if (suggest && finding.suggestion !== void 0) {
    const longest = Math.max(2, ...(finding.suggestion.match(/`+/g) ?? []).map((run) => run.length));
    const fence = "`".repeat(longest + 1);
    parts.push(`${fence}suggestion
${finding.suggestion.replace(/\n$/, "")}
${fence}`);
  }
  return parts.join("\n\n");
}

// src/post-review.ts
function lineComments(findings, files) {
  const comments = [];
  for (const finding of shown(findings)) {
    const patch = files.find((file) => file.filename === finding.path)?.patch;
    const hunk = hunks(patch).find((lines) => lines.has(finding.line));
    if (!hunk) continue;
    const ranged = finding.start_line !== void 0 && hunk.has(finding.start_line);
    const suggest = finding.start_line === void 0 || ranged;
    comments.push({
      path: finding.path,
      line: finding.line,
      side: "RIGHT",
      ...ranged ? { start_line: finding.start_line, start_side: "RIGHT" } : {},
      body: lineComment(finding, suggest)
    });
  }
  return comments;
}
async function postLineComments(github, number, sha, findings, files) {
  const comments = lineComments(findings, files);
  if (comments.length === 0) return;
  try {
    await github.createReview(number, sha, comments);
  } catch (error) {
    if (!(error instanceof GitHubError && error.status === 422)) throw error;
    warning(`GitHub refused the line comments, so the findings are in the summary only. ${error.message}`);
  }
}

// src/state.ts
import { readFileSync, renameSync, writeFileSync } from "node:fs";
function read(path) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return void 0;
  }
}

// src/post.ts
async function post(env) {
  const file = state(env, "file");
  const state2 = file ? read(file) : void 0;
  if (!state2 || state2.done) return;
  const token = input(env, "github-token");
  mask(token);
  const github = new GitHub(token, env.GITHUB_REPOSITORY, env.GITHUB_API_URL);
  const pull = await github.pullRequest(state2.number);
  if (pull.head.sha !== state2.sha) return log("A newer push is being reviewed.");
  const comment = await github.comment(state2.commentId);
  if (readMark(comment.body)?.run !== state2.run) return log("Another run has taken over the comment.");
  await github.updateComment(
    state2.commentId,
    report({
      mark: { run: state2.run, sha: state2.sha },
      findings: state2.findings,
      files: state2.files,
      leftOut: state2.leftOut,
      model: state2.model,
      cost: state2.cost,
      ending: { heading: "**Stopped before it finished reviewing**" }
    })
  );
  if (!state2.linesPosted && state2.findings.length > 0) {
    await postLineComments(github, state2.number, state2.sha, state2.findings, await github.changedFiles(state2.number));
  }
}

// src/post-entry.ts
await post(process.env).catch((error) => warning(error instanceof Error ? error.message : String(error)));
