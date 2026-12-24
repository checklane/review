// One conversation with a model, whatever API it speaks. The history only ever
// grows, and what a provider sent is sent back as it came: several refuse a
// conversation with their reasoning fields left out.
import type { Usage } from "../models.ts";

export interface Call {
  id: string;
  name: string;
  input: unknown;
}

export interface Answer {
  call: Call;
  text: string;
  error: boolean;
}

export interface Turn {
  // tools: run the calls. end: the model is done talking. continue: ask again.
  // length: cut off at the output cap. refused: it declined.
  stop: "tools" | "end" | "continue" | "length" | "refused" | { failed: string };
  calls: Call[];
  // One per model that did work for this answer.
  usage: { model?: string; usage: Usage }[];
  // Dollars, where the provider says what the call cost.
  cost?: number;
}

export interface Chat {
  // How many tokens the next request reads, or close above it.
  size(): Promise<number>;
  ask(maxOutput: number): Promise<Turn>;
  // Adds the tools' answers, and a note from the action if it has one.
  answer(answers: Answer[], note?: string): void;
  // The most output one call may ask for.
  mostOutput: number;
}

export interface Tool {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

// About three characters a token, which counts code high rather than low.
export function estimate(value: unknown): number {
  return Math.ceil((typeof value === "string" ? value : JSON.stringify(value)).length / 3);
}

export function parsed(json: string | undefined): unknown {
  try {
    return JSON.parse(json || "{}");
  } catch {
    return undefined;
  }
}
