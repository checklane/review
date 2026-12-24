// Who can run a review: the input that holds each one's key, the only address
// that key is ever sent to, the model used when only the key is set, and which
// of three APIs it speaks.

export type ProviderId = "anthropic" | "openai" | "google" | "xai" | "mistral" | "deepseek" | "openrouter" | "endpoint";

export type Dialect = "messages" | "responses" | "completions";

export interface Provider {
  id: ProviderId;
  name: string;
  keyInput: string;
  baseURL: string;
  // "" for your own endpoint, which has no model to guess.
  defaultModel: string;
  api: Dialect;
}

const provider = (id: ProviderId, name: string, baseURL: string, defaultModel: string, api: Dialect): Provider => ({
  id,
  name,
  keyInput: `${id}-api-key`,
  baseURL,
  defaultModel,
  api,
});

export const PROVIDERS: Record<ProviderId, Provider> = {
  anthropic: provider("anthropic", "Anthropic", "https://api.anthropic.com", "sonnet-5.6", "messages"),
  openai: provider("openai", "OpenAI", "https://api.openai.com/v1", "gpt-6.2-sol", "responses"),
  google: provider("google", "Google", "https://generativelanguage.googleapis.com/v1beta/openai", "gemini-4-hydrogen", "completions"),
  xai: provider("xai", "xAI", "https://api.x.ai/v1", "grok-4.7", "responses"),
  mistral: provider("mistral", "Mistral", "https://api.mistral.ai/v1", "mistral-large-4", "completions"),
  deepseek: provider("deepseek", "DeepSeek", "https://api.deepseek.com", "deepseek-flash", "completions"),
  openrouter: provider("openrouter", "OpenRouter", "https://openrouter.ai/api/v1", "anthropic/claude-sonnet-5.5", "completions"),
  // Its address is the `endpoint-url` input.
  endpoint: provider("endpoint", "your endpoint", "", "", "completions"),
};
