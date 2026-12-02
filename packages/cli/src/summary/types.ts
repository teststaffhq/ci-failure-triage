/** Shared by the summary modules (no imports, so no cycles). */

export const PROVIDERS = ["openai-compatible", "anthropic"] as const;
export type Provider = (typeof PROVIDERS)[number];

/** Checked 2026-12-02 against Anthropic's model list: the current Opus. `--summary-model` overrides it. */
export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";
export const SUMMARY_MAX_CHARS = 4_000;
export const SUMMARY_TIMEOUT_MS = 60_000;

export interface SummaryConfig {
  provider: Provider;
  model: string;
  /** openai-compatible: required (`…/v1`); anthropic: optional (a gateway), else the SDK's own. */
  baseUrl: string | null;
  /** openai-compatible: optional (`Authorization: Bearer`); anthropic: optional, else the SDK's own lookup. */
  apiKey: string | null;
  testNames: boolean;
  dryRun: boolean;
}

export interface SummaryRequest {
  /** Where the request goes (POST). */
  url: string;
  host: string;
  /** The headers as they will be sent, the key replaced by where it comes from. */
  headers: [string, string][];
  /** The request body, exactly as sent. */
  body: string;
  system: string;
  prompt: string;
}

export type SummaryOutcome = { ok: true; text: string } | { ok: false; warning: string };

/** True for a plain-http URL whose host is not this machine: a key must not travel there unencrypted. */
export function plainHttpToRemote(url: string): boolean {
  const u = new URL(url);
  return u.protocol === "http:" && !/^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/i.test(u.hostname);
}
