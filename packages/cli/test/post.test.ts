import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { analyze, ingestBody, type IngestBody } from "@teststaff/ci-failure-triage-core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { idempotencyKey, teststaffBase } from "../src/post";
import { asPageFile, fx, run } from "./helpers";

/**
 * --post-to-teststaff against a local HTTP server that answers as TestStaff's ingest endpoint would. The key never
 * reaches the output; a failed post warns and keeps the exit code.
 */

const KEY = `tsk_ab12cd34_${"k".repeat(43)}`;
const GH = {
  GITHUB_RUN_ID: "123456",
  GITHUB_RUN_ATTEMPT: "2",
  GITHUB_SHA: "0123456789abcdef0123456789abcdef01234567",
  GITHUB_SERVER_URL: "https://github.com",
  GITHUB_REPOSITORY: "example/app",
};

interface Seen {
  method: string;
  url: string;
  headers: IncomingMessage["headers"];
  body: IngestBody;
}

type Answer = { status: number; body?: unknown; headers?: Record<string, string> };

let server: Server;
let base = "";
let seen: Seen[] = [];
let answers: Answer[] = [];

beforeAll(async () => {
  server = createServer((req, res) => {
    let text = "";
    req.setEncoding("utf8");
    req.on("data", (c: string) => (text += c));
    req.on("end", () => {
      seen.push({ method: req.method ?? "", url: req.url ?? "", headers: req.headers, body: JSON.parse(text) as IngestBody });
      const a = answers.shift() ?? { status: 201, body: { id: "run-1" } };
      res.writeHead(a.status, { "content-type": "application/json", ...a.headers });
      res.end(JSON.stringify(a.body ?? {}));
    });
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>((done) => server.close(() => done())));

beforeEach(() => {
  seen = [];
  answers = [];
});

const noSleep = { sleep: async () => undefined };
const REPORT = fx("junit/surefire-reruns.xml");

async function postWith(env: Record<string, string>, extra: string[] = [], over: { sleep?: (ms: number) => Promise<void> } = noSleep) {
  return run(["--post-to-teststaff", "--teststaff-url", base, ...extra, REPORT], { env: { TESTSTAFF_API_KEY: KEY, ...env }, ...over });
}

describe("--post-to-teststaff", () => {
  it("posts ingestBody to /api/ingest/test-runs with the key, the CI's commit, link and run id", async () => {
    const r = await postWith(GH, ["--suite", "unit"]);
    expect(r.code).toBe(0);
    expect(seen).toHaveLength(1);
    const s = seen[0]!;
    expect(s.method).toBe("POST");
    expect(s.url).toBe("/api/ingest/test-runs");
    expect(s.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(s.headers["content-type"]).toBe("application/json");
    const result = await analyze([asPageFile(REPORT)], { runs: "auto" });
    const expected = ingestBody(result, { suite: "unit", commit: GH.GITHUB_SHA, runUrl: "https://github.com/example/app/actions/runs/123456" }).body;
    expect(s.body).toEqual(expected);
    expect(s.body.commit_sha).toBe(GH.GITHUB_SHA);
    expect(s.body.run_url).toBe("https://github.com/example/app/actions/runs/123456");
    expect(s.headers["idempotency-key"]).toBe(idempotencyKey("123456-2", "unit", expected));
    expect(s.headers["idempotency-key"]).toMatch(/^123456-2-[0-9a-f]{16}$/);
    expect(r.stderr).toContain("Sent the run to TestStaff (127.0.0.1:");
    expect(r.stdout).toContain("The run's counts and test results were sent to your TestStaff portal");
    expect(r.stdout + r.stderr).not.toContain(KEY);
    expect(r.stdout + r.stderr).not.toContain("k".repeat(43));
  });

  it("sends no message, stack or group: only the run's fields and five per test", async () => {
    await postWith(GH);
    const body = seen[0]!.body;
    expect(Object.keys(body).sort()).toEqual(["commit_sha", "duration_ms", "failed", "flaky", "passed", "run_url", "suite", "tests"]);
    for (const t of body.tests!) expect(Object.keys(t).sort()).toEqual(["duration_ms", "file", "name", "retries", "status"]);
    expect(JSON.stringify(body)).not.toMatch(/Exception|at [a-z]+\./);
  });

  it("two suites of one workflow run get different idempotency keys; the same post twice the same one", async () => {
    await postWith(GH, ["--suite", "unit"]);
    await postWith(GH, ["--suite", "e2e"]);
    await postWith(GH, ["--suite", "unit"]);
    const keys = seen.map((s) => s.headers["idempotency-key"]);
    expect(keys[0]).not.toBe(keys[1]);
    expect(keys[0]).toBe(keys[2]);
  });

  it("an answer of 200 (already stored) is fine", async () => {
    answers = [{ status: 200, body: { id: "run-1", duplicate: true } }];
    const r = await postWith(GH);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("TestStaff already had this run");
  });

  it.each([
    [401, { error: "invalid_api_key" }, "The TestStaff key was refused: check the repository secret."],
    [400, { error: "invalid_body", fields: { "tests.3.name": "x", "<script>": "y" } }, "TestStaff refused the run's data (400) (tests.3.name, script)."],
    [413, {}, "The run is too large for TestStaff (413)."],
    [404, {}, "TestStaff answered 404."],
    [302, {}, "answered with a redirect (302)"],
  ])("a %i answer warns once, is not retried, and keeps the exit code", async (status, body, message) => {
    answers = [{ status, body, headers: status === 302 ? { location: "https://elsewhere.example/" } : {} }];
    const r = await postWith(GH);
    expect(r.code).toBe(0);
    expect(seen).toHaveLength(1);
    expect(r.stderr).toContain(message);
    expect(r.stderr).toContain("The run was not sent to TestStaff; the exit code is unchanged.");
    expect(r.stderr).not.toContain(KEY);
  });

  it("--fail-on failures still exits 1 when the post fails", async () => {
    answers = [{ status: 401 }];
    const r = await postWith(GH, ["--fail-on", "failures"]);
    expect(r.code).toBe(1);
  });

  it("one retry after a 5xx, with the same request; a second 5xx warns", async () => {
    answers = [{ status: 503 }, { status: 201, body: { id: "x" } }];
    expect((await postWith(GH)).code).toBe(0);
    expect(seen).toHaveLength(2);
    expect(seen[1]!.headers["idempotency-key"]).toBe(seen[0]!.headers["idempotency-key"]);
    expect(seen[1]!.body).toEqual(seen[0]!.body);
    seen = [];
    answers = [{ status: 500 }, { status: 502 }];
    const r = await postWith(GH);
    expect(r.code).toBe(0);
    expect(seen).toHaveLength(2);
    expect(r.stderr).toContain("TestStaff answered 502.");
  });

  it("a 429 is retried after a short Retry-After, not after a long one", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    answers = [{ status: 429, headers: { "retry-after": "3" } }, { status: 201 }];
    expect((await postWith(GH, [], { sleep })).code).toBe(0);
    expect(seen).toHaveLength(2);
    expect(waits).toEqual([3000]);
    seen = [];
    answers = [{ status: 429, headers: { "retry-after": "3600" } }];
    const r = await postWith(GH);
    expect(seen).toHaveLength(1);
    expect(r.stderr).toContain("limiting this key's requests (429)");
  });

  it("an address nobody answers on: retried once, then a warning, exit 0", async () => {
    const closed = createServer();
    await new Promise<void>((done) => closed.listen(0, "127.0.0.1", done));
    const port = (closed.address() as AddressInfo).port;
    await new Promise<void>((done) => closed.close(() => done()));
    const waits: number[] = [];
    const r = await run(["--post-to-teststaff", "--teststaff-url", `http://127.0.0.1:${port}`, REPORT], { env: { TESTSTAFF_API_KEY: KEY }, sleep: async (ms) => void waits.push(ms) });
    expect(r.code).toBe(0);
    expect(waits).toEqual([2000]);
    expect(r.stderr.match(/could not be reached/g)).toHaveLength(1);
    expect(r.stderr).toContain(`TestStaff (127.0.0.1:${port}) could not be reached.`);
    // The footer does not claim a post that failed.
    expect(r.stdout).toContain("Nothing left this machine.");
    expect(r.stdout).not.toContain("TestStaff portal");
  });

  it("a Retry-After date, a negative one, and a 5xx followed by a 4xx", async () => {
    const waits: number[] = [];
    const sleep = async (ms: number) => void waits.push(ms);
    answers = [{ status: 503, headers: { "retry-after": new Date(Date.now() + 10_000).toUTCString() } }, { status: 201 }];
    expect((await postWith(GH, [], { sleep })).code).toBe(0);
    expect(waits[0]).toBeGreaterThan(5_000);
    expect(waits[0]).toBeLessThanOrEqual(10_000);
    answers = [{ status: 503, headers: { "retry-after": "-5" } }, { status: 400, body: { fields: { suite: "x" } } }];
    const r = await postWith(GH, [], { sleep });
    expect(waits[1]).toBe(2000);
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("TestStaff refused the run's data (400) (suite).");
    expect(seen).toHaveLength(4);
  });

  it("a key longer than the portal takes is not sent", async () => {
    const r = await run(["--post-to-teststaff", "--teststaff-url", base, REPORT], { env: { TESTSTAFF_API_KEY: `tsk_ab12cd34_${"k".repeat(200)}` } });
    expect(r.stderr).toContain("does not look like a TestStaff key");
    expect(seen).toEqual([]);
  });

  it("an error inside the post (here: the warning itself throws) never escapes it", async () => {
    const { postRun } = await import("../src/post");
    const result = await analyze([asPageFile(REPORT)]);
    const outcome = await postRun({
      result,
      suite: "x",
      commit: null,
      runUrl: null,
      runId: "1",
      key: "not-a-key",
      base: teststaffBase(base)!,
      warn: () => {
        throw new Error("boom");
      },
      info: () => undefined,
    });
    expect(outcome).toEqual({ ok: false });
  });

  it("without TESTSTAFF_API_KEY, or with something that is not a TestStaff key, nothing is sent", async () => {
    const none = await run(["--post-to-teststaff", "--teststaff-url", base, REPORT], { env: {} });
    expect(none.code).toBe(0);
    expect(none.stderr).toContain("TESTSTAFF_API_KEY is not set; nothing was sent.");
    const other = await run(["--post-to-teststaff", "--teststaff-url", base, REPORT], { env: { TESTSTAFF_API_KEY: "ghp_notourkey1234567890" } });
    expect(other.code).toBe(0);
    expect(other.stderr).toContain("does not look like a TestStaff key");
    expect(other.stderr).not.toContain("ghp_notourkey");
    expect(seen).toEqual([]);
  });

  it("several runs: the latest is sent, with a warning", async () => {
    const r = await run(["--post-to-teststaff", "--teststaff-url", base, fx("mochawesome/run1.json"), fx("mochawesome/run2.json")], { env: { TESTSTAFF_API_KEY: KEY } });
    expect(r.code).toBe(0);
    expect(r.stderr).toContain("2 runs were read; TestStaff gets the latest one");
    expect(seen).toHaveLength(1);
  });

  it("the key is never taken from an argument", async () => {
    const r = await run(["--post-to-teststaff", `--teststaff-api-key=${KEY}`, REPORT], { env: {} });
    expect(r.code).toBe(2);
    expect(seen).toEqual([]);
  });
});

describe("--teststaff-url", () => {
  it("https anywhere, http on this machine only, no credentials in it", () => {
    expect(teststaffBase("https://teststaff.com")?.host).toBe("teststaff.com");
    expect(teststaffBase("https://preview.vercel.app/some/path")?.host).toBe("preview.vercel.app");
    expect(teststaffBase("http://localhost:3000")?.host).toBe("localhost:3000");
    expect(teststaffBase("http://127.0.0.1:3000")).not.toBeNull();
    expect(teststaffBase("http://[::1]:3000")).not.toBeNull();
    for (const bad of ["http://teststaff.com", "ftp://teststaff.com", "https://user:pass@teststaff.com", "teststaff.com", "", "http://localhost.evil.example"]) {
      expect(teststaffBase(bad), bad).toBeNull();
    }
  });

  it("a bad URL is a usage error; the URL without --post-to-teststaff too", async () => {
    expect((await run(["--post-to-teststaff", "--teststaff-url", "http://teststaff.com", REPORT], { env: { TESTSTAFF_API_KEY: KEY } })).code).toBe(2);
    expect((await run(["--teststaff-url", base, REPORT])).code).toBe(2);
    expect(seen).toEqual([]);
  });

  it("the path of the URL is replaced by the endpoint's", async () => {
    await run(["--post-to-teststaff", "--teststaff-url", `${base}/somewhere/else`, REPORT], { env: { TESTSTAFF_API_KEY: KEY } });
    expect(seen[0]!.url).toBe("/api/ingest/test-runs");
  });
});

describe("the run link", () => {
  it("GitHub's, else another CI's; only https without a user name or password", async () => {
    const { ciRunUrl } = await import("../src/ci-env");
    expect(ciRunUrl(GH)).toBe("https://github.com/example/app/actions/runs/123456");
    expect(ciRunUrl({ CI_JOB_URL: "https://gitlab.example/g/p/-/jobs/9" })).toBe("https://gitlab.example/g/p/-/jobs/9");
    expect(ciRunUrl({ CI_JOB_URL: "https://[", CIRCLE_BUILD_URL: "https://circleci.com/gh/o/r/5" })).toBe("https://circleci.com/gh/o/r/5");
    expect(ciRunUrl({ CI_JOB_URL: "https://user:secret@gitlab.example/j/1" })).toBeNull();
    expect(ciRunUrl({ CI_JOB_URL: "http://gitlab.example/j/1" })).toBeNull();
    expect(ciRunUrl({ ...GH, GITHUB_REPOSITORY: "a/b/../c" })).toBeNull();
    expect(ciRunUrl({})).toBeNull();
  });
});
