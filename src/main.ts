import { readFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { fail, input, log, mask, notice, saveState, summary, warning, type Env } from "./actions.ts";
import type { Finding } from "./findings.ts";
import { GitHub, GitHubError, type ChangedFile, type PullRequest } from "./github.ts";
import { PRICES_READ } from "./models.ts";
import { describe, NotSupported } from "./openrouter.ts";
import { effortFor, hasKey, OptionsError, readOptions, type Options } from "./options.ts";
import { postLineComments } from "./post-review.ts";
import { prompt } from "./prompt.ts";
import { PROVIDERS } from "./providers.ts";
import { couldNot, PROMOTION, readMark, report, reviewing, type Mark } from "./render.ts";
import { review } from "./review.ts";
import { snapshot } from "./snapshot.ts";
import * as states from "./state.ts";
import { inScope } from "./tools.ts";

const MOST_DIFF_TOKENS = 150_000;
const CHARACTERS_PER_TOKEN = 3;

// Why this run reviews nothing and is still fine, if so.
function skip(pull: PullRequest, env: Env): string | undefined {
  if (pull.head.repo?.full_name !== pull.base.repo.full_name) {
    return "Skipped: pull requests from forks are not reviewed, as GitHub gives their runs no secrets.";
  }
  if (pull.draft) return "Skipped: a draft. It is reviewed when marked ready for review.";
  if (env.GITHUB_ACTOR === "dependabot[bot]" && !hasKey(env)) {
    return "Skipped: Dependabot runs get no Actions secrets. Add your API key to Dependabot secrets to review these.";
  }

  return undefined;
}

function refusal(event: string): string | undefined {
  if (event === "pull_request") return undefined;
  if (event === "pull_request_target") {
    return "This action does not run on pull_request_target: that event has your secrets for anyone's pull request. Use `on: pull_request`.";
  }

  return `This action runs on \`pull_request\` only, not on ${event}.`;
}

// Makes the summary comment, or takes over the one an earlier run left.
async function claimComment(github: GitHub, number: number, mark: Mark): Promise<number> {
  const earlier = (await github.comments(number)).find((comment) => comment.user?.type === "Bot" && readMark(comment.body));
  if (earlier) return (await github.updateComment(earlier.id, reviewing(mark))).id;

  return (await github.createComment(number, reviewing(mark))).id;
}

export async function main(env: Env): Promise<void> {
  const started = Date.now();
  const token = input(env, "github-token");
  mask(token);
  for (const provider of Object.values(PROVIDERS)) mask(input(env, provider.keyInput));

  const refused = refusal(env.GITHUB_EVENT_NAME ?? "");
  if (refused) return fail(refused);

  const event = JSON.parse(readFileSync(env.GITHUB_EVENT_PATH!, "utf8")) as { pull_request: PullRequest };
  const pull = event.pull_request;
  const skipped = skip(pull, env);
  if (skipped) {
    notice(skipped);
    return summary(env, skipped);
  }

  let options: Options;
  try {
    options = readOptions(env);
    if (options.model.provider === "openrouter") options.model = await describe(options.model);
    options.effort = effortFor(options.model, options.asked);
  } catch (error) {
    if (error instanceof OptionsError || error instanceof NotSupported) return fail(error.message);
    throw error;
  }
  if (!token) return fail("`github-token` is empty.");

  const github = new GitHub(token, env.GITHUB_REPOSITORY!, env.GITHUB_API_URL);
  const all = await github.changedFiles(pull.number);
  const files: ChangedFile[] = all.filter((file) => inScope(options, file.filename));
  if (files.length === 0) {
    const why = `Nothing to review: none of the ${all.length} changed files is under review (\`paths\`, \`ignore\`).`;
    notice(why);
    return summary(env, why);
  }

  const run = `${env.GITHUB_RUN_ID ?? "0"}.${env.GITHUB_RUN_ATTEMPT ?? "1"}.${randomUUID().slice(0, 8)}`;
  const mark: Mark = { run, sha: pull.head.sha };
  let commentId: number;
  try {
    commentId = await claimComment(github, pull.number, mark);
  } catch (error) {
    if (error instanceof GitHubError && error.status === 403) {
      return fail("Cannot comment on the pull request. Give the workflow `permissions: { contents: read, pull-requests: write }`.");
    }
    throw error;
  }

  const findings: Finding[] = [];
  const state: states.State = {
    number: pull.number,
    commentId,
    run,
    sha: mark.sha,
    model: options.model.id,
    findings,
    leftOut: [],
    files: files.length,
    linesPosted: false,
    done: false,
  };
  const stateFile = join(env.RUNNER_TEMP!, `checklane-review-${run}.json`);
  const keep = () => states.write(stateFile, state);
  keep();
  saveState(env, "file", stateFile);

  try {
    const guidance: { path: string; content: string }[] = [];
    // From the base, so a pull request cannot rewrite what it is judged by.
    for (const path of ["AGENTS.md", "CLAUDE.md"]) {
      const content = await github.file(path, pull.base.sha);
      if (content?.trim()) guidance.push({ path, content });
    }

    // The diff is sent again on every turn, so it may take only part of the money.
    const affordable = options.model.known ? (options.maxCost * 0.4 * 1_000_000) / options.model.known.price.cacheWrite : Infinity;
    const mostDiff = Math.floor(Math.min(MOST_DIFF_TOKENS, affordable)) * CHARACTERS_PER_TOKEN;
    const { text, leftOut } = prompt({ pull, files, guidance, instructions: options.instructions }, mostDiff);
    state.leftOut = leftOut;
    keep();

    log(`Reviewing ${files.length} files with ${options.model.id} at ${PROVIDERS[options.model.provider].name}.`);
    if (options.model.known) {
      log(`Stops before spending $${options.maxCost.toFixed(2)}, by list prices read on ${PRICES_READ}.`);
    } else if (options.model.provider === "xai" || options.model.provider === "openrouter") {
      warning(`No price is known for ${options.model.id}. max-cost applies to what ${PROVIDERS[options.model.provider].name} reports, so it stops only after the call that passes it.`);
    } else {
      warning(`No price is known for ${options.model.id}, so max-cost does not apply. The review is held to 400,000 input and 30,000 output tokens instead.`);
    }
    const result = await review({
      // The key goes to its provider's own address and nowhere else, whatever
      // the workflow's environment says.
      apiKey: options.apiKey,
      baseURL: options.baseURL,
      model: options.model,
      effort: options.effort,
      maxCost: options.maxCost,
      prompt: text,
      snapshot: await snapshot(github, pull.head.sha),
      scope: options,
      findings,
      progress: (spent) => {
        state.cost = spent ?? "unknown";
        keep();
      },
    });

    const { outcome } = result;
    await postLineComments(github, pull.number, mark.sha, findings, all);
    state.linesPosted = true;
    keep();

    const body = report({
      mark,
      findings,
      files: files.length,
      leftOut,
      model: options.model.id,
      seconds: (Date.now() - started) / 1000,
      cost: result.cost ?? "unknown",
      ...(outcome.finished
        ? {}
        : { ending: { heading: outcome.cut ? "**Review cut short** of" : "**Couldn't finish reviewing**", why: outcome.reason } }),
    });
    await github.updateComment(commentId, body);
    state.done = true;
    keep();
    summary(env, body.replace(`<br>${PROMOTION}`, ""));
    log(`${findings.length} findings.`);
    if (!outcome.finished && !outcome.cut) fail(`The review did not finish: ${outcome.reason}.`);
  } catch (error) {
    const said = error instanceof Error ? error.message : String(error);
    const reason = options.apiKey ? said.split(options.apiKey).join("***") : said;
    fail(`Couldn't review: ${reason}`);
    // What was found before the failure still stands, so the post step writes it.
    if (findings.length === 0) {
      await github.updateComment(commentId, couldNot(mark, reason));
      state.done = true;
      keep();
    }
  }
}
