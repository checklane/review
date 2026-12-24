// Runs after the main step however it ended, and writes what was found when it
// did not get that far itself: a time limit, a cancelled run or a crash.
import { input, log, mask, state as saved, type Env } from "./actions.ts";
import { GitHub } from "./github.ts";
import { postLineComments } from "./post-review.ts";
import { readMark, report } from "./render.ts";
import * as states from "./state.ts";

export async function post(env: Env): Promise<void> {
  const file = saved(env, "file");
  const state = file ? states.read(file) : undefined;
  if (!state || state.done) return;

  const token = input(env, "github-token");
  mask(token);
  const github = new GitHub(token, env.GITHUB_REPOSITORY!, env.GITHUB_API_URL);

  // A newer push has its own run, which owns the comment from now on.
  const pull = await github.pullRequest(state.number);
  if (pull.head.sha !== state.sha) return log("A newer push is being reviewed.");
  const comment = await github.comment(state.commentId);
  if (readMark(comment.body)?.run !== state.run) return log("Another run has taken over the comment.");

  // The summary first: the runner may not give this step long.
  await github.updateComment(
    state.commentId,
    report({
      mark: { run: state.run, sha: state.sha },
      findings: state.findings,
      files: state.files,
      leftOut: state.leftOut,
      model: state.model,
      cost: state.cost,
      ending: { heading: "**Stopped before it finished reviewing**" },
    }),
  );
  if (!state.linesPosted && state.findings.length > 0) {
    await postLineComments(github, state.number, state.sha, state.findings, await github.changedFiles(state.number));
  }
}
