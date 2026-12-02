import { plainHttpToRemote, SUMMARY_TIMEOUT_MS, type SummaryConfig, type SummaryOutcome, type SummaryRequest } from "./types";

/**
 * The openai-compatible provider: `POST <base>/chat/completions` with `fetch`. It covers OpenAI's API and the model
 * servers that speak its format (a server inside the user's network needs no key). One try, 60 s.
 */

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

/** The answer is read up to this size; a chat completion of a short summary is a few kilobytes. */
const MAX_RESPONSE_CHARS = 1_000_000;

export function openAiBody(model: string, system: string, prompt: string) {
  return {
    model,
    messages: [
      { role: "system", content: system },
      { role: "user", content: prompt },
    ],
  };
}

/** The body as text, or null past `max` characters (read in chunks, so a huge answer is never held whole). */
async function readLimited(res: Response, max: number): Promise<string | null> {
  if (!res.body) return res.text();
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let out = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out += decoder.decode(value, { stream: true });
    if (out.length > max) {
      await reader.cancel().catch(() => undefined);
      return null;
    }
  }
  return out + decoder.decode();
}

/** Text of `choices[0].message.content`: a string, or a list of text parts. */
function contentText(json: unknown): { text: string | null; filtered: boolean } {
  const choice = (json as { choices?: { message?: { content?: unknown; refusal?: unknown }; finish_reason?: unknown }[] } | null)?.choices?.[0];
  const filtered = choice?.finish_reason === "content_filter" || (typeof choice?.message?.refusal === "string" && choice.message.refusal !== "");
  const c = choice?.message?.content;
  if (typeof c === "string") return { text: c, filtered };
  if (Array.isArray(c)) {
    const parts = c.map((p) => (p && typeof p === "object" && (p as { type?: unknown }).type === "text" && typeof (p as { text?: unknown }).text === "string" ? (p as { text: string }).text : "")).filter(Boolean);
    return { text: parts.length ? parts.join("\n") : null, filtered };
  }
  return { text: null, filtered };
}

export async function callOpenAiCompatible(req: SummaryRequest, config: SummaryConfig, f: Fetch = (input, init) => globalThis.fetch(input, init)): Promise<SummaryOutcome> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (config.apiKey) headers["authorization"] = `Bearer ${config.apiKey}`;
  if (config.apiKey && plainHttpToRemote(req.url)) {
    return { ok: false, warning: `The key would travel unencrypted to ${req.host} (http): use an https base URL. Nothing was sent.` };
  }
  let res: Response;
  try {
    // A redirect is refused: the key must not follow it to another host.
    res = await f(req.url, { method: "POST", headers, body: req.body, redirect: "error", signal: AbortSignal.timeout(SUMMARY_TIMEOUT_MS) });
  } catch (e) {
    const timeout = e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError");
    return { ok: false, warning: timeout ? `${req.host} did not answer within ${SUMMARY_TIMEOUT_MS / 1000} s.` : `${req.host} could not be reached.` };
  }
  if (res.status === 401 || res.status === 403) return { ok: false, warning: `${req.host} refused the key (HTTP ${res.status}): check the key setting.` };
  if (res.status === 429) return { ok: false, warning: `${req.host} is rate limiting requests (HTTP 429); no summary this time.` };
  if (!res.ok) return { ok: false, warning: `${req.host} answered HTTP ${res.status}; no summary.` };
  let json: unknown;
  try {
    const text = await readLimited(res, MAX_RESPONSE_CHARS);
    if (text === null) return { ok: false, warning: `${req.host}'s answer was too large to be a summary.` };
    json = JSON.parse(text);
  } catch {
    return { ok: false, warning: `${req.host}'s answer was not a chat completion.` };
  }
  const { text, filtered } = contentText(json);
  if (filtered && !text) return { ok: false, warning: "Your model declined to summarize." };
  if (text === null) return { ok: false, warning: `${req.host}'s answer was not a chat completion.` };
  return { ok: true, text };
}
