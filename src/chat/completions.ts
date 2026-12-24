// Chat completions, as Google, Mistral, DeepSeek, OpenRouter and most other
// endpoints speak it. Not streamed, so each answer comes whole: what has to be
// sent back (thought signatures, reasoning) cannot get lost in the joining.
import OpenAI from "openai";
import type { Effort, Model } from "../models.ts";
import { estimate, parsed, type Answer, type Chat, type Tool, type Turn } from "./chat.ts";

// Node gives an answer five minutes to start, so no call may ask for more than
// can be written in that.
const MOST_OUTPUT = 16_000;

export interface CompletionsOptions {
  // "" for an endpoint that takes none.
  apiKey: string;
  baseURL: string;
  model: Model;
  effort: Effort | undefined;
  system: string;
  prompt: string;
  tools: Tool[];
}

interface Reported {
  prompt_tokens?: number;
  completion_tokens?: number;
  total_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number } | null;
  // DeepSeek's.
  prompt_cache_hit_tokens?: number;
  // OpenRouter's, in dollars.
  cost?: number;
  is_byok?: boolean;
  cost_details?: { upstream_inference_cost?: number | null } | null;
}

// Gemini takes a subset of JSON Schema.
function withoutExtras(schema: Record<string, unknown>): Record<string, unknown> {
  const { additionalProperties: _, ...rest } = schema;
  return rest;
}

export function completionsChat(options: CompletionsOptions): Chat {
  const provider = options.model.provider;
  const client = new OpenAI({
    apiKey: options.apiKey || "none",
    baseURL: options.baseURL,
    organization: null,
    project: null,
    logLevel: "off",
    // An endpoint without a key gets no Authorization header at all.
    ...(options.apiKey ? {} : { defaultHeaders: { Authorization: null } }),
  });
  const messages: Record<string, unknown>[] = [
    { role: "system", content: options.system },
    { role: "user", content: options.prompt },
  ];
  const tools = options.tools.map((tool) => ({
    type: "function" as const,
    function: { ...tool, parameters: provider === "google" ? withoutExtras(tool.parameters) : tool.parameters },
  }));
  let counted = { tokens: 0, items: 0 };
  let turns = 0;

  return {
    mostOutput: MOST_OUTPUT,
    size: async () => counted.tokens + estimate(messages.slice(counted.items)) + (counted.items ? 0 : estimate(tools)),

    async ask(maxOutput): Promise<Turn> {
      const completion = (await client.chat.completions.create({
        model: options.model.id,
        messages,
        tools,
        max_tokens: maxOutput,
        ...(!options.effort ? {}
        : provider === "openrouter"
          ? // Without this, a route that lacks effort drops it silently.
            { reasoning: { effort: options.effort }, provider: { require_parameters: true } }
          : { reasoning_effort: options.effort }),
      } as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming)) as unknown as Record<string, any>;

      const choice = completion.choices?.[0];
      const reported = (completion.usage ?? {}) as Reported;
      const prompted = reported.prompt_tokens ?? (await this.size());
      // Some leave reasoning out of completion_tokens but not out of the total.
      const written = reported.completion_tokens ?? estimate(choice?.message ?? "");
      const output = Math.max(written, (reported.total_tokens ?? 0) - prompted);
      const read = reported.prompt_tokens_details?.cached_tokens ?? reported.prompt_cache_hit_tokens ?? 0;
      const stored = reported.prompt_tokens_details?.cache_write_tokens ?? 0;
      const usage = [
        {
          usage: {
            input_tokens: Math.max(0, prompted - read - stored),
            cache_read_input_tokens: read,
            cache_creation_input_tokens: stored,
            output_tokens: output,
          },
        },
      ];
      const cost =
        provider === "openrouter" && reported.cost !== undefined
          ? // With a provider's own key at OpenRouter, `cost` is only its fee.
            reported.cost + (reported.is_byok ? (reported.cost_details?.upstream_inference_cost ?? 0) : 0)
          : undefined;
      const spent = cost === undefined ? {} : { cost };

      if (!choice?.message) {
        return { stop: { failed: `the provider sent no answer${completion.error?.message ? `: ${completion.error.message}` : ""}` }, calls: [], usage, ...spent };
      }

      turns++;
      const calls = ((choice.message.tool_calls ?? []) as Record<string, any>[]).map((call, index) => {
        // A few endpoints give a call no id, and its answer must name one.
        call.id ||= `call_${turns}_${index}`;
        return { id: call.id as string, name: call.function?.name as string, input: parsed(call.function?.arguments) };
      });
      // As it came, less the empty fields. Mistral refuses any it does not list.
      const echo = Object.fromEntries(
        Object.entries(choice.message as Record<string, unknown>).filter(
          ([key, value]) => value !== null && (provider !== "mistral" || ["role", "content", "tool_calls", "prefix"].includes(key)),
        ),
      );
      messages.push(echo);
      counted = { tokens: prompted + output, items: messages.length };

      const reason = choice.finish_reason as string | undefined;
      const stop: Turn["stop"] =
        choice.message.refusal || reason === "content_filter" ? "refused"
        : reason === "length" || reason === "model_length" ? "length"
        : reason === "error" || reason === "insufficient_system_resource" || reason === "aborted"
          ? { failed: `the model stopped with ${reason}` }
        : calls.length ? "tools"
        : "end";

      return { stop, calls, usage, ...spent };
    },

    answer(answers: Answer[], note?: string) {
      for (const each of answers) {
        messages.push({
          role: "tool",
          tool_call_id: each.call.id,
          content: each.text,
          ...(provider === "google" || provider === "mistral" ? { name: each.call.name } : {}),
        });
      }
      if (note) messages.push({ role: "user", content: note });
    },
  };
}
