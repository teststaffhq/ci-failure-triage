import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { COMMENT_MAX_CHARS, parseHistory } from "@teststaff/ci-failure-triage-core";

import { ACTION_VERSION } from "../src/main";
import { ctrf, exists, job, Repo, type T } from "./helpers";

const SEEN = "TypeError: Cannot read properties of undefined (reading 'total') while rendering the cart summary";
const NEW = "Error: expect(received).toBe(expected) // the order service answered 503 for order 98765";
const RETRY = "Error: locator.click: Timeout 5000ms exceeded waiting for the pay button";
const MARKER = "<!-- ci-failure-triage:e2e -->";
const FIXTURES = fileURLToPath(new URL("../../fixtures/", import.meta.url));

const mainRun = (i: number): T[] => [
  { name: "cart › shows the total", status: i % 2 ? "failed" : "passed", message: SEEN, file: "tests/cart.spec.ts" },
  { name: "checkout › pays", status: "passed", flaky: i === 1, message: RETRY, file: "tests/checkout.spec.ts" },
  { name: "search › filters", status: "passed", file: "tests/search.spec.ts" },
];
const failingPr: T[] = [
  { name: "cart › shows the total", status: "failed", message: SEEN, file: "tests/cart.spec.ts" },
  { name: "orders › saves", status: "failed", message: NEW, file: "tests/orders.spec.ts" },
  { name: "checkout › pays", status: "passed", flaky: true, message: RETRY, file: "tests/checkout.spec.ts" },
  { name: "search › filters", status: "passed", file: "tests/search.spec.ts" },
];
const cleanPr: T[] = [
  { name: "cart › shows the total", status: "passed", file: "tests/cart.spec.ts" },
  { name: "checkout › pays", status: "passed", file: "tests/checkout.spec.ts" },
  { name: "search › filters", status: "passed", file: "tests/search.spec.ts" },
];
const inputs = { reports: "reports/*.json", suite: "e2e" };

async function pushes(repo: Repo, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    const r = await job(repo, { event: "push", runId: 10 + i, sha: `${String(i).padStart(2, "0")}`.repeat(20), inputs, files: { "reports/r.json": ctrf(mainRun(i), Date.UTC(2026, 10, 1, i)) } });
    expect(r.report.historySaved).toBe(true);
  }
}

