import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { job, serve, type World } from "./fake.ts";
import { HOSTS } from "./providers.ts";

const patch = "@@ -1,2 +1,2 @@\n package billing\n-var floor = 1\n+var floor = 0";
const finding = { severity: "must_fix", path: "billing/charge.go", line: 2, title: "Zero is charged", body: "The floor is gone." };
const read = { name: "read_file", input: { path: "billing/charge.go" } };
const list = { name: "list_files", input: {} };
const finish = { name: "finish_review", input: {} };

async function setup(context: TestContext, inputs: Record<string, string>, over: Partial<World> = {}) {
  const world: World = {
    head: "abc1234def",
    headRepository: "o/r",
    draft: false,
    body: "",
    files: [{ filename: "billing/charge.go", status: "modified", additions: 1, deletions: 1, patch }],
    base: {},
    tree: { "billing/charge.go": { content: "package billing\nvar floor = 0\n" } },
    // Two calls at once, then one, then the end: enough to need every echo.
    turns: [{ tools: [read, list] }, { tools: [{ name: "report_finding", input: finding }] }, { tools: [finish] }],
    ...over,
  };
  const server = await serve(world);
  context.after(server.close);
  return { ...server, job: job(world, server.url, inputs) };
}

const cases = [
  { provider: "openai", host: HOSTS.openai, path: "/v1/responses", model: "gpt-6.2-sol", effort: (body: any) => body.reasoning?.effort },
  { provider: "xai", host: HOSTS.xai, path: "/v1/responses", model: "grok-4.7", effort: (body: any) => body.reasoning?.effort },
  { provider: "google", host: HOSTS.google, path: "/v1beta/openai/chat/completions", model: "gemini-4-hydrogen", effort: (body: any) => body.reasoning_effort },
  { provider: "mistral", host: HOSTS.mistral, path: "/v1/chat/completions", model: "mistral-large-4", effort: (body: any) => body.reasoning_effort },
  { provider: "deepseek", host: HOSTS.deepseek, path: "/chat/completions", model: "deepseek-flash", effort: (body: any) => body.reasoning_effort },
  { provider: "openrouter", host: HOSTS.openrouter, path: "/api/v1/chat/completions", model: "anthropic/claude-sonnet-5.5", effort: (body: any) => body.reasoning?.effort },
];

for (const each of cases) {
  test(`${each.provider}: only its key reviews, with its default model, at its own address`, async (context) => {
    const listed = [
      {
        id: "anthropic/claude-sonnet-5.5",
        supported_parameters: ["tools", "reasoning"],
        reasoning: { supported_efforts: ["low", "medium", "high"] },
        pricing: { prompt: "0.000002", completion: "0.00001" },
      },
    ];
    const { job, seen } = await setup(context, { [`${each.provider}-api-key`]: `key-${each.provider}` }, { listed });
    const run = await job.main();

    assert.equal(run.code, 0, `${run.out}\n${seen.comments[0]?.body}`);
    assert.equal(seen.model.length, 3);
    for (const call of seen.model) {
      assert.equal(call.headers.host, each.host);
      assert.equal(call.headers.path, each.path);
      assert.equal(call.headers.authorization, `Bearer key-${each.provider}`);
      assert.equal(call.body.model, each.model);
    }
    assert.equal(each.effort(seen.model[0]!.body), "medium");
    assert.match(seen.comments[0]!.body, /1 finding in 1 file\.[\s\S]*Zero is charged[\s\S]*about \$0\.0\d/);
    assert.equal(seen.reviews.length, 1);
    assert.doesNotMatch(run.out.replace(/::add-mask::.*\n/g, ""), new RegExp(`key-${each.provider}`));
  });

  test(`${each.provider}: a model that never says it is done is not a clean review`, async (context) => {
    const { job, seen } = await setup(context, { [`${each.provider}-api-key`]: "k" }, { turns: [], keepsQuiet: true });
    const run = await job.main();
    assert.equal(run.code, 1, run.out);
    assert.match(seen.comments[0]!.body, /may not support tool calling/);
    assert.doesNotMatch(seen.comments[0]!.body, /No problems found/);
  });

  test(`${each.provider}: a refused key is said without quoting it`, async (context) => {
    const { job, seen } = await setup(context, { [`${each.provider}-api-key`]: "very-secret-key" }, { turns: [{ status: 401 }] });
    const run = await job.main();
    assert.equal(run.code, 1);
    assert.match(seen.comments[0]!.body, /refused the API key/);
    assert.doesNotMatch(seen.comments[0]!.body + run.out.replace(/::add-mask::.*\n/g, "") + run.summary, /very-secret-key/);
  });
}

const own = { "endpoint-url": `https://${HOSTS.endpoint}/v1/`, "endpoint-api-key": "key-own", model: "qwen3-coder" };

