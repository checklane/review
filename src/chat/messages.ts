// Anthropic's Messages API, with its own SDK.
import Anthropic from "@anthropic-ai/sdk";
import type { Effort, Model } from "../models.ts";
import type { Answer, Chat, Tool, Turn } from "./chat.ts";

const IDLE_MILLISECONDS = 5 * 60_000;
const FALLBACK_BETA = "server-side-fallback-2026-07-01";

export interface MessagesOptions {
  apiKey: string;
  baseURL: string;
  model: Model;
  effort: Effort | undefined;
  system: string;
  prompt: string;
  tools: Tool[];
}

export function messagesChat(options: MessagesOptions): Chat {
  const client = new Anthropic({ apiKey: options.apiKey, authToken: null, baseURL: options.baseURL, logLevel: "off" });
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: options.prompt }];
  const base = {
    model: options.model.id,
    system: options.system,
    tools: options.tools.map((tool): Anthropic.Beta.BetaTool => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters as Anthropic.Beta.BetaTool["input_schema"],
      ...(tool.name === "report_finding" ? { strict: true } : {}),
    })),
  };

  return {
    mostOutput: 32_000,
    // Counting is free, and exact.
    size: async () => (await client.beta.messages.countTokens({ ...base, messages })).input_tokens,

    async ask(maxOutput): Promise<Turn> {
      const idle = new AbortController();
      let timer = setTimeout(() => idle.abort(), IDLE_MILLISECONDS);
      let message: Anthropic.Beta.BetaMessage;
      try {
        const stream = client.beta.messages.stream(
          {
            ...base,
            messages,
            max_tokens: maxOutput,
            cache_control: { type: "ephemeral" },
            ...(options.effort ? { output_config: { effort: options.effort } } : {}),
            ...(options.model.fallbacks ? { betas: [FALLBACK_BETA], fallbacks: "default" as const } : {}),
          },
          { signal: idle.signal },
        );
        stream.on("streamEvent", () => {
          clearTimeout(timer);
          timer = setTimeout(() => idle.abort(), IDLE_MILLISECONDS);
        });
        message = await stream.finalMessage();
      } catch (error) {
        if (idle.signal.aborted) return { stop: { failed: "the model stopped answering" }, calls: [], usage: [] };
        throw error;
      } finally {
        clearTimeout(timer);
      }

      // Where a fallback served, each attempt is billed by its own model.
      const attempts = (message.usage.iterations ?? []).filter((each) => each.type === "message" || each.type === "fallback_message");
      const usage = attempts.length
        ? attempts.map((each) => ({ model: (each as { model?: string }).model ?? message.model, usage: each }))
        : [{ model: message.model, usage: message.usage }];
      messages.push({ role: "assistant", content: message.content });
      const calls = message.content.flatMap((block) =>
        block.type === "tool_use" ? [{ id: block.id, name: block.name, input: block.input }] : [],
      );
      const reason = message.stop_reason;
      const stop: Turn["stop"] =
        reason === "tool_use" ? "tools"
        : reason === "end_turn" ? "end"
        : reason === "pause_turn" ? "continue"
        : reason === "max_tokens" ? "length"
        : reason === "refusal" ? "refused"
        : { failed: `the model stopped with ${reason}` };

      return { stop, calls, usage };
    },

    answer(answers: Answer[], note?: string) {
      const content: Anthropic.Beta.BetaContentBlockParam[] = answers.map((each) => ({
        type: "tool_result",
        tool_use_id: each.call.id,
        content: each.text,
        is_error: each.error,
      }));
      if (note) content.push({ type: "text", text: note });
      messages.push({ role: "user", content });
    },
  };
}
