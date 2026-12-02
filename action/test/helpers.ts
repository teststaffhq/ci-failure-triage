import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { toolkitCache, type Out, type Toolkit } from "../src/cache";
import { run, type Deps, type RunReport } from "../src/main";

/**
 * A GitHub Actions job in miniature: a stubbed REST API (issue comments, `GET /user`), a stubbed Actions cache shared
 * between jobs (keys, prefix restore, newest first), the event file, the environment and `@actions/core`'s calls.
 */

export interface Comment {
  id: number;
  body: string;
  user: { login: string; type: string };
}

export interface Call {
  method: string;
  url: string;
  auth: string | null;
}

/** The repository's state across jobs: its pull-request comments and its Actions cache. */
export class Repo {
  comments = new Map<number, Comment[]>();
  cache = new Map<string, string>();
  calls: Call[] = [];
  nextId = 1;
  /** `GET /user` answers this login (a personal token) or 403 (the job token). */
  tokenUser: string | null = null;
  /** The token cannot write (a fork's pull request). */
  readOnly = false;
  cacheAvailable = true;
  /** The toolkit's restore fails the way it does: a warning in the log, and no hit. */
  cacheRestoreFails = false;
  /** Who a comment created without a personal token is by (a GitHub App's token comments as `<app>[bot]`). */
  poster = "github-actions[bot]";
  /** TestStaff's ingest endpoint at https://teststaff.test: what it received, and its next answers (201 by default). */
  ingested: { headers: Headers; body: Record<string, unknown> }[] = [];
  ingestAnswers: number[] = [];
  /** The summary's model server (any host but GitHub's API); unset: such a request is a test failure. */
  model: ((url: string, init: RequestInit) => Promise<Response>) | null = null;

  comment(issue: number, body: string, login = "github-actions[bot]"): Comment {
    const c = { id: this.nextId++, body, user: { login, type: login.endsWith("[bot]") ? "Bot" : "User" } };
    this.comments.set(issue, [...(this.comments.get(issue) ?? []), c]);
    return c;
  }

  fetch = async (input: string, init: RequestInit = {}): Promise<Response> => {
    const method = init.method ?? "GET";
    const headers = new Headers(init.headers);
    this.calls.push({ method, url: input, auth: headers.get("authorization") });
    const url = new URL(input);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    if (url.origin === "https://teststaff.test" && method === "POST" && url.pathname === "/api/ingest/test-runs") {
      this.ingested.push({ headers, body: JSON.parse(String(init.body)) as Record<string, unknown> });
      const status = this.ingestAnswers.shift() ?? 201;
      return json(status, status < 300 ? { id: "run-1" } : { error: "x" });
    }
    if (url.origin !== "https://api.github.com") return this.model ? this.model(input, init) : json(500, { message: "unexpected host" });
    if (method === "GET" && url.pathname === "/user") return this.tokenUser ? json(200, { login: this.tokenUser }) : json(403, { message: "Resource not accessible by integration" });
    let m = url.pathname.match(/^\/repos\/o\/r\/issues\/(\d+)\/comments$/);
    if (m) {
      const issue = Number(m[1]);
      if (method === "GET") {
        const per = Number(url.searchParams.get("per_page") ?? 30);
        const page = Number(url.searchParams.get("page") ?? 1);
        return json(200, (this.comments.get(issue) ?? []).slice((page - 1) * per, page * per));
      }
      if (method === "POST") {
        if (this.readOnly) return json(403, { message: "Resource not accessible by integration" });
        const { body } = JSON.parse(String(init.body)) as { body: string };
        return json(201, this.comment(issue, body, this.tokenUser ?? this.poster));
      }
    }
    m = url.pathname.match(/^\/repos\/o\/r\/issues\/comments\/(\d+)$/);
    if (m && method === "PATCH") {
      if (this.readOnly) return json(403, { message: "Resource not accessible by integration" });
      const id = Number(m[1]);
      for (const list of this.comments.values()) {
        const c = list.find((x) => x.id === id);
        if (c) {
          c.body = (JSON.parse(String(init.body)) as { body: string }).body;
          return json(200, c);
        }
      }
      return json(404, { message: "Not Found" });
    }
    return json(404, { message: "Not Found" });
  };

  /** All comments on a pull request. */
  on(issue: number): Comment[] {
    return this.comments.get(issue) ?? [];
  }
}

export interface Job {
  event?: "push" | "pull_request" | "workflow_dispatch";
  ref?: string;
  sha?: string;
  prHead?: string;
  pr?: number;
  runId?: number;
  attempt?: number;
  inputs: Record<string, string>;
  /** Report files to write into the workspace: name → content. */
  files?: Record<string, string>;
  /** ACTIONS_CACHE_MODE. */
  cacheMode?: string;
  /** More environment variables. */
  env?: Record<string, string>;
  /** A stand-in for Anthropic's SDK. */
  loadAnthropic?: Deps["loadAnthropic"];
}