describe("history in the Actions cache", () => {
  it("is saved on pushes to the default branch, hashes only, and read by pull requests (which save none)", async () => {
    const repo = new Repo();
    await pushes(repo, 6);
    expect([...repo.cache.keys()]).toEqual([10, 11, 12, 13, 14, 15].map((id) => `ci-failure-triage-v1-e2e-${id}-1`));
    const newest = parseHistory([...repo.cache.values()].pop()!).history!;
    expect(newest.runs.map((r) => r.id)).toEqual(["10-1", "11-1", "12-1", "13-1", "14-1", "15-1"]);
    expect(newest.runs[0]!.commit).toBe("00".repeat(20));
    const text = [...repo.cache.values()].join("\n");
    for (const word of ["cart", "total", "orders", "TypeError", "tests/", "spec"]) expect(text).not.toContain(word);
    // No GitHub API call on a push.
    expect(repo.calls).toEqual([]);

    const pr = await job(repo, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(pr.report.historySaved).toBe(false);
    expect(repo.cache.size).toBe(6);
    expect(pr.infos).toContain("History: 6 run(s) from the cache.");
    expect(pr.outputs).toMatchObject({ "failed-tests": "2", groups: "3", "new-groups": "1", "flaky-tests": "1" });
    // The workspace is left as it was.
    expect(exists(join(pr.workspace, ".ci-failure-triage"))).toBe(false);
  });

  it("a re-run of a failed job on main is a second run of the same commit: same-commit flaky", async () => {
    const repo = new Repo();
    const sha = "c".repeat(40);
    const failing: T[] = [{ name: "search › filters", status: "failed", message: SEEN }];
    const passing: T[] = [{ name: "search › filters", status: "passed" }];
    await job(repo, { event: "push", runId: 50, attempt: 1, sha, inputs, files: { "reports/r.json": ctrf(failing) } });
    await job(repo, { event: "push", runId: 50, attempt: 2, sha, inputs, files: { "reports/r.json": ctrf(passing, Date.UTC(2026, 10, 2)) } });
    const h = parseHistory([...repo.cache.values()].pop()!).history!;
    expect(h.runs.map((r) => [r.id, r.commit])).toEqual([
      ["50-1", sha],
      ["50-2", sha],
    ]);
    const pr = await job(repo, { inputs, files: { "reports/r.json": ctrf(passing) } });
    expect(pr.summary).toContain("failed and passed on one commit");
  });

  it("a failed restore (the toolkit only logs it) is not taken for an empty history: main's history is not replaced", async () => {
    const repo = new Repo();
    await pushes(repo, 3);
    repo.cacheRestoreFails = true;
    const r = await job(repo, { event: "push", runId: 90, inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.warnings.join("\n")).toContain("could not be restored");
    expect(r.warnings.join("\n")).toContain("not added to the history");
    expect(r.report.historySaved).toBe(false);
    expect(repo.cache.size).toBe(3);
  });

  it("ACTIONS_CACHE_MODE: no save without read, none without write", async () => {
    const repo = new Repo();
    await pushes(repo, 1);
    const writeOnly = await job(repo, { event: "push", runId: 91, cacheMode: "write-only", inputs, files: { "reports/r.json": ctrf(cleanPr) } });
    expect(writeOnly.report.historySaved).toBe(false);
    expect(writeOnly.warnings.join("\n")).toContain("may not read the Actions cache");
    const readOnly = await job(repo, { event: "push", runId: 92, cacheMode: "read", inputs, files: { "reports/r.json": ctrf(cleanPr) } });
    expect(readOnly.report.historySaved).toBe(false);
    expect(readOnly.infos).toContain("History: 1 run(s) from the cache.");
    expect((await job(repo, { event: "push", runId: 93, cacheMode: "write", inputs, files: { "reports/r.json": ctrf(cleanPr) } })).report.historySaved).toBe(true);
    expect(repo.cache.size).toBe(2);
  });

  it("a history file already in the checkout is left where it was", async () => {
    const repo = new Repo();
    const r = await job(repo, { event: "push", inputs, files: { "reports/r.json": ctrf(cleanPr), ".ci-failure-triage/history-e2e.json": "{}" } });
    expect(exists(join(r.workspace, ".ci-failure-triage", "history-e2e.json"))).toBe(true);
  });

  it("no cache service, a failing restore or a bad cached file: a warning, and no comparison", async () => {
    const off = new Repo();
    off.cacheAvailable = false;
    const a = await job(off, { event: "push", inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(a.warnings.join("\n")).toContain("The Actions cache is not available");
    expect(a.report.historySaved).toBe(false);
    const broken = new Repo();
    broken.cacheRestoreFails = true;
    const b = await job(broken, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(b.warnings.join("\n")).toContain("could not be restored");
    expect(b.report.comment).toBe("created");
    const bad = new Repo();
    bad.cache.set("ci-failure-triage-v1-e2e-1-1", '{"schema":"something else"}');
    const c = await job(bad, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(c.warnings.join("\n")).toContain("could not be read (unsupported-schema)");
    expect(bad.on(7)[0]!.body).toContain("No history on `main` yet");
  });
});

describe("the pull-request comment", () => {
  it("one comment per suite, in layout A, updated in place on each push; a clean push turns it into all passed", async () => {
    const repo = new Repo();
    await pushes(repo, 6);
    const first = await job(repo, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(first.report.comment).toBe("created");
    const [c] = repo.on(7);
    expect(c!.body.split("\n")[0]).toBe(MARKER);
    expect(c!.body).toContain("## CI Failure Triage · `e2e`");
    expect(c!.body).toContain("2 tests failed in 2 groups · 1 flaky test · compared with the last 6 runs on `main`");
    expect(c!.body).toContain("### New in this pull request");
    expect(c!.body).toContain("### Seen before on `main`");
    expect(c!.body).toContain("### Flaky tests");
    expect(c!.body.length).toBeLessThan(COMMENT_MAX_CHARS);

    const second = await job(repo, { runId: 101, inputs, files: { "reports/r.json": ctrf(failingPr.slice(1)) } });
    expect(second.report.comment).toBe("updated");
    const clean = await job(repo, { runId: 102, inputs, files: { "reports/r.json": ctrf(cleanPr) } });
    expect(clean.report.comment).toBe("updated");
    expect(repo.on(7)).toHaveLength(1);
    expect(repo.on(7)[0]!.body).toContain("All 3 tests passed");
    // A second suite gets its own comment.
    await job(repo, { runId: 103, inputs: { ...inputs, suite: "unit" }, files: { "reports/r.json": ctrf(failingPr) } });
    expect(repo.on(7).map((x) => x.body.split("\n")[0])).toEqual([MARKER, "<!-- ci-failure-triage:unit -->"]);
  });

  it("auto: a clean run without a comment posts none; always posts; never makes no call", async () => {
    const repo = new Repo();
    expect((await job(repo, { inputs, files: { "reports/r.json": ctrf(cleanPr) } })).report.comment).toBe("not-needed");
    expect(repo.on(7)).toHaveLength(0);
    expect((await job(repo, { inputs: { ...inputs, comment: "always" }, files: { "reports/r.json": ctrf(cleanPr) } })).report.comment).toBe("created");
    const quiet = new Repo();
    const r = await job(quiet, { inputs: { ...inputs, comment: "never" }, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.report.comment).toBeNull();
    expect(quiet.calls).toEqual([]);
    expect(r.summary).toContain("## CI Failure Triage");
  });

  it("a fork's read-only token: a warning, the job summary, no failure", async () => {
    const repo = new Repo();
    repo.readOnly = true;
    const r = await job(repo, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.report.comment).toBe("failed");
    expect(r.warnings.join("\n")).toContain("cannot comment on the pull request (a pull request from a fork");
    expect(r.failed).toBeNull();
    expect(r.summary).toContain("2 tests failed in 2 groups");
    expect(r.summary).toContain("<details><summary>Full report</summary>");
  });

  it("edits only its own comment: the bot's with the job token, the token's user with a personal token", async () => {
    const repo = new Repo();
    const human = repo.comment(7, `${MARKER}\nquoted by a person`, "octocat");
    const other = repo.comment(7, "<!-- ci-failure-triage:e2e-2 -->\nanother suite");
    for (let i = 0; i < 120; i++) repo.comment(7, `chatter ${i}`, "someone");
    await job(repo, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    const ours = repo.on(7).filter((c) => c.body.startsWith(MARKER) && c.user.login === "github-actions[bot]");
    expect(ours).toHaveLength(1);
    expect(human.body).toBe(`${MARKER}\nquoted by a person`);
    expect(other.body).toContain("another suite");
    // Found again across pages (122 comments before it).
    await job(repo, { runId: 2, inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(repo.on(7).filter((c) => c.body.startsWith(MARKER) && c.user.login === "github-actions[bot]")).toHaveLength(1);

    // A GitHub App's token cannot call GET /user either; its comments are by `<app>[bot]`.
    const app = new Repo();
    app.poster = "triage-app[bot]";
    await job(app, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    await job(app, { runId: 2, inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(app.on(7).map((c) => c.user.login)).toEqual(["triage-app[bot]"]);

    const pat = new Repo();
    pat.tokenUser = "release-bot";
    pat.comment(7, `${MARKER}\nold`, "github-actions[bot]");
    await job(pat, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(pat.on(7).map((c) => c.user.login)).toEqual(["github-actions[bot]", "release-bot"]);
  });

  it("contacts GitHub's API only, with the token in the Authorization header only", async () => {
    const repo = new Repo();
    await job(repo, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(repo.calls.length).toBeGreaterThan(0);
    for (const c of repo.calls) {
      expect(c.url.startsWith("https://api.github.com/")).toBe(true);
      expect(c.url).not.toContain("ghs_test_token");
      expect(c.auth).toBe("Bearer ghs_test_token");
    }
  });

  it("the job summary and the comment say nothing was sent to TestStaff when the post is off", async () => {
    const repo = new Repo();
    const r = await job(repo, { inputs, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.report.posted).toBeNull();
    expect(repo.ingested).toEqual([]);
    expect(repo.on(7)[0]!.body).toContain("nothing was sent to TestStaff");
  });

  it("the caps hold on a 10,000-test report", async () => {
    const tests: T[] = [];
    for (let i = 0; i < 10_000; i++) {
      if (i % 25 === 0) tests.push({ name: `t${i} ${"n".repeat(300)}`, status: "failed", message: `E${i}Error: cause ${i} ${"m".repeat(300)}` });
      else if (i % 25 === 1) tests.push({ name: `f${i}`, status: "passed", flaky: true, message: `R${i}Error: retry ${i}` });
      else tests.push({ name: `ok${i}`, status: "passed" });
    }
    const repo = new Repo();
    const r = await job(repo, { inputs, files: { "reports/r.json": ctrf(tests) } });
    expect(r.report.comment).toBe("created");
    expect(repo.on(7)[0]!.body.length).toBeLessThan(COMMENT_MAX_CHARS);
    expect(Buffer.byteLength(r.summary)).toBeLessThan(1_000_000);
  });
});

describe("the TestStaff portal post (teststaff-api-key)", () => {
  const KEY = `tsk_ab12cd34_${"s".repeat(43)}`;
  const posting = { ...inputs, "teststaff-api-key": KEY, "teststaff-url": "https://teststaff.test" };

  it("sends ingestBody with the key, the pull request's head, the run link and a per-suite idempotency key", async () => {
    const repo = new Repo();
    const r = await job(repo, { inputs: posting, runId: 555, attempt: 3, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.report.posted).toBe(true);
    expect(repo.ingested).toHaveLength(1);
    const { headers, body } = repo.ingested[0]!;
    expect(headers.get("authorization")).toBe(`Bearer ${KEY}`);
    expect(headers.get("idempotency-key")).toMatch(/^555-3-[0-9a-f]{16}$/);
    expect(body).toMatchObject({
      suite: "e2e",
      passed: 1,
      failed: 2,
      flaky: 1,
      commit_sha: "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
      run_url: "https://github.com/o/r/actions/runs/555",
    });
    expect((body["tests"] as { name: string; status: string }[]).map((t) => [t.name, t.status]).sort()).toEqual([
      ["cart › shows the total", "failed"],
      ["checkout › pays", "flaky"],
      ["orders › saves", "failed"],
      ["search › filters", "passed"],
    ]);
    // Never messages, stacks or groups.
    expect(JSON.stringify(body)).not.toContain("TypeError");
    expect(JSON.stringify(body)).not.toContain("order service");
    // The footers say what was sent; the key is nowhere in the comment, summary or log.
    expect(repo.on(7)[0]!.body).toContain("sent to your TestStaff portal");
    expect(r.summary).toContain("sent to your TestStaff portal");
    expect(r.infos.join("\n")).toContain("Sent the run to TestStaff (teststaff.test).");
    expect(r.infos).toContain("Fixed rules, no AI. The run's counts and test results were sent to your TestStaff portal.");
    expect(r.secrets).toEqual([KEY]);
    const everything = [repo.on(7)[0]!.body, r.summary, ...r.infos, ...r.warnings].join("\n");
    expect(everything).not.toContain(KEY);
    // GitHub never gets the TestStaff key, TestStaff never gets the GitHub token.
    for (const c of repo.calls) expect(c.auth).toBe(c.url.startsWith("https://teststaff.test/") ? `Bearer ${KEY}` : "Bearer ghs_test_token");
  });

  it("two suites of one job get two runs in the portal", async () => {
    const repo = new Repo();
    await job(repo, { inputs: posting, files: { "reports/r.json": ctrf(failingPr) } });
    await job(repo, { inputs: { ...posting, suite: "unit" }, files: { "reports/r.json": ctrf(failingPr) } });
    expect(new Set(repo.ingested.map((i) => i.headers.get("idempotency-key"))).size).toBe(2);
  });

  it("a refused key or TestStaff down: a warning, the old footer, the comment still posted, the step not failed", async () => {
    for (const answers of [[401], [503, 503]]) {
      const repo = new Repo();
      repo.ingestAnswers = [...answers];
      const r = await job(repo, { inputs: { ...posting, "fail-on": "new-groups" }, files: { "reports/r.json": ctrf(failingPr) } });
      expect(r.report.posted).toBe(false);
      expect(repo.ingested).toHaveLength(answers.length);
      expect(r.failed).toBeNull();
      expect(r.warnings.join("\n")).toContain(answers[0] === 401 ? "The TestStaff key was refused: check the repository secret." : "TestStaff answered 503.");
      expect(r.report.comment).toBe("created");
      expect(repo.on(7)[0]!.body).toContain("nothing was sent to TestStaff");
      expect(r.warnings.join("\n")).not.toContain(KEY);
    }
  });

  it("fail-on failures still decides the step when the post fails", async () => {
    const repo = new Repo();
    repo.ingestAnswers = [401];
    const r = await job(repo, { inputs: { ...posting, "fail-on": "failures" }, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.failed).toMatch(/2 test\(s\) failed/);
  });

  it("posts on pushes too, and without a pull request", async () => {
    const repo = new Repo();
    const r = await job(repo, { event: "push", inputs: posting, files: { "reports/r.json": ctrf(cleanPr) } });
    expect(r.report.posted).toBe(true);
    expect(repo.ingested[0]!.body).toMatchObject({ passed: 3, failed: 0, commit_sha: "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa" });
  });

  it("a key that is not a TestStaff key (or only spaces): a warning naming the input, nothing sent", async () => {
    for (const key of ["ghp_abcdefghijklmnopqrstuvwxyz0123456789", "   "]) {
      const repo = new Repo();
      const r = await job(repo, { inputs: { ...posting, "teststaff-api-key": key }, files: { "reports/r.json": ctrf(failingPr) } });
      expect(repo.ingested).toEqual([]);
      expect(r.failed).toBeNull();
      expect(repo.on(7)[0]!.body).toContain("nothing was sent to TestStaff");
      if (key.trim()) {
        expect(r.report.posted).toBe(false);
        expect(r.warnings.join("\n")).toContain('The input "teststaff-api-key" does not look like a TestStaff key');
        expect(r.warnings.join("\n")).not.toContain("ghp_abc");
      } else expect(r.report.posted).toBeNull();
    }
  });

  it("without a key, teststaff-url is not checked (the post is off)", async () => {
    const repo = new Repo();
    const r = await job(repo, { inputs: { ...inputs, "teststaff-url": "http://teststaff.test" }, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.failed).toBeNull();
    expect(r.report.posted).toBeNull();
  });

  it("an http teststaff-url is a setup error; nothing is read or sent", async () => {
    const repo = new Repo();
    const r = await job(repo, { inputs: { ...posting, "teststaff-url": "http://teststaff.test" }, files: { "reports/r.json": ctrf(failingPr) } });
    expect(r.failed).toBe('The input "teststaff-url" must be an https address.');
    expect(repo.calls).toEqual([]);
  });
});

describe("inputs, outputs and the exit", () => {
  it("fails only when fail-on says so", async () => {
    const repo = new Repo();
    expect((await job(repo, { inputs, files: { "reports/r.json": ctrf(failingPr) } })).failed).toBeNull();
    expect((await job(repo, { inputs: { ...inputs, "fail-on": "failures" }, files: { "reports/r.json": ctrf(failingPr) } })).failed).toBe("2 test(s) failed (fail-on: failures).");
    expect((await job(repo, { inputs: { ...inputs, "fail-on": "failures" }, files: { "reports/r.json": ctrf(cleanPr) } })).failed).toBeNull();
    // new-groups: not without history; yes with it.
    const nh = await job(repo, { inputs: { ...inputs, "fail-on": "new-groups" }, files: { "reports/r.json": ctrf(failingPr) } });
    expect(nh.failed).toBeNull();
    expect(nh.outputs["new-groups"]).toBe("");
    await pushes(repo, 2);
    expect((await job(repo, { inputs: { ...inputs, "fail-on": "new-groups" }, files: { "reports/r.json": ctrf(failingPr) } })).failed).toBe(
      "1 new failure group(s) (fail-on: new-groups).",
    );
  });

  it("a bad input fails the step and names it", async () => {
    const repo = new Repo();
    for (const [name, value] of [
      ["comment", "sometimes"],
      ["history-runs", "4"],
      ["history-runs", "51"],
      ["history-runs", "ten"],
      ["fail-on", "always"],
      ["attribution", "yes"],
      ["save-history", "maybe"],
    ] as const) {
      const r = await job(repo, { inputs: { ...inputs, [name]: value }, files: { "reports/r.json": ctrf(cleanPr) } });
      expect(r.failed).toContain(`"${name}"`);
    }
    expect((await job(repo, { inputs: { suite: "e2e" } })).failed).toContain('"reports" is required');
  });

  it("no report read: a warning and a note in the summary; fails only with fail-on: failures", async () => {
    const repo = new Repo();
    const r = await job(repo, { inputs: { reports: "missing/*.xml" } });
    expect(r.failed).toBeNull();
    expect(r.warnings.join("\n")).toContain("No test report could be read");
    expect(r.summary).toContain("No test report could be read");
    expect((await job(repo, { inputs: { reports: "missing/*.xml", "fail-on": "failures" } })).failed).toBe("No test report was read (fail-on: failures).");
  });

  it("outputs the counts and a report-json file; reads the fixtures of every format", async () => {
    const repo = new Repo();
    const r = await job(repo, { event: "push", inputs: { reports: `${FIXTURES}playwright/report-ci.json\n${FIXTURES}junit/*.xml`, suite: "fixtures" } });
    expect(Number(r.outputs["failed-tests"])).toBeGreaterThan(0);
    const json = JSON.parse(readFileSync(r.outputs["report-json"]!, "utf8")) as { tool: string; runs: unknown[] };
    expect(json.tool).toBe("TestStaff CI Failure Triage");
    expect(json.runs).toHaveLength(1);
  });

  it("report text in the log cannot act as a workflow command", async () => {
    const repo = new Repo();
    const r = await job(repo, { inputs, files: { "reports/r.json": ctrf([{ name: "::set-output name=x::pwned", status: "failed", message: "::add-mask::boom" }]) } });
    const start = r.infos.findIndex((l) => l.startsWith("::stop-commands::"));
    const token = r.infos[start]!.slice("::stop-commands::".length);
    const end = r.infos.indexOf(`::${token}::`);
    expect(start).toBeGreaterThanOrEqual(0);
    expect(end).toBeGreaterThan(start);
    const outside = [...r.infos.slice(0, start), ...r.infos.slice(end + 1)];
    expect(outside.join("\n")).not.toContain("pwned");
  });

  it("action.yml declares the inputs the code reads and the outputs it sets; versions agree", () => {
    const yml = readFileSync(new URL("../../action.yml", import.meta.url), "utf8");
    const section = (name: string) => [...(yml.split(new RegExp(`^${name}:\\s*$`, "m"))[1] ?? "").split(/^\S/m)[0]!.matchAll(/^ {2}([a-z-]+):/gm)].map((m) => m[1]);
    expect(section("inputs").sort()).toEqual([
      "attribution", "comment", "fail-on", "github-token", "history-runs", "reports", "save-history", "suite",
      "summary-api-key", "summary-base-url", "summary-dry-run", "summary-model", "summary-provider", "summary-test-names",
      "teststaff-api-key", "teststaff-url",
    ]);
    expect(section("outputs").sort()).toEqual(["failed-tests", "flaky-tests", "groups", "new-groups", "report-json"]);
    expect(yml).toMatch(/using: node24/);
    // GitHub Marketplace refuses a description of 125 characters or more.
    const description = yml.match(/^description: (.+)$/m)![1]!;
    expect(description.length).toBeLessThan(125);
    expect(yml).toMatch(/^name: CI Failure Triage$/m);
    expect(yml).toMatch(/main: dist\/index\.js/);
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(pkg.version).toBe(ACTION_VERSION);
    // The bundle takes Anthropic's SDK from the CLI's summary module: one exact version for both.
    const deps = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { dependencies: Record<string, string> }).dependencies;
    const cliDev = (JSON.parse(readFileSync(new URL("../../packages/cli/package.json", import.meta.url), "utf8")) as { devDependencies: Record<string, string> }).devDependencies;
    expect(deps["@anthropic-ai/sdk"]).toMatch(/^\d+\.\d+\.\d+$/);
    expect(deps["@anthropic-ai/sdk"]).toBe(cliDev["@anthropic-ai/sdk"]);
  });
});
