// OpenRouter lists each model's price and what it takes, to anyone: no key is
// sent here.
import type { Effort, Known, Model, Price } from "./models.ts";
import { PROVIDERS } from "./providers.ts";

interface Listed {
  id: string;
  supported_parameters?: string[];
  reasoning?: { supported_efforts?: string[] | null } | null;
  pricing?: Rates & { overrides?: (Rates & { min_prompt_tokens?: number })[] };
}

// US dollars per token, as strings.
interface Rates {
  prompt?: string;
  completion?: string;
  input_cache_read?: string;
  input_cache_write?: string;
}

function rates(given: Rates, base?: Price): Price | undefined {
  const perMillion = (value: string | undefined, or: number | undefined) => {
    const number = value === undefined ? NaN : Number(value) * 1_000_000;
    return Number.isFinite(number) && number >= 0 ? number : or;
  };
  const input = perMillion(given.prompt, base?.input);
  const output = perMillion(given.completion, base?.output);
  if (input === undefined || output === undefined) return undefined;

  return {
    input,
    output,
    cacheRead: perMillion(given.input_cache_read, base?.cacheRead) ?? input,
    cacheWrite: perMillion(given.input_cache_write, base?.cacheWrite) ?? input,
  };
}

export class NotSupported extends Error {}

// The model with what OpenRouter says of it; as it was when the list cannot be
// read or lacks it.
export async function describe(model: Model): Promise<Model> {
  let listed: Listed | undefined;
  try {
    const response = await fetch(`${PROVIDERS.openrouter.baseURL}/models`, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) return model;
    listed = ((await response.json()) as { data: Listed[] }).data.find((each) => each.id === model.id);
  } catch {
    return model;
  }
  if (!listed) return model;

  if (listed.supported_parameters && !listed.supported_parameters.includes("tools")) {
    throw new NotSupported(`${model.id} cannot call tools on OpenRouter, so it cannot review. Pick another \`model\`.`);
  }
  const price = listed.pricing && rates(listed.pricing);
  if (!price) return model;
  const override = listed.pricing?.overrides?.find((each) => each.min_prompt_tokens);
  const long = override && rates(override, price);
  const efforts = (["low", "medium", "high"] as Effort[]).filter((each) => listed.reasoning?.supported_efforts?.includes(each));
  const known: Known = {
    price,
    efforts,
    ...(override && long ? { long: { over: override.min_prompt_tokens!, price: long } } : {}),
  };

  return { ...model, known };
}