test("your own endpoint: its address, its key, the model as you wrote it, no effort unless asked", async (context) => {
  const { job, seen } = await setup(context, own);
  const run = await job.main();
  assert.equal(run.code, 0, `${run.out}\n${seen.comments[0]?.body}`);
  assert.equal(seen.model[0]!.headers.host, HOSTS.endpoint);
  assert.equal(seen.model[0]!.headers.path, "/v1/chat/completions");
  assert.equal(seen.model[0]!.headers.authorization, "Bearer key-own");
  assert.equal(seen.model[0]!.body.model, "qwen3-coder");
  assert.equal(seen.model[0]!.body.reasoning_effort, undefined);
  assert.match(run.out, /::warning::No price is known for qwen3-coder, so max-cost does not apply/);
  assert.match(seen.comments[0]!.body, /cost unknown/);
});

test("an endpoint without a key is sent none", async (context) => {
  const { job, seen } = await setup(context, { "endpoint-url": `https://${HOSTS.endpoint}/v1`, model: "local" });
  await job.main();
  assert.equal(seen.model[0]!.headers.authorization, undefined);
});

test("an endpoint's error that quotes the key is scrubbed", async (context) => {
  const { job, seen } = await setup(context, own, { turns: [{ status: 400 }] });
  const run = await job.main();
  assert.match(seen.comments[0]!.body, /answered 400[\s\S]*\*\*\*[\s\S]*supports tool calling/);
  assert.doesNotMatch(seen.comments[0]!.body + run.out.replace(/::add-mask::.*\n/g, ""), /key-own/);
});

test("max-cost counts what xAI and OpenRouter say a call cost, for a model with no price", async (context) => {
  for (const [provider, model] of [["xai", "grok-4"], ["openrouter", "some/new-model"]] as const) {
    const { job, seen } = await setup(context, { [`${provider}-api-key`]: "k", model, "max-cost": "0.50" }, { cost: 0.6 });
    const run = await job.main();
    assert.equal(run.code, 0, run.out);
    assert.equal(seen.model.length, 1);
    assert.match(run.out, /it stops only after the call that passes it/);
    assert.match(seen.comments[0]!.body, /Review cut short[\s\S]*reached its max-cost[\s\S]*about \$0\.60/);
  }
});

test("OpenRouter's own list gives the price, and turns away a model without tools", async (context) => {
  const listed = [{ id: "some/chat-only", supported_parameters: ["temperature"], pricing: { prompt: "0", completion: "0" } }];
  const { job, seen } = await setup(context, { "openrouter-api-key": "k", model: "some/chat-only" }, { listed });
  const run = await job.main();
  assert.equal(run.code, 1);
  assert.match(run.out, /cannot call tools/);
  assert.deepEqual([seen.model, seen.comments], [[], []]);
});

test("mistakes with keys, models and effort say what to do", async (context) => {
  for (const [inputs, said] of [
    [{ "openai-api-key": "a", "google-api-key": "b" }, /Several keys are set \(openai-api-key, google-api-key\)/],
    [{ "openai-api-key": "a", model: "gemini-4-neon" }, /is Google's, so it needs `google-api-key: \$\{\{ secrets\.GOOGLE_API_KEY/],
    [{ "openai-api-key": "a", model: "llama-9" }, /no model this action knows/],
    [{ "endpoint-url": "https://x.example/v1" }, /set `model`/],
    [{ "endpoint-url": "http://x.example/v1", "endpoint-api-key": "k", model: "m" }, /https:\/\//],
    [{ "endpoint-url": "https://x.example/v1", "openai-api-key": "k", model: "m" }, /remove `openai-api-key`/],
    [{ "endpoint-api-key": "k" }, /needs `endpoint-url`/],
    [{ "deepseek-api-key": "k", model: "deepseek-flash", effort: "max" }, /low, medium or high/],
    [{ "xai-api-key": "k", model: "grok-4.3", effort: "high" }, /takes `effort` low or medium, not high/],
    [{ "mistral-api-key": "k", model: "mistral-5-nano", effort: "low" }, /takes no `effort`/],
    [{ "xai-api-key": "k", model: "grok-4.20-multi-agent-0309" }, /cannot call tools/],
    [{ "anthropic-api-key": "k", model: "haiku-4.5", effort: "low" }, /takes no `effort`/],
  ] as const) {
    const { job, seen } = await setup(context, inputs);
    const run = await job.main();
    assert.equal(run.code, 1, run.out);
    assert.match(run.out, said);
    assert.deepEqual([seen.model, seen.comments], [[], []]);
  }
});

test("effort is left out where the model takes none, and both keys are fine with a model", async (context) => {
  const { job, seen } = await setup(context, { "mistral-api-key": "a", "openai-api-key": "b", model: "mistral-small-2603" });
  const run = await job.main();
  assert.equal(run.code, 0, run.out);
  assert.equal(seen.model[0]!.body.reasoning_effort, undefined);
});

test("a cut-off answer and a refusal are not clean reviews", async (context) => {
  for (const [provider, stop] of [["openai", "length"], ["google", "content_filter"], ["deepseek", "insufficient_system_resource"]] as const) {
    const { job, seen } = await setup(context, { [`${provider}-api-key`]: "k" }, { turns: [{ stop }] });
    const run = await job.main();
    assert.equal(run.code, 1, run.out);
    assert.doesNotMatch(seen.comments[0]!.body, /No problems found/);
  }
});
