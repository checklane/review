// The other providers, each answering in the shape its documentation gives and
// refusing what the real one is documented to refuse.
import type { IncomingHttpHeaders, ServerResponse } from "node:http";
import type { Seen, Turn, World } from "./fake.ts";

export const HOSTS = {
  openai: "api.openai.com",
  xai: "api.x.ai",
  google: "generativelanguage.googleapis.com",
  mistral: "api.mistral.ai",
  deepseek: "api.deepseek.com",
  openrouter: "openrouter.ai",
  endpoint: "llm.example.com",
};

type Body = Record<string, any>;

export function providers(world: World, seen: Seen) {
  let turns = 0;

  return (host: string, path: string, headers: IncomingHttpHeaders, body: Body, response: ServerResponse) => {
    const json = (value: unknown, status = 200) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify(value));
    };
    const refuse = (message: string, status = 400) => json({ error: { message, type: "invalid_request_error" } }, status);

    if (host === HOSTS.openrouter && path === "/api/v1/models") return json({ data: world.listed ?? [] });
    seen.model.push({ headers: { ...headers, path, host }, body });
    const turn: Turn = world.turns.shift() ?? (world.keepsQuiet ? { end: true } : { tools: [{ name: "finish_review", input: {} }] });
    if ("status" in turn) return refuse(`Incorrect API key provided: ${String(headers.authorization).slice(7)}`, turn.status);
    const calls = "tools" in turn ? turn.tools : [];
    turns++;

    if (path.endsWith("/responses")) {
      // Every earlier reasoning item must come back with its encrypted content.
      const earlier = body.input.filter((item: Body) => item.type === "function_call").length;
      const reasoned = body.input.filter((item: Body) => item.type === "reasoning" && item.encrypted_content).length;
      if (body.store !== false) return refuse("store must be false here");
      if (earlier > 0 && reasoned === 0) return refuse("reasoning item missing");
      const output = [
        { type: "reasoning", id: `rs_${turns}`, summary: [], encrypted_content: `secret-${turns}` },
        ...calls.map((call, index) => ({
          type: "function_call",
          id: `fc_${turns}_${index}`,
          call_id: `call_${turns}_${index}`,
          name: call.name,
          arguments: JSON.stringify(call.input),
          status: "completed",
        })),
        ...(calls.length ? [] : [{ type: "message", role: "assistant", content: [{ type: "output_text", text: "Done.", annotations: [] }] }]),
      ];
      response.writeHead(200, { "content-type": "text/event-stream" });
      const send = (event: Body) => response.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      send({ type: "response.created", response: { status: "in_progress" } });
      output.forEach((item, output_index) => send({ type: "response.output_item.done", output_index, item }));
      const cut = "stop" in turn && turn.stop === "length";
      send({
        type: cut ? "response.incomplete" : "response.completed",
        response: {
          status: cut ? "incomplete" : "completed",
          incomplete_details: cut ? { reason: "max_output_tokens" } : null,
          output,
          usage: {
            input_tokens: 2000,
            input_tokens_details: { cached_tokens: 1000, cache_write_tokens: 0 },
            output_tokens: 100,
            output_tokens_details: { reasoning_tokens: 40 },
            total_tokens: 2100,
            ...(host === HOSTS.xai ? { cost_in_usd_ticks: (world.cost ?? 0.002) * 1e10 } : {}),
          },
        },
      });
      return response.end();
    }

    const messages: Body[] = body.messages;
    const assistants = messages.filter((message) => message.role === "assistant");
    if (host === HOSTS.google && assistants.some((message) => message.tool_calls && !message.tool_calls[0].extra_content?.google?.thought_signature)) {
      return refuse("Function call is missing a thought_signature");
    }
    if (host === HOSTS.google && body.tools.some((tool: Body) => "additionalProperties" in tool.function.parameters)) {
      return refuse("Unknown name additionalProperties");
    }
    if (host === HOSTS.deepseek && assistants.some((message) => message.reasoning_content === undefined)) {
      return refuse("The reasoning_content in the thinking mode must be passed back to the API.");
    }
    if (host === HOSTS.mistral) {
      const allowed = ["model", "messages", "tools", "max_tokens", "reasoning_effort"];
      const extra = Object.keys(body).filter((key) => !allowed.includes(key));
      const echoed = assistants.flatMap((message) => Object.keys(message).filter((key) => !["role", "content", "tool_calls", "prefix"].includes(key)));
      if (extra.length || echoed.length) return refuse(`Extra inputs are not permitted: ${[...extra, ...echoed]}`, 422);
    }
    if (host === HOSTS.openrouter && assistants.some((message) => !message.reasoning_details)) {
      return refuse("reasoning_details must be preserved");
    }
    // Each call must have been answered.
    const asked = assistants.flatMap((message) => (message.tool_calls ?? []).map((call: Body) => call.id));
    const answered = messages.filter((message) => message.role === "tool").map((message) => message.tool_call_id);
    if (asked.some((id: string) => !answered.includes(id))) return refuse("tool_call_id without a response");

    const message: Body = {
      role: "assistant",
      content:
        host === HOSTS.mistral
          ? [{ type: "thinking", thinking: [{ type: "text", text: "hm" }] }, { type: "text", text: "Looking." }]
          : calls.length ? null : "Done.",
      refusal: null,
    };
    if (calls.length) {
      message.tool_calls = calls.map((call, index) => ({
        id: host === HOSTS.endpoint ? "" : `call_${turns}_${index}`,
        type: "function",
        function: { name: call.name, arguments: JSON.stringify(call.input) },
        // Only the first of several calls has one.
        ...(host === HOSTS.google && index === 0 ? { extra_content: { google: { thought_signature: `sig-${turns}` } } } : {}),
      }));
    }
    if (host === HOSTS.deepseek) message.reasoning_content = "hm";
    if (host === HOSTS.openrouter) message.reasoning_details = [{ type: "reasoning.encrypted", data: "x" }];
    const finish = "stop" in turn ? turn.stop : calls.length ? "tool_calls" : "stop";
    json({
      id: "c",
      object: "chat.completion",
      model: body.model,
      choices: [{ index: 0, finish_reason: finish, message }],
      usage: {
        prompt_tokens: 2000,
        completion_tokens: 100,
        total_tokens: 2100,
        prompt_tokens_details: { cached_tokens: 1000 },
        ...(host === HOSTS.openrouter ? { cost: world.cost ?? 0.003 } : {}),
      },
    });
  };
}
