import { describe, expect, it } from "vitest";

import type { AnthropicSdk } from "../../packages/cli/src/summary/anthropic";
import { cleanAnswer, readSummaryConfig, summaryMarkdown } from "../../packages/cli/src/summary/index";
import { commentBody } from "../src/main";
import { ctrf, job, Repo, type T } from "./helpers";

/**
 * The summary in the Action: off unless `summary-provider` is set; the request goes from the runner to the provider
 * the user named (never with the GitHub token); the answer is added, fenced, at the end of the comment and of the job
 * summary; the comment stays under GitHub's 65,536 characters; a failure is one warning and the job carries on.
 */

const MARKER = "<!-- ci-failure-triage:e2e -->";
const failing: T[] = [
  { name: "cart › shows the total", status: "failed", message: "TypeError: Cannot read properties of undefined (reading 'total')", file: "tests/cart.spec.ts" },
  { name: "checkout › pays", status: "passed", flaky: true, message: "Error: locator.click: Timeout 5000ms exceeded", file: "tests/checkout.spec.ts" },
];
const clean: T[] = [{ name: "cart › shows the total", status: "passed", file: "tests/cart.spec.ts" }];
const base = { reports: "reports/*.json", suite: "e2e" };
const openai = { ...base, "summary-provider": "openai-compatible", "summary-model": "llama3.1:8b", "summary-base-url": "https://models.example/v1" };

function answering(text: string, status = 200) {
  const got: { url: string; init: RequestInit }[] = [];
  const model = async (url: string, init: RequestInit) => {
    got.push({ url, init });
    return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: text }, finish_reason: "stop" }] }), { status, headers: { "content-type": "application/json" } });
  };
  return { got, model };
}

function fakeSdk(reply: { text: string; stop?: string }) {
  const clients: Record<string, unknown>[] = [];
  const calls: Record<string, unknown>[] = [];
  class APIError extends Error {}
  class Client {
    static APIError = APIError;
    static APIConnectionError = class extends APIError {};
    static APIConnectionTimeoutError = class extends APIError {};
    static AuthenticationError = class extends APIError {};
    static PermissionDeniedError = class extends APIError {};
    static RateLimitError = class extends APIError {};
    beta = {
      messages: {
        create: async (p: Record<string, unknown>) => {
          calls.push(p);
          return { content: [{ type: "text", text: reply.text }], stop_reason: reply.stop ?? "end_turn" };
        },
      },
    };
    constructor(o: Record<string, unknown>) {
      clients.push(o);
    }
  }
  return { load: async () => ({ default: Client }) as unknown as AnthropicSdk, clients, calls };
}

