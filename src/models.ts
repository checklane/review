// Which provider a model's name belongs to, what models cost in US dollars per
// million tokens, and which values of `effort` they take. Read from each
// provider's pricing and model pages on PRICES_READ.
import type { ProviderId } from "./providers.ts";

export const PRICES_READ = "2026-12-24";

export type Effort = "low" | "medium" | "high";

export interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

export interface Known {
  price: Price;
  // Prompts over `over` tokens cost `price`, the whole request.
  long?: { over: number; price: Price };
  // The values of `effort` it takes; none for a model without it.
  efforts: Effort[];
  // It has no client tools, so it cannot review.
  noTools?: boolean;
}

export interface Model {
  provider: ProviderId;
  id: string;
  known: Known | undefined;
  // Claude models that can hand a refused request to another model.
  fallbacks?: boolean;
}

const price = (input: number, cacheWrite: number, cacheRead: number, output: number): Price => ({
  input,
  cacheWrite,
  cacheRead,
  output,
});

const ALL: Effort[] = ["low", "medium", "high"];

function known(rates: Price, over?: number, long?: Price, efforts: Effort[] = ALL): Known {
  return { price: rates, efforts, ...(over && long ? { long: { over, price: long } } : {}) };
}

const claude: Record<string, Known> = {
  "claude-fable-5-2": known(price(8, 10, 0.2, 40)),
  "claude-fable-5-1": known(price(10, 12.5, 0.25, 50)),
  "claude-fable-5": known(price(10, 12.5, 1, 50)),
  "claude-opus-5-6": known(price(4, 5, 0.2, 20)),
  "claude-opus-5-5": known(price(4, 5, 0.2, 20)),
  "claude-opus-5": known(price(5, 6.25, 0.5, 25)),
  "claude-opus-4-8": known(price(5, 6.25, 0.5, 25)),
  "claude-opus-4-7": known(price(5, 6.25, 0.5, 25)),
  "claude-opus-4-6": known(price(5, 6.25, 0.5, 25)),
  "claude-sonnet-5-6": known(price(2, 2.5, 0.1, 10)),
  "claude-sonnet-5-5": known(price(2, 2.5, 0.1, 10)),
  "claude-sonnet-5": known(price(2, 2.5, 0.2, 10)),
  "claude-sonnet-4-6": known(price(3, 3.75, 0.3, 15)),
  "claude-haiku-5-5": known(price(0.1, 0.125, 0.01, 0.5), 100_000, price(0.5, 0.625, 0.05, 2.5)),
  "claude-haiku-4-5": known(price(1, 1.25, 0.1, 5), undefined, undefined, []),
};

const FALLBACKS = new Set([
  "claude-fable-5-2",
  "claude-fable-5-1",
  "claude-opus-5-6",
  "claude-opus-5-5",
  "claude-opus-5",
  "claude-sonnet-5-6",
  "claude-sonnet-5-5",
]);

const astra = known(price(8, 10, 0.4, 40), 272_000, price(16, 20, 0.8, 60));
const sol = known(price(2, 2.5, 0.1, 10), 272_000, price(4, 5, 0.2, 15));

// Google, Mistral, DeepSeek and xAI bill no extra to write their cache.
const flat = (input: number, cacheRead: number, output: number) => price(input, input, cacheRead, output);

// Gemini's Flash doubles on 2027-01-01: the higher price, so a cap is never short.
const geminiFlash = known(flat(1.5, 0.15, 7.5));
const gemini31Pro = known(flat(2, 0.2, 12), 200_000, flat(4, 0.4, 18));
const grok = known(flat(2, 0.5, 6), 200_000, flat(4, 1, 12));
const grok420 = known(flat(1.25, 0.2, 2.5), 200_000, flat(2.5, 0.4, 5), []);
const mistralLarge = known(flat(0.7, 0.07, 2.1));
// DeepSeek halves its price outside its peak hours: the peak price, to be safe.
const deepseekFlash = known(flat(0.3, 0.006, 1.2));

