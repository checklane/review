import { input, type Env } from "./actions.ts";
import { modelNamed, modelOf, type Effort, type Model } from "./models.ts";
import { PROVIDERS, type Provider } from "./providers.ts";

export interface Options {
  apiKey: string;
  baseURL: string;
  model: Model;
  // What to send, or nothing for a model that takes none.
  effort: Effort | undefined;
  // What `effort` was given, before knowing what the model takes.
  asked: Effort | undefined;
  paths: string[];
  ignore: string[];
  instructions: string;
  maxCost: number;
}

// Lock files and generated code, as in .checklane/review.yml.
export const DEFAULT_IGNORE = [
  "**/*.lock",
  "**/package-lock.json",
  "**/pnpm-lock.yaml",
  "**/go.sum",
  "**/generated/**",
  "**/*.generated.*",
  "**/*.min.js",
];

export class OptionsError extends Error {}

function lines(value: string): string[] {
  return value
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function patterns(env: Env, name: string): string[] {
  const values = lines(input(env, name));
  for (const value of values) {
    if (value.startsWith("[") || value.startsWith("- ")) {
      throw new OptionsError(`\`${name}\` takes one pattern per line, not a YAML list.`);
    }
    if (value.startsWith("!")) {
      throw new OptionsError(`\`${name}\` takes no \`!\`. To leave files out, use \`ignore\`.`);
    }
  }

  return values;
}

const KEY_INPUTS = Object.values(PROVIDERS).map((provider) => provider.keyInput);

export function hasKey(env: Env): boolean {
  return KEY_INPUTS.some((name) => input(env, name)) || input(env, "endpoint-url") !== "";
}

const secret = (provider: Provider) =>
  `\`${provider.keyInput}: \${{ secrets.${provider.id.toUpperCase()}_API_KEY }}\``;

function ownEndpoint(env: Env): { apiKey: string; baseURL: string; model: Model } {
  const address = input(env, "endpoint-url");
  const apiKey = input(env, "endpoint-api-key");
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    throw new OptionsError("`endpoint-url` takes your endpoint's address, as `https://llm.example.com/v1`.");
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && (local || !apiKey))) {
    throw new OptionsError("`endpoint-url` must start with https:// for a key to be sent to it.");
  }
  const model = input(env, "model");
  if (!model) throw new OptionsError("With `endpoint-url`, set `model` to the name your endpoint knows it by.");
  const others = KEY_INPUTS.filter((name) => name !== "endpoint-api-key" && input(env, name));
  if (others.length > 0) {
    throw new OptionsError(
      `\`endpoint-url\` sends the review to your endpoint, so remove ${others.map((name) => `\`${name}\``).join(", ")}.`,
    );
  }

  return { apiKey, baseURL: address.replace(/\/+$/, ""), model: modelOf("endpoint", model) };
}

function hosted(env: Env): { apiKey: string; baseURL: string; model: Model } {
  if (input(env, "endpoint-api-key")) throw new OptionsError("`endpoint-api-key` needs `endpoint-url`.");
  const keyed = Object.values(PROVIDERS).filter((provider) => provider.id !== "endpoint" && input(env, provider.keyInput));
  if (keyed.length === 0) {
    throw new OptionsError(
      `No API key. Add your provider's key as a repository secret and pass it to this step, as ${secret(PROVIDERS.anthropic)}. Also: ${KEY_INPUTS.slice(1, -1).join(", ")}, or endpoint-url.`,
    );
  }

  let written = input(env, "model");
  if (!written) {
    if (keyed.length > 1) {
      throw new OptionsError(
        `Several keys are set (${keyed.map((provider) => provider.keyInput).join(", ")}), so set \`model\` to say which one reviews.`,
      );
    }
    written = keyed[0]!.defaultModel;
  }
  const model = modelNamed(written);
  if (!model) {
    throw new OptionsError(
      `\`model\` is no model this action knows the maker of: "${written}". Write it as opus-5.5, gpt-6.2-sol, gemini-4-neon, grok-4.7, mistral-large-4, deepseek-flash, or maker/model for OpenRouter. For your own endpoint, set \`endpoint-url\`.`,
    );
  }
  const provider = PROVIDERS[model.provider];
  const apiKey = input(env, provider.keyInput);
  if (!apiKey) throw new OptionsError(`\`${written}\` is ${provider.name}'s, so it needs ${secret(provider)}.`);

  return { apiKey, baseURL: provider.baseURL, model };
}

// The `effort` to send. A model that does not take what was asked for is an
// error, not a setting quietly dropped.
export function effortFor(model: Model, asked: Effort | undefined): Effort | undefined {
  if (model.known?.noTools) throw new OptionsError(`${model.id} cannot call tools, so it cannot review. Pick another \`model\`.`);
  // An unknown model gets only what you asked for, and answers for itself.
  if (!model.known) return asked;
  const takes = model.known.efforts;
  if (asked && !takes.includes(asked)) {
    throw new OptionsError(
      takes.length ? `${model.id} takes \`effort\` ${takes.join(" or ")}, not ${asked}.` : `${model.id} takes no \`effort\`. Remove it.`,
    );
  }

  return asked ?? (takes.includes("medium") ? "medium" : undefined);
}

export function readOptions(env: Env): Options {
  const chosen = input(env, "endpoint-url") ? ownEndpoint(env) : hosted(env);

  const asked = input(env, "effort");
  if (asked !== "" && asked !== "low" && asked !== "medium" && asked !== "high") {
    throw new OptionsError(`\`effort\` takes low, medium or high. It is "${asked}".`);
  }

  // The same format as max-cost in .checklane/review.yml.
  const dollars = input(env, "max-cost") || "1.00";
  const maxCost = Number(dollars);
  if (!/^\d+(\.\d{1,2})?$/.test(dollars) || maxCost < 0.01 || maxCost > 100) {
    throw new OptionsError("`max-cost` takes dollars without the $, from 0.01 to 100, as `max-cost: 2.00`.");
  }

  return {
    ...chosen,
    effort: undefined,
    asked: asked || undefined,
    paths: patterns(env, "paths"),
    ignore: [...DEFAULT_IGNORE, ...patterns(env, "ignore")],
    instructions: input(env, "instructions"),
    maxCost,
  };
}