export interface JobResult {
  report: RunReport;
  outputs: Record<string, string>;
  failed: string | null;
  warnings: string[];
  infos: string[];
  summary: string;
  workspace: string;
  secrets: string[];
}

export function tempDir(prefix = "cft-action-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export async function job(repo: Repo, j: Job): Promise<JobResult> {
  const workspace = tempDir();
  const runnerTemp = tempDir();
  for (const [name, content] of Object.entries(j.files ?? {})) {
    mkdirSync(dirname(join(workspace, name)), { recursive: true });
    writeFileSync(join(workspace, name), content);
  }
  const event = j.event ?? "pull_request";
  const sha = j.sha ?? "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
  const payload =
    event === "pull_request"
      ? { pull_request: { number: j.pr ?? 7, head: { sha: j.prHead ?? "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" } }, repository: { default_branch: "main" } }
      : { repository: { default_branch: "main" } };
  const eventPath = join(runnerTemp, "event.json");
  writeFileSync(eventPath, JSON.stringify(payload));
  const env: Record<string, string> = {
    GITHUB_WORKSPACE: workspace,
    RUNNER_TEMP: runnerTemp,
    GITHUB_EVENT_PATH: eventPath,
    GITHUB_EVENT_NAME: event,
    GITHUB_REF: j.ref ?? (event === "pull_request" ? `refs/pull/${j.pr ?? 7}/merge` : "refs/heads/main"),
    GITHUB_SHA: sha,
    GITHUB_RUN_ID: String(j.runId ?? 100),
    GITHUB_RUN_ATTEMPT: String(j.attempt ?? 1),
    GITHUB_REPOSITORY: "o/r",
    GITHUB_SERVER_URL: "https://github.com",
    GITHUB_API_URL: "https://api.github.com",
    ...(j.cacheMode ? { ACTIONS_CACHE_MODE: j.cacheMode } : {}),
    ...j.env,
  };
  const out: JobResult = { report: { comment: null, historySaved: false, posted: null, summary: null }, outputs: {}, failed: null, warnings: [], infos: [], summary: "", workspace, secrets: [] };
  const inputs: Record<string, string> = { "github-token": "ghs_test_token", ...j.inputs };
  const deps: Deps = {
    getInput: (name) => inputs[name] ?? "",
    env,
    info: (m) => out.infos.push(m),
    warning: (m) => out.warnings.push(m),
    setOutput: (name, value) => (out.outputs[name] = value),
    setFailed: (m) => (out.failed = m),
    setSecret: (v) => out.secrets.push(v),
    writeSummary: async (md) => {
      out.summary += md;
    },
    cache: cacheOf(repo, workspace, env),
    fetch: repo.fetch,
    sleep: async () => undefined,
    ...(j.loadAnthropic ? { loadAnthropic: j.loadAnthropic } : {}),
  };
  out.report = await run(deps);
  return out;
}

/** The real wrapper (src/cache.ts) around a stub of GitHub's toolkit, which logs a failed restore and answers no hit. */
function cacheOf(repo: Repo, workspace: string, env: Record<string, string>) {
  const out: Out = { write: () => true };
  const toolkit: Toolkit = {
    isFeatureAvailable: () => repo.cacheAvailable,
    restoreCache: async (paths, key, restoreKeys = []) => {
      if (repo.cacheRestoreFails) {
        out.write("::warning::Failed to restore: Cache service responded with 503\n");
        return undefined;
      }
      {
        const keys = [...repo.cache.keys()];
        const hit = repo.cache.has(key) ? key : [...keys].reverse().find((k) => restoreKeys.some((p) => k.startsWith(p)));
        if (!hit) return undefined;
        const target = join(workspace, paths[0]!);
        mkdirSync(dirname(target), { recursive: true });
        writeFileSync(target, repo.cache.get(hit)!);
        return hit;
      }
    },
    saveCache: async (paths, key) => {
      if (repo.cache.has(key)) return -1;
      repo.cache.set(key, readFileSync(join(workspace, paths[0]!), "utf8"));
      return repo.cache.size;
    },
  };
  return toolkitCache(toolkit, env, out);
}

export function exists(path: string): boolean {
  return existsSync(path);
}

/** A synthetic CTRF report. */
export interface T {
  name: string;
  status: "passed" | "failed" | "skipped";
  message?: string;
  flaky?: boolean;
  file?: string;
}

export function ctrf(tests: T[], start = Date.UTC(2026, 10, 1)): string {
  return JSON.stringify({
    reportFormat: "CTRF",
    specVersion: "0.0.0",
    results: {
      tool: { name: "synthetic" },
      summary: { tests: tests.length, passed: 0, failed: 0, skipped: 0, pending: 0, other: 0, start, stop: start },
      tests: tests.map((t) => ({
        name: t.name,
        status: t.status,
        duration: 10,
        filePath: t.file ?? "tests/x.spec.ts",
        ...(t.message ? { message: t.message } : {}),
        ...(t.flaky ? { flaky: true, retries: 1, retryAttempts: [{ attempt: 1, status: "failed", message: t.message ?? "Error: flaked" }] } : {}),
      })),
    },
  });
}
