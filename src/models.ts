// Claude's models and what they cost, in US dollars per million tokens, read
// from https://platform.claude.com/docs/en/about-claude/pricing on PRICES_READ.

export const PRICES_READ = "2026-12-24";

export interface Price {
  input: number;
  cacheWrite: number;
  cacheRead: number;
  output: number;
}

interface Known {
  price: Price;
  // Prompts over `over` tokens cost `price`, the whole request.
  long?: { over: number; price: Price };
  effort: boolean;
  fallbacks: boolean;
}

const price = (input: number, cacheWrite: number, cacheRead: number, output: number): Price => ({
  input,
  cacheWrite,
  cacheRead,
  output,
});

const known: Record<string, Known> = {
  "claude-fable-5-2": { price: price(8, 10, 0.2, 40), effort: true, fallbacks: true },
  "claude-fable-5-1": { price: price(10, 12.5, 0.25, 50), effort: true, fallbacks: true },
  "claude-fable-5": { price: price(10, 12.5, 1, 50), effort: true, fallbacks: false },
  "claude-opus-5-6": { price: price(4, 5, 0.2, 20), effort: true, fallbacks: true },
  "claude-opus-5-5": { price: price(4, 5, 0.2, 20), effort: true, fallbacks: true },
  "claude-opus-5": { price: price(5, 6.25, 0.5, 25), effort: true, fallbacks: true },
  "claude-opus-4-8": { price: price(5, 6.25, 0.5, 25), effort: true, fallbacks: false },
  "claude-opus-4-7": { price: price(5, 6.25, 0.5, 25), effort: true, fallbacks: false },
  "claude-opus-4-6": { price: price(5, 6.25, 0.5, 25), effort: true, fallbacks: false },
  "claude-sonnet-5-6": { price: price(2, 2.5, 0.1, 10), effort: true, fallbacks: true },
  "claude-sonnet-5-5": { price: price(2, 2.5, 0.1, 10), effort: true, fallbacks: true },
  "claude-sonnet-5": { price: price(2, 2.5, 0.2, 10), effort: true, fallbacks: false },
  "claude-sonnet-4-6": { price: price(3, 3.75, 0.3, 15), effort: true, fallbacks: false },
  "claude-haiku-5-5": {
    price: price(0.1, 0.125, 0.01, 0.5),
    long: { over: 100_000, price: price(0.5, 0.625, 0.05, 2.5) },
    effort: true,
    fallbacks: false,
  },
  "claude-haiku-4-5": { price: price(1, 1.25, 0.1, 5), effort: false, fallbacks: false },
};

export interface Model {
  id: string;
  known: Known | undefined;
}

// A model by family and version (opus-5.5) or by id (claude-opus-5-5).
export function modelNamed(name: string): Model | undefined {
  const match = /^(?:claude-)?(opus|sonnet|haiku|fable)-(\d+)(?:[.-](\d+))?$/.exec(name.trim().toLowerCase());
  if (!match) return undefined;
  const [, family, major, minor] = match;
  const id = `claude-${family}-${major}${minor ? `-${minor}` : ""}`;

  return { id, known: known[id] };
}

export interface Usage {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function priceFor(model: string, promptTokens: number): Price | undefined {
  const entry = known[model];
  if (!entry) return undefined;

  return entry.long && promptTokens > entry.long.over ? entry.long.price : entry.price;
}

// What one model call cost, in dollars, or undefined for a model with no price.
export function cost(model: string, usage: Usage): number | undefined {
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
