import type Anthropic from "@anthropic-ai/sdk";
import type * as AnthropicModule from "@anthropic-ai/sdk";

import { plainHttpToRemote, SUMMARY_TIMEOUT_MS, type SummaryConfig, type SummaryOutcome, type SummaryRequest } from "./types";

/**
 * The anthropic provider, through the official TypeScript SDK `@anthropic-ai/sdk`: an optional peer dependency of the
 * CLI, loaded only when this provider is chosen (everyone else installs nothing more), and bundled into the Action.
 * One try, 60 s. Checked 2026-12-02 (SDK 1.16.0): effort is `output_config.effort`; the refusal fallback is the beta
 * `server-side-fallback-2026-07-01` with `fallbacks: "default"` (the SDK's own documentation of that value: on a model
 * that doesn't support fallbacks, the request runs on the requested model alone); a refusal is
 * `stop_reason: "refusal"`.
 */

export type AnthropicSdk = typeof AnthropicModule;
export type AnthropicLoader = () => Promise<AnthropicSdk>;

export const FALLBACK_BETA = "server-side-fallback-2026-07-01";

/** Models that take `output_config.effort` (Claude Opus 4.5 and the 4.6 family on): older ones answer 400 to it. */
const EFFORT_MODELS = /^claude-(?:(?:fable|mythos|opus|sonnet|haiku)-(?:[5-9]|4-[6-9])|opus-4-5)(?:\b|-)/;

/** The request body (the SDK sends `betas` as a header and the rest as JSON, as the dry run prints it). */
export function anthropicParams(model: string, system: string, prompt: string) {
  return {
    model,
    max_tokens: 16_000,
    system,
    messages: [{ role: "user" as const, content: prompt }],
    // A short summary of a few patterns: low effort. Thinking stays at the model's default.
    ...(EFFORT_MODELS.test(model) ? { output_config: { effort: "low" as const } } : {}),
    fallbacks: "default" as const,
  };
}

const loadSdk: AnthropicLoader = () => import("@anthropic-ai/sdk");

export async function callAnthropic(req: SummaryRequest, config: SummaryConfig, load: AnthropicLoader = loadSdk): Promise<SummaryOutcome> {
  if (plainHttpToRemote(req.url)) return { ok: false, warning: `The key would travel unencrypted to ${req.host} (http): use an https base URL. Nothing was sent.` };
  let sdk: AnthropicSdk;
  try {
    sdk = await load();
  } catch {
    return { ok: false, warning: "The anthropic provider needs Anthropic's SDK: install it next to this tool (npm install @anthropic-ai/sdk)." };
  }
  const Client = sdk.default;
  let message: Anthropic.Beta.BetaMessage;
  try {
    const client = new Client({
      ...(config.apiKey ? { apiKey: config.apiKey } : {}),
      // The base the request was built for (the setting, else ANTHROPIC_BASE_URL, else Anthropic's API), so the
      // request goes where the dry run says.
      baseURL: req.url.slice(0, -"/v1/messages".length),
      timeout: SUMMARY_TIMEOUT_MS,
      maxRetries: 0,
      // As the openai-compatible provider: a redirect could send the prompt to another host.
      fetchOptions: { redirect: "error" },
    });
    message = await client.beta.messages.create({ ...anthropicParams(config.model, req.system, req.prompt), betas: [FALLBACK_BETA] });
  } catch (e) {
    // Most specific first. The SDK's messages are not quoted: the tool says what happened in its own words.
    if (e instanceof Client.AuthenticationError || e instanceof Client.PermissionDeniedError) return { ok: false, warning: `${req.host} refused the key (HTTP ${e.status}): check ANTHROPIC_API_KEY or the key setting.` };
    if (e instanceof Client.RateLimitError) return { ok: false, warning: `${req.host} is rate limiting requests (HTTP 429); no summary this time.` };
    if (e instanceof Client.APIConnectionTimeoutError) return { ok: false, warning: `${req.host} did not answer within ${SUMMARY_TIMEOUT_MS / 1000} s.` };
    if (e instanceof Client.APIConnectionError) return { ok: false, warning: `${req.host} could not be reached.` };
    if (e instanceof Client.APIError) return { ok: false, warning: `${req.host} answered HTTP ${e.status ?? "error"}; no summary.` };
    return { ok: false, warning: "The Anthropic SDK could not send the request (is ANTHROPIC_API_KEY set?)." };
  }
  if (message.stop_reason === "refusal") return { ok: false, warning: "Your model declined to summarize." };
  const text = message.content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")
    .map((b) => b.text)
    .join("\n");
  return { ok: true, text };
}
