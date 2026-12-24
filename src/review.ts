// The agent loop: ask the model, run the tools it calls, until it is done, the
// money runs out or something goes wrong.
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import type { Answer, Chat, Turn } from "./chat/chat.ts";
import { completionsChat } from "./chat/completions.ts";
import { messagesChat } from "./chat/messages.ts";
import { responsesChat } from "./chat/responses.ts";
import type { Finding } from "./findings.ts";
import { cost, modelOf, priceFor, type Effort, type Model } from "./models.ts";
import { SYSTEM } from "./prompt.ts";
import { PROVIDERS } from "./providers.ts";
import type { Snapshot } from "./snapshot.ts";
import { FINISH, runTool, TOOLS, type Scope } from "./tools.ts";

const LEAST_OUTPUT = 2_000;
const MOST_TURNS = 60;
// Where the price is not known, a review is held to tokens instead.
const UNPRICED = { input: 400_000, output: 30_000 };

export type Outcome =
  | { finished: true }
  // Stopped at its limit: what it found by then stands.
  | { finished: false; cut: true; reason: string }
  | { finished: false; cut: false; reason: string };

export interface Result {
  outcome: Outcome;
  // Dollars, undefined when nobody can say.
  cost: number | undefined;
}

export interface Request {
  model: Model;
  apiKey: string;
  // The provider's own address, or your endpoint's.
  baseURL: string;
  effort: Effort | undefined;
  maxCost: number;
  prompt: string;
  snapshot: Snapshot;
  scope: Scope;
  // Filled as the model reports, so what it found outlives a failure.
  findings: Finding[];
  progress?: (spent: number | undefined) => void;
}

// Claude ends its turn when it is done. Other models are asked to say so with a
// tool, so that one that cannot call tools never passes as "no problems".
export function mustFinish(model: Model): boolean {
  return model.provider !== "anthropic";
}

function open(request: Request): Chat {
  const finish = mustFinish(request.model);
  const options = {
    apiKey: request.apiKey,
    baseURL: request.baseURL,
    model: request.model,
    effort: request.effort,
    system: finish ? `${SYSTEM}\n\nWhen you are done, call finish_review. The review counts only if you do.` : SYSTEM,
    prompt: request.prompt,
    tools: finish ? [...TOOLS, FINISH] : TOOLS,
  };
  switch (PROVIDERS[request.model.provider].api) {
    case "messages":
      return messagesChat(options);
    case "responses":
      return responsesChat(options);
    case "completions":
      return completionsChat(options);
  }
}

// Dollars for one answer, undefined when neither the provider nor the table
// can say.
function priced(model: Model, turn: Turn): number | undefined {
  if (turn.cost !== undefined) return turn.cost;
  let total = 0;
  for (const each of turn.usage) {
    const served = each.model && each.model !== model.id ? modelOf(model.provider, each.model) : model;
    const spent = cost(served.known ? served : model, each.usage);
    if (spent === undefined) return undefined;
    total += spent;
  }

  return total;
}

// A provider's words can quote the key back.
const without = (key: string, text: string) => (key ? text.split(key).join("***") : text);

export async function review(request: Request): Promise<Result> {
  const { model, findings, maxCost } = request;
  const name = PROVIDERS[model.provider].name;
  let spent = 0;
  // False once a call's cost cannot be said.
  let known = true;
  let reported = false;
  let tokens = { input: 0, output: 0 };
  // How much of the prompt the last call left in the cache.
  let cached = 0;
  let warned = false;
  let nudged = false;
  const money = () => (known && (model.known || reported) ? spent : undefined);
  const limit = () => (model.known || reported ? "it reached its max-cost" : "it reached its token limit");
  const ended = (outcome: Outcome): Result => ({ outcome, cost: money() });
  const cut = (reason: string) => ended({ finished: false, cut: true, reason });
  const failed = (reason: string) => ended({ finished: false, cut: false, reason: without(request.apiKey, reason) });

  try {
    const chat = open(request);
    for (let turn = 0; turn < MOST_TURNS; turn++) {
      const size = await chat.size();
      let room = chat.mostOutput;
      const rates = priceFor(model, size);
      if (rates) {
        const prompt = (Math.min(cached, size) * rates.cacheRead + Math.max(0, size - cached) * rates.cacheWrite) / 1_000_000;
        room = Math.min(room, Math.floor(((maxCost - spent - prompt) * 1_000_000) / rates.output));
      } else if (reported) {
        // The provider says what each call cost, so the cap holds one call late.
        if (spent >= maxCost) room = 0;
      } else {
        if (tokens.input + size > UNPRICED.input) return cut("it reached its token limit");
        room = Math.min(room, UNPRICED.output - tokens.output);
      }
      if (room < LEAST_OUTPUT) return cut(limit());

      const answer = await chat.ask(room);
      for (const each of answer.usage) {
        const prompted =
          (each.usage.input_tokens ?? 0) + (each.usage.cache_creation_input_tokens ?? 0) + (each.usage.cache_read_input_tokens ?? 0);
        cached = prompted;
        tokens = { input: tokens.input + prompted, output: tokens.output + (each.usage.output_tokens ?? 0) };
      }
      if (answer.cost !== undefined) reported = true;
      const price = priced(model, answer);
      if (price === undefined) known = false;
      spent += price ?? 0;
      request.progress?.(money());

      const { stop } = answer;
      if (typeof stop === "object") return failed(stop.failed);
      if (stop === "refused") return failed("the model declined to review it");
      if (stop === "length") return room < chat.mostOutput ? cut(limit()) : failed("the model's answer was cut off");
      if (stop === "continue") continue;
      if (stop === "end") {
        if (!mustFinish(model)) return ended({ finished: true });
        if (nudged) {
          return failed("the model did not use its tools to finish the review. It, or the endpoint, may not support tool calling");
        }
        nudged = true;
        chat.answer([], "Go on reviewing with the tools. When you are done, call finish_review.");
        continue;
      }

      const answers: Answer[] = [];
      let done = false;
      for (const call of answer.calls) {
        if (call.name === FINISH.name) {
          done = true;
          answers.push({ call, text: "Done.", error: false });
          continue;
        }
        const result = await runTool(call.name, call.input, request.snapshot, request.scope, findings);
        answers.push({ call, text: result.text, error: result.error ?? false });
      }
      request.progress?.(money());
      if (done) return ended({ finished: true });
      const spending = !warned && money() !== undefined && spent > maxCost * 0.6;
      if (spending) warned = true;
      chat.answer(answers, spending ? "Most of this review's budget is spent. Report what you are sure of now, then end." : undefined);
    }

    return cut("it reached its limit of steps");
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError || error instanceof OpenAI.AuthenticationError) {
      return failed(`${name} refused the API key`);
    }
    if (error instanceof Anthropic.APIError || error instanceof OpenAI.APIError) {
      const hint =
        model.provider !== "anthropic" && (error.status === 400 || error.status === 404 || error.status === 422)
          ? `. Check that ${model.id} supports tool calling${request.effort ? " and `effort`" : ""}`
          : "";
      return failed(`${name} answered ${error.status ?? "nothing"}: ${error.message.slice(0, 300)}${hint}`);
    }
    throw error;
  }
}