const tables: Record<ProviderId, Record<string, Known>> = {
  anthropic: claude,
  openai: {
    "gpt-6.3-astra": astra,
    "gpt-6.2-astra": astra,
    "gpt-6-astra": known(price(10, 12.5, 1, 50), 272_000, price(20, 25, 2, 75)),
    "gpt-6.2-sol": sol,
    "gpt-6.1-sol": sol,
    "gpt-6-sol": known(price(2, 2.5, 0.2, 10), 272_000, price(4, 5, 0.4, 15)),
    "gpt-6.1-terra": known(price(1, 1.25, 0.05, 5), 272_000, price(2, 2.5, 0.1, 7.5)),
    "gpt-6-luna": known(price(0.1, 0.125, 0.01, 0.5), 272_000, price(0.2, 0.25, 0.02, 0.75)),
  },
  google: {
    "gemini-4-carbon": known(flat(4, 0.2, 20)),
    "gemini-4-neon": known(flat(3, 0.15, 15)),
    "gemini-4-hydrogen": known(flat(1.5, 0.075, 7.5)),
    "gemini-helium": known(flat(1.5, 0.075, 7.5)),
    "gemini-3.8-flash": geminiFlash,
    "gemini-3.6-flash": geminiFlash,
    "gemini-3.5-flash-lite": known(flat(0.3, 0.03, 2.5)),
    "gemini-3.1-flash-lite": known(flat(0.25, 0.025, 1.5)),
    "gemini-3.1-pro-preview": gemini31Pro,
  },
  xai: {
    "grok-4.7": grok,
    "grok-4.6": grok,
    "grok-4.5": known(flat(2, 0.3, 6), 200_000, flat(4, 0.6, 12)),
    "grok-4.3": known(flat(1.25, 0.2, 2.5), 200_000, flat(2.5, 0.4, 5), ["low", "medium"]),
    "grok-4.20-0309-reasoning": grok420,
    "grok-4.20-0309-non-reasoning": grok420,
    "grok-4.20-multi-agent-0309": { ...grok420, noTools: true },
  },
  mistral: {
    "mistral-large-4": mistralLarge,
    "mistral-large-4-0": mistralLarge,
    "mistral-large-latest": mistralLarge,
    "mistral-5-flash": known(flat(0.21, 0.025, 0.6), undefined, undefined, []),
    "mistral-5-nano": known(flat(0.105, 0.0125, 0.3), undefined, undefined, []),
    "mistral-small-2603": known(flat(0.15, 0.15, 0.6), undefined, undefined, ["high"]),
  },
  deepseek: {
    "deepseek-flash": deepseekFlash,
    "deepseek-v4-flash": deepseekFlash,
    "deepseek-v4-pro": known(flat(1.32, 0.044, 3.96)),
  },
  // OpenRouter's prices are read from its own list as the review starts.
  openrouter: {},
  // Nobody knows what your own endpoint costs.
  endpoint: {},
};

export function modelOf(provider: ProviderId, id: string): Model {
  return {
    provider,
    id,
    known: tables[provider][id],
    ...(provider === "anthropic" && FALLBACKS.has(id) ? { fallbacks: true } : {}),
  };
}

// The names of .checklane/review.yml: the name says whose model it is.
export function modelNamed(name: string): Model | undefined {
  const written = name.trim().toLowerCase();
  const match = /^(?:claude-)?(opus|sonnet|haiku|fable)-(\d+)(?:[.-](\d+))?$/.exec(written);
  if (match) {
    const [, family, major, minor] = match;
    return modelOf("anthropic", `claude-${family}-${major}${minor ? `-${minor}` : ""}`);
  }
  if (/^(gpt-[a-z0-9.-]+|o\d[a-z0-9-]*)$/.test(written)) return modelOf("openai", written);
  if (/^gemini-[a-z0-9.-]+$/.test(written)) return modelOf("google", written);
  if (/^grok-[a-z0-9.-]+$/.test(written)) return modelOf("xai", written);
  if (/^(devstral|mistral|codestral|magistral)[a-z0-9.-]*$/.test(written)) return modelOf("mistral", written);
  if (/^deepseek-[a-z0-9.-]+$/.test(written)) return modelOf("deepseek", written);
  if (/^[a-z0-9-]+\/[a-z0-9._:-]+$/.test(written)) return modelOf("openrouter", written);

  return undefined;
}

// What a call used, however its provider counts it: `input_tokens` is what was
// neither read from nor written to the cache.
export interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function priceFor(model: Model, promptTokens: number): Price | undefined {
  const entry = model.known;
  if (!entry) return undefined;

  return entry.long && promptTokens > entry.long.over ? entry.long.price : entry.price;
}

// What one model call cost, in dollars, or undefined for a model with no price.
export function cost(model: Model, usage: Usage): number | undefined {
  const input = usage.input_tokens ?? 0;
  const write = usage.cache_creation_input_tokens ?? 0;
  const read = usage.cache_read_input_tokens ?? 0;
  const rates = priceFor(model, input + write + read);
  if (!rates) return undefined;

  return (
    (input * rates.input + write * rates.cacheWrite + read * rates.cacheRead + (usage.output_tokens ?? 0) * rates.output) /
    1_000_000
  );
}
