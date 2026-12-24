// The Responses API, as OpenAI and xAI speak it. Nothing is stored at the
// provider: the whole conversation is sent each time, with the reasoning as
// the encrypted items it came in.
import OpenAI from "openai";
import type { Effort, Model } from "../models.ts";
import { estimate, parsed, type Answer, type Chat, type Tool, type Turn } from "./chat.ts";

const IDLE_MILLISECONDS = 5 * 60_000;

export interface ResponsesOptions {
  apiKey: string;
  baseURL: string;
  model: Model;
  effort: Effort | undefined;
  system: string;
  prompt: string;
  tools: Tool[];
}

interface Reported {
  input_tokens?: number;
  input_tokens_details?: { cached_tokens?: number; cache_write_tokens?: number };
  output_tokens?: number;
  cost_in_usd_ticks?: number;
}

// xAI counts a call's cost in ten billionths of a dollar.
const TICKS_A_DOLLAR = 10_000_000_000;

export function responsesChat(options: ResponsesOptions): Chat {
  const client = new OpenAI({ apiKey: options.apiKey, baseURL: options.baseURL, organization: null, project: null, logLevel: "off" });
  const openai = options.model.provider === "openai";
  const input: unknown[] = [
    { role: openai ? "developer" : "system", content: options.system },
    { role: "user", content: options.prompt },
  ];
  const tools = options.tools.map((tool) => ({ type: "function" as const, ...tool, strict: false }));
  // What the last call said the conversation held, and how far that reached.
  let counted = { tokens: 0, items: 0 };

  return {
    mostOutput: 32_000,
    size: async () => counted.tokens + estimate(input.slice(counted.items)) + (counted.items ? 0 : estimate(tools)),

    async ask(maxOutput): Promise<Turn> {
      const idle = new AbortController();
      let timer = setTimeout(() => idle.abort(), IDLE_MILLISECONDS);
      const output: Record<string, any>[] = [];
      let response: Record<string, any> | undefined;
      try {
        const stream = await client.responses.create(
          {
            model: options.model.id,
            input: input as OpenAI.Responses.ResponseInput,
            tools,
            store: false,
            include: ["reasoning.encrypted_content"],
            max_output_tokens: maxOutput,
            stream: true,
            ...(options.effort ? { reasoning: { effort: options.effort } } : {}),
          },
          { signal: idle.signal },
        );
        for await (const event of stream) {
          clearTimeout(timer);
          timer = setTimeout(() => idle.abort(), IDLE_MILLISECONDS);
          // Items are kept exactly as they were sent.
          if (event.type === "response.output_item.done") output.push(event.item as unknown as Record<string, any>);
          if (event.type === "response.completed" || event.type === "response.incomplete" || event.type === "response.failed") {
            response = event.response as unknown as Record<string, any>;
          }
          if (event.type === "error") return { stop: { failed: `the provider reported: ${event.message}` }, calls: [], usage: [] };
        }
      } catch (error) {
        if (idle.signal.aborted) return { stop: { failed: "the model stopped answering" }, calls: [], usage: [] };
        throw error;
      } finally {
        clearTimeout(timer);
      }
      if (!response) return { stop: { failed: "the answer broke off" }, calls: [], usage: [] };

      const reported = (response.usage ?? {}) as Reported;
      const read = reported.input_tokens_details?.cached_tokens ?? 0;
      const written = reported.input_tokens_details?.cache_write_tokens ?? 0;
      input.push(...output);
      counted = { tokens: (reported.input_tokens ?? 0) + (reported.output_tokens ?? 0), items: input.length };

      const calls = output
        .filter((item) => item.type === "function_call")
        .map((item) => ({ id: item.call_id as string, name: item.name as string, input: parsed(item.arguments as string) }));
      const declined = output.some((item) => item.content?.some?.((part: { type: string }) => part.type === "refusal"));
      const why = response.incomplete_details?.reason as string | undefined;
      const stop: Turn["stop"] =
        declined || why === "content_filter" ? "refused"
        : why === "max_output_tokens" ? "length"
        : response.status === "failed" ? { failed: `the provider failed: ${response.error?.message ?? "no reason given"}` }
        : response.status !== "completed" ? { failed: `the model stopped with ${why ?? response.status}` }
        : calls.length ? "tools"
        : "end";

      return {
        stop,
        calls,
        usage: [
          {
            usage: {
              input_tokens: Math.max(0, (reported.input_tokens ?? 0) - read - written),
              cache_read_input_tokens: read,
              cache_creation_input_tokens: written,
              output_tokens: reported.output_tokens ?? 0,
            },
          },
        ],
        ...(reported.cost_in_usd_ticks === undefined ? {} : { cost: reported.cost_in_usd_ticks / TICKS_A_DOLLAR }),
      };
    },

    answer(answers: Answer[], note?: string) {
      for (const each of answers) input.push({ type: "function_call_output", call_id: each.call.id, output: each.text });
      if (note) input.push({ role: "user", content: note });
    },
  };
}