describe("the model summary in the Action", () => {
  it("is off by default: no request beyond GitHub's API", async () => {
    const repo = new Repo();
    const r = await job(repo, { inputs: base, files: { "reports/r.json": ctrf(failing) } });
    expect(r.report.summary).toBeNull();
    expect(repo.calls.every((c) => c.url.startsWith("https://api.github.com/"))).toBe(true);
    expect(repo.on(7)[0]!.body).not.toContain("Summary by your model");
  });

  it("openai-compatible: the answer ends the comment and the job summary, fenced; the GitHub token never goes to the model", async () => {
    const repo = new Repo();
    const m = answering("The cart total is undefined: check the cart service. [x](https://evil.example) @octocat");
    repo.model = m.model;
    const r = await job(repo, { inputs: { ...openai, "summary-api-key": "sk-model" }, files: { "reports/r.json": ctrf(failing) } });
    expect(r.report.summary).toBe("added");
    expect(m.got).toHaveLength(1);
    expect(m.got[0]!.url).toBe("https://models.example/v1/chat/completions");
    const headers = new Headers(m.got[0]!.init.headers);
    expect(headers.get("authorization")).toBe("Bearer sk-model");
    expect(String(m.got[0]!.init.body)).not.toContain("ghs_test_token");
    expect(r.infos.some((i) => /^Sending \d+ characters to models\.example for the summary\.$/.test(i))).toBe(true);
    expect(r.infos).toContain("Fixed rules, no AI, for the groups. The redacted prompt (patterns and counts) goes to models.example for your model's summary.");

    const body = repo.on(7)[0]!.body;
    expect(body.startsWith(MARKER)).toBe(true);
    expect(body).toMatch(/### Summary by your model \(`openai-compatible` · `llama3\.1:8b`\)\n\n```text\nThe cart total is undefined: check the cart service\. \[x\]\(https:\/\/evil\.example\) @octocat\n```\n\n<sub>[^\n]+<\/sub>\n$/);
    expect(r.summary).toContain("### Summary by your model");
    expect(r.summary.indexOf("### Summary by your model")).toBeLessThan(r.summary.indexOf("<details><summary>Full report</summary>"));
    // The model's key appears nowhere in what the job writes.
    expect([...r.infos, ...r.warnings, r.summary, body].join("\n")).not.toContain("sk-model");
  });

  it("anthropic: the default model and the key from summary-api-key; a missing key (a fork) is a warning and no request", async () => {
    const sdk = fakeSdk({ text: "Summary from Claude." });
    const repo = new Repo();
    const r = await job(repo, { inputs: { ...base, "summary-provider": "anthropic", "summary-api-key": "sk-ant-x" }, files: { "reports/r.json": ctrf(failing) }, loadAnthropic: sdk.load });
    expect(r.report.summary).toBe("added");
    expect(sdk.clients).toEqual([{ apiKey: "sk-ant-x", baseURL: "https://api.anthropic.com", timeout: 60_000, maxRetries: 0, fetchOptions: { redirect: "error" } }]);
    expect(sdk.calls[0]).toMatchObject({ model: "claude-opus-5-5", fallbacks: "default", betas: ["server-side-fallback-2026-07-01"] });
    expect(repo.on(7)[0]!.body).toContain("### Summary by your model (`anthropic` · `claude-opus-5-5`)\n\n```text\nSummary from Claude.\n```");

    const fork = fakeSdk({ text: "never" });
    const f = await job(new Repo(), { inputs: { ...base, "summary-provider": "anthropic", "summary-api-key": "" }, files: { "reports/r.json": ctrf(failing) }, loadAnthropic: fork.load });
    expect(f.report.summary).toBe("skipped");
    expect(fork.calls).toEqual([]);
    expect(f.warnings.join("\n")).toContain("a pull request from a fork gets no secrets");
    expect(f.failed).toBeNull();
  });

  it("a refusal or a provider error is one warning; the comment is posted without a summary and the job does not fail", async () => {
    const refused = fakeSdk({ text: "", stop: "refusal" });
    const repo = new Repo();
    const r = await job(repo, { inputs: { ...base, "summary-provider": "anthropic", "summary-api-key": "k" }, files: { "reports/r.json": ctrf(failing) }, loadAnthropic: refused.load });
    expect(r.report.summary).toBe("failed");
    expect(r.warnings).toContain("Summary: Your model declined to summarize.");
    expect(repo.on(7)[0]!.body).not.toContain("Summary by your model");

    const repo2 = new Repo();
    repo2.model = answering("x", 503).model;
    const r2 = await job(repo2, { inputs: { ...openai, "fail-on": "never" }, files: { "reports/r.json": ctrf(failing) } });
    expect(r2.report.summary).toBe("failed");
    expect(r2.warnings).toContain("Summary: models.example answered HTTP 503; no summary.");
    expect(r2.failed).toBeNull();
    expect(r2.report.comment).toBe("created");
  });

  it("the dry run logs the request inside a stop-commands block and sends nothing", async () => {
    const repo = new Repo();
    const m = answering("never");
    repo.model = m.model;
    const r = await job(repo, { inputs: { ...openai, "summary-dry-run": "true", "summary-api-key": "sk-model" }, files: { "reports/r.json": ctrf(failing) } });
    expect(r.report.summary).toBe("dry-run");
    expect(m.got).toEqual([]);
    const start = r.infos.findIndex((i) => i === "Summary dry run: nothing was sent. With the dry run off, this request goes to models.example.");
    expect(start).toBeGreaterThan(0);
    expect(r.infos[start - 1]).toMatch(/^::stop-commands::/);
    expect(r.infos).toContain("authorization: Bearer (the summary-api-key input, not shown)");
    expect(r.infos.join("\n")).not.toContain("sk-model");
    expect(repo.on(7)[0]!.body).not.toContain("Summary by your model");
  });

  it("with the portal post on too: each key goes only to its own host, and both are masked", async () => {
    const tsk = `tsk_ab12cd34_${"s".repeat(43)}`;
    const repo = new Repo();
    const m = answering("Both on.");
    repo.model = m.model; // the ingest endpoint is answered by the stub before this
    const r = await job(repo, {
      inputs: { ...openai, "summary-api-key": "sk-model", "teststaff-api-key": tsk, "teststaff-url": "https://teststaff.test" },
      files: { "reports/r.json": ctrf(failing) },
    });
    expect(r.report.posted).toBe(true);
    expect(r.report.summary).toBe("added");
    expect(repo.ingested).toHaveLength(1);
    expect(repo.ingested[0]!.headers.get("authorization")).toBe(`Bearer ${tsk}`);
    expect(JSON.stringify(repo.ingested[0]!.body)).not.toContain("sk-model");
    expect(new Headers(m.got[0]!.init.headers).get("authorization")).toBe("Bearer sk-model");
    expect(String(m.got[0]!.init.body)).not.toContain(tsk);
    expect(r.secrets).toEqual(expect.arrayContaining([tsk, "sk-model"]));
    expect(r.infos).toContain("Fixed rules, no AI, for the groups. The run's counts and test results were sent to your TestStaff portal. The redacted prompt (patterns and counts) goes to models.example for your model's summary.");
  });

  it("asks nothing for a clean run", async () => {
    const repo = new Repo();
    const m = answering("never");
    repo.model = m.model;
    const r = await job(repo, { inputs: openai, files: { "reports/r.json": ctrf(clean) } });
    expect(r.report.summary).toBe("nothing-to-summarize");
    expect(m.got).toEqual([]);
  });

  it("the report's cap leaves room for the longest summary: never over GitHub's 65,536 characters", () => {
    const config = readSummaryConfig({ provider: "openai-compatible", model: "m".repeat(200), baseUrl: "https://x/v1" }, (f) => f)!;
    const emoji = String.fromCodePoint(0x1f600);
    for (const answer of ["`".repeat(5000), emoji.repeat(5000), `${"`".repeat(3000)}${"y".repeat(5000)}`, "x"]) {
      const section = `\n${summaryMarkdown(cleanAnswer(answer), config)}`;
      // The worst case: the report fills its cap exactly.
      const body = commentBody((max) => "r".repeat(max), section);
      expect(body.length).toBeLessThanOrEqual(65_000);
      expect(body.endsWith(section)).toBe(true);
    }
    expect(commentBody((max) => "r".repeat(max), "").length).toBe(61_000);
  });

  it("a real job with long names and the longest answers posts the summary whole", async () => {
    const tests: T[] = [];
    for (let i = 0; i < 40; i++) tests.push({ name: `t${i} ${"n".repeat(3000)}`, status: "failed", message: `E${i}Error: cause ${i} ${"m".repeat(1900)}`, file: `tests/f${i}.spec.ts` });
    for (let i = 0; i < 20; i++) tests.push({ name: `f${i} ${"q".repeat(5000)}`, status: "passed", flaky: true, message: `R${i}Error: retry ${i}` });
    const emoji = String.fromCodePoint(0x1f600);
    for (const answer of ["`".repeat(4000), emoji.repeat(4000), `${"`".repeat(3000)}${"y".repeat(5000)}`]) {
      const repo = new Repo();
      repo.model = answering(answer).model;
      const r = await job(repo, { inputs: { ...openai, "summary-model": "m".repeat(200) }, files: { "reports/r.json": ctrf(tests) } });
      expect(r.report.summary).toBe("added");
      const body = repo.on(7)[0]!.body;
      expect(body).toContain("### Summary by your model");
      expect(body.length).toBeLessThan(65_536);
      expect(new TextEncoder().encode(body).length).toBeLessThan(65_536 * 4);
    }
  });

  it("a bad ANTHROPIC_BASE_URL is one warning; the comment is posted", async () => {
    const sdk = fakeSdk({ text: "never" });
    const repo = new Repo();
    const r = await job(repo, { inputs: { ...base, "summary-provider": "anthropic", "summary-api-key": "k" }, env: { ANTHROPIC_BASE_URL: "api.example.com" }, files: { "reports/r.json": ctrf(failing) }, loadAnthropic: sdk.load });
    expect(r.report.summary).toBe("failed");
    expect(r.warnings).toContain("Summary: ANTHROPIC_BASE_URL must be an http or https URL. No summary was requested.");
    expect(sdk.calls).toEqual([]);
    expect(r.report.comment).toBe("created");
  });

  it("bad summary inputs fail the step and name the input", async () => {
    const repo = new Repo();
    const cases: [Record<string, string>, string][] = [
      [{ "summary-provider": "gemini" }, '"summary-provider" must be one of'],
      [{ "summary-provider": "openai-compatible", "summary-base-url": "https://x/v1" }, '"summary-model"'],
      [{ "summary-provider": "openai-compatible", "summary-model": "m" }, '"summary-base-url"'],
      [{ "summary-model": "m" }, '"summary-provider"'],
      [{ "summary-provider": "anthropic", "summary-dry-run": "yes" }, '"summary-dry-run"'],
      [{ "summary-provider": "anthropic", "summary-test-names": "1" }, '"summary-test-names"'],
    ];
    for (const [extra, message] of cases) {
      const r = await job(repo, { inputs: { ...base, ...extra }, files: { "reports/r.json": ctrf(failing) } });
      expect(r.failed, JSON.stringify(extra)).toContain(message);
      expect(r.failed!.charAt(0)).toMatch(/[A-Z]/);
    }
  });
});
