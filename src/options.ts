import { input, type Env } from "./actions.ts";
import { modelNamed, type Model } from "./models.ts";

export type Effort = "low" | "medium" | "high";

export interface Options {
  apiKey: string;
  model: Model;
  effort: Effort;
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

export function readOptions(env: Env): Options {
  const apiKey = input(env, "anthropic-api-key");
  if (!apiKey) {
    throw new OptionsError(
      "No API key. Add your Anthropic key as a repository secret named ANTHROPIC_API_KEY, and pass it to this step: `anthropic-api-key: ${{ secrets.ANTHROPIC_API_KEY }}`.",
    );
  }

  const written = input(env, "model") || "sonnet-5.6";
  const model = modelNamed(written);
  if (!model) {
    throw new OptionsError(`\`model\` takes a Claude model, as \`opus-5.5\` or \`claude-opus-5-5\`. It is "${written}".`);
  }

  const effort = input(env, "effort") || "medium";
  if (effort !== "low" && effort !== "medium" && effort !== "high") {
    throw new OptionsError(`\`effort\` takes low, medium or high. It is "${effort}".`);
  }

  // The same format as max-cost in .checklane/review.yml.
  const dollars = input(env, "max-cost") || "1.00";
  const maxCost = Number(dollars);
  if (!/^\d+(\.\d{1,2})?$/.test(dollars) || maxCost < 0.01 || maxCost > 100) {
    throw new OptionsError("`max-cost` takes dollars without the $, from 0.01 to 100, as `max-cost: 2.00`.");
  }

  return {
    apiKey,
    model,
    effort,
    paths: patterns(env, "paths"),
    ignore: [...DEFAULT_IGNORE, ...patterns(env, "ignore")],
    instructions: input(env, "instructions"),
    maxCost,
  };
}
