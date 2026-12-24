// The agent loop: ask the model, run the tools it calls, until it ends its
// turn, the money runs out or something goes wrong.
import Anthropic from "@anthropic-ai/sdk";
import type { Finding } from "./findings.ts";
import { cost, priceFor, type Model, type Usage } from "./models.ts";
import type { Effort } from "./options.ts";
import { SYSTEM } from "./prompt.ts";
import type { Snapshot } from "./snapshot.ts";
import { runTool, TOOLS, type Scope } from "./tools.ts";

const MOST_OUTPUT = 32_000;
const LEAST_OUTPUT = 2_000;
const MOST_TURNS = 60;
const IDLE_MILLISECONDS = 5 * 60_000;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";
// A model with no price is held to tokens instead.
const UNPRICED = { input: 400_000, output: 30_000 };

export type Outcome =
  | { finished: true }
  // Stopped at its limit: what it found by then stands.
  | { finished: false; cut: true; reason: string }
  | { finished: false; cut: false; reason: string };

export interface Result {
  outcome: Outcome;
  // Dollars, undefined for a model with no price.
  cost: number | undefined;
}

export interface Request {
  client: Anthropic;
  model: Model;
  effort: Effort;
  maxCost: number;
  prompt: string;
  snapshot: Snapshot;
  scope: Scope;
  // Filled as the model reports, so what it found outlives a failure.
  findings: Finding[];
  progress?: (spent: number | undefined) => void;
}

// What a response cost: each attempt by its own model, where a fallback served.
function spentOn(model: string, message: Anthropic.Beta.BetaMessage): number | undefined {
  const attempts = (message.usage.iterations ?? []).filter((each) => each.type === "message" || each.type === "fallback_message");
  if (attempts.length === 0) return cost(message.model, message.usage) ?? cost(model, message.usage);

  let total = 0;
  for (const attempt of attempts) {
    const used = attempt as Usage & { model?: string };
    const price = cost(used.model ?? message.model, used) ?? cost(model, used);
    if (price === undefined) return undefined;
    total += price;
  }

  return total;
}

export async function review(request: Request): Promise<Result> {
  const { client, model, findings } = request;
  const priced = model.known !== undefined;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: request.prompt }];
  const base = {
    model: model.id,
    system: SYSTEM,
    tools: TOOLS,
  };
  let spent = 0;
  let tokens = { input: 0, output: 0 };
  // How much of the prompt the last call left in the cache.
  let cached = 0;
  let warned = false;
  const ended = (outcome: Outcome): Result => ({ outcome, cost: priced ? spent : undefined });
  const cut = (reason: string) => ended({ finished: false, cut: true, reason });
  const failed = (reason: string) => ended({ finished: false, cut: false, reason });

  try {
    for (let turn = 0; turn < MOST_TURNS; turn++) {
      // Counting is free, and says what the next call costs at most.
      const { input_tokens: size } = await client.beta.messages.countTokens({ ...base, messages });
      let room = MOST_OUTPUT;
      if (priced) {
        const rates = priceFor(model.id, size)!;
        const prompt = (Math.min(cached, size) * rates.cacheRead + Math.max(0, size - cached) * rates.cacheWrite) / 1_000_000;
        room = Math.min(room, Math.floor(((request.maxCost - spent - prompt) * 1_000_000) / rates.output));
      } else {
        if (tokens.input + size > UNPRICED.input) return cut("it reached its token limit");
        room = Math.min(room, UNPRICED.output - tokens.output);
      }
      if (room < LEAST_OUTPUT) return cut(priced ? "it reached its max-cost" : "it reached its token limit");

      const idle = new AbortController();
      let timer = setTimeout(() => idle.abort(), IDLE_MILLISECONDS);
      let message: Anthropic.Beta.BetaMessage;
      try {
        const stream = client.beta.messages.stream(
          {
            ...base,
            messages,
            max_tokens: room,
            cache_control: { type: "ephemeral" },
            ...(model.known?.effort === false ? {} : { output_config: { effort: request.effort } }),
            ...(model.known?.fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
          },
          { signal: idle.signal },
        );
        stream.on("streamEvent", () => {
          clearTimeout(timer);
          timer = setTimeout(() => idle.abort(), IDLE_MILLISECONDS);
        });
        message = await stream.finalMessage();
      } catch (error) {
        if (idle.signal.aborted) return failed("the model stopped answering");
        throw error;
      } finally {
        clearTimeout(timer);
      }

      const usage = message.usage;
      const prompted = usage.input_tokens + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
      cached = prompted;
      tokens = { input: tokens.input + prompted, output: tokens.output + usage.output_tokens };
      spent += spentOn(model.id, message) ?? 0;
      request.progress?.(priced ? spent : undefined);

      if (message.stop_reason === "refusal") return failed("the model declined to review it");
      if (message.stop_reason === "max_tokens") {
        return room < MOST_OUTPUT ? cut(priced ? "it reached its max-cost" : "it reached its token limit") : failed("the model's answer was cut off");
      }
      if (message.stop_reason !== "tool_use" && message.stop_reason !== "end_turn" && message.stop_reason !== "pause_turn") {
        return failed(`the model stopped with ${message.stop_reason}`);
      }

      messages.push({ role: "assistant", content: message.content });
      if (message.stop_reason === "pause_turn") continue;
      if (message.stop_reason === "end_turn") return ended({ finished: true });

      const results: Anthropic.Beta.BetaContentBlockParam[] = [];
      for (const block of message.content) {
        if (block.type !== "tool_use") continue;
        const result = await runTool(block.name, block.input, request.snapshot, request.scope, findings);
        results.push({ type: "tool_result", tool_use_id: block.id, content: result.text, is_error: result.error ?? false });
      }
      request.progress?.(priced ? spent : undefined);
      if (!warned && priced && spent > request.maxCost * 0.6) {
        warned = true;
        results.push({ type: "text", text: "Most of this review's budget is spent. Report what you are sure of now, then end." });
      }
      messages.push({ role: "user", content: results });
    }

    return cut("it reached its limit of steps");
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) return failed("Anthropic refused the API key");
    if (error instanceof Anthropic.APIError) return failed(`Anthropic answered ${error.status ?? "nothing"}: ${error.message.slice(0, 300)}`);
    throw error;
  }
}
