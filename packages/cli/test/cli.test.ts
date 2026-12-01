import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { analyze, exportJson, exportMarkdown, exportPrompt, ENGINE_VERSION, parseHistory } from "@teststaff/ci-failure-triage-core";
import { describe, expect, it } from "vitest";

import { ciCommit, ciRunId } from "../src/ci-env";
import { patternRegExp } from "../src/inputs";
import { CLI_VERSION } from "../src/main";
import { asPageFile, ctrfText, fx, makeZip, run, SCENARIOS, tempDir } from "./helpers";

const C1 = "1111111aaaaaaa";
const BOOM = "Error: the order service returned an unexpected payload while saving the cart";
const OTHER = "TypeError: Cannot read properties of undefined (reading 'total') while rendering the summary";

describe("arguments", () => {
  it("--help and --version exit 0", async () => {
    expect((await run(["--help"])).stdout).toContain("Usage: ci-failure-triage");
    const v = await run(["-v"]);
    expect(v).toEqual({ code: 0, stdout: `${CLI_VERSION} (engine ${ENGINE_VERSION})\n`, stderr: "" });
  });

  it("CLI_VERSION is the package version", () => {
    const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string };
    expect(CLI_VERSION).toBe(pkg.version);
  });

  const usage: string[][] = [
    [],
    ["--nope", "x.json"],
    ["--format", "html", "x.json"],
    ["--runs", "many", "x.json"],
    ["--fail-on", "sometimes", "x.json"],
    ["--fail-on", "new-groups", "x.json"],
    ["--history", "h.json", "--history-runs", "4", "x.json"],
    ["--history", "h.json", "--history-runs", "2.5", "x.json"],
    ["--history-runs", "10", "x.json"],
    ["--no-history-write", "x.json"],
    ["--prompt", "--format", "json", "x.json"],
    ["--prompt-test-names", "x.json"],
    ["--commit", "main", "x.json"],
    ["--run-id", "a b", "x.json"],
    ["--history", "same.json", "--out", "same.json", "x.json"],
  ];
  for (const argv of usage) {
    it(`exit 2: ${argv.join(" ") || "(no arguments)"}`, async () => {
      const r = await run(argv);
      expect(r.code).toBe(2);
      expect(r.stdout).toBe("");
      expect(r.stderr).toMatch(/^ci-failure-triage: /);
    });
  }
});

describe("output equals the page's exports for the same files", () => {
  for (const [name, files] of Object.entries(SCENARIOS)) {
    it(name, async () => {
      const paths = files.map(fx);
      const result = await analyze(paths.map(asPageFile));
      const md = await run(["--format", "markdown", ...paths]);
      expect(md.code).toBe(0);
      expect(md.stdout).toBe(exportMarkdown(result));
      expect((await run(["--format", "json", ...paths])).stdout).toBe(exportJson(result) + "\n");
      expect((await run(["--format", "markdown", "--no-attribution", ...paths])).stdout).toBe(exportMarkdown(result, { attribution: false }));
      expect((await run(["--format", "json", "--no-attribution", ...paths])).stdout).toBe(exportJson(result, { attribution: false }) + "\n");
      expect((await run(["--prompt", ...paths])).stdout).toBe(exportPrompt(result));
      expect((await run(["--prompt", "--prompt-test-names", ...paths])).stdout).toBe(exportPrompt(result, { includeTestNames: true }));
    });
  }
});

describe("inputs", () => {
  it("a directory: searched recursively for .json/.xml/.zip, node_modules and .git skipped, one run", async () => {
    const t = tempDir();
    try {
      mkdirSync(join(t.dir, "reports", "unit"), { recursive: true });
      mkdirSync(join(t.dir, "reports", "node_modules", "pkg"), { recursive: true });
      mkdirSync(join(t.dir, "reports", ".git"), { recursive: true });
      copyFileSync(fx("junit/jest-junit.xml"), join(t.dir, "reports", "unit", "jest.xml"));
      copyFileSync(fx("junit/pytest.xml"), join(t.dir, "reports", "pytest.xml"));
      copyFileSync(fx("ctrf/ctrf-v0.3.json"), join(t.dir, "reports", "node_modules", "pkg", "ctrf.json"));
      copyFileSync(fx("ctrf/ctrf-legacy.json"), join(t.dir, "reports", ".git", "ctrf.json"));
      writeFileSync(join(t.dir, "reports", "notes.txt"), "not a report");
      const r = await run(["--format", "json", "reports"], { cwd: t.dir });
      expect(r.code).toBe(0);
      const body = JSON.parse(r.stdout) as { runs: { label: string }[] };
      expect(body.runs.map((x) => x.label)).toEqual(["jest.xml + pytest.xml"]);
      // --runs auto: each report a run.
      const auto = JSON.parse((await run(["--format", "json", "--runs", "auto", "reports"], { cwd: t.dir })).stdout) as { runs: unknown[] };
      expect(auto.runs).toHaveLength(2);
    } finally {
      t.done();
    }
  });

  it("quoted patterns with ** and *, as a Windows shell passes them", async () => {
    const t = tempDir();
    try {
      mkdirSync(join(t.dir, "a", "b"), { recursive: true });
      copyFileSync(fx("junit/jest-junit.xml"), join(t.dir, "a", "b", "TEST-one.xml"));
      copyFileSync(fx("junit/pytest.xml"), join(t.dir, "a", "TEST-two.xml"));
      copyFileSync(fx("ctrf/ctrf-v0.3.json"), join(t.dir, "a", "ctrf.json"));
      const labels = async (pattern: string) => {
        const r = await run(["--format", "json", pattern], { cwd: t.dir });
        return r.code === 0 ? (JSON.parse(r.stdout) as { runs: { label: string }[] }).runs.map((x) => x.label) : r.code;
      };
      expect(await labels("a/**/TEST-*.xml")).toEqual(["TEST-one.xml + TEST-two.xml"]);
      expect(await labels("a\\*.xml")).toEqual(["TEST-two.xml"]);
      expect(await labels("a/*/*.xml")).toEqual(["TEST-one.xml"]);
      expect(await labels("**/*.json")).toEqual(["ctrf.json"]);
      expect(await labels("a/**/*.nothing")).toBe(2);
    } finally {
      t.done();
    }
  });

  it("dot folders and dot files are skipped unless the pattern names them; the history file is never read back", async () => {
    const t = tempDir();
    try {
      mkdirSync(join(t.dir, "r", ".cache"), { recursive: true });
      copyFileSync(fx("junit/jest-junit.xml"), join(t.dir, "r", "jest.xml"));
      copyFileSync(fx("junit/pytest.xml"), join(t.dir, "r", ".cache", "pytest.xml"));
      copyFileSync(fx("ctrf/ctrf-v0.3.json"), join(t.dir, "r", ".last-run.json"));
      const labels = async (argv: string[]) => (JSON.parse((await run(["--format", "json", ...argv], { cwd: t.dir })).stdout) as { runs: { label: string }[] }).runs.map((x) => x.label);
      expect(await labels(["r"])).toEqual(["jest.xml"]);
      expect(await labels(["r/**/*.xml"])).toEqual(["jest.xml"]);
      expect(await labels(["r/.cache/*.xml"])).toEqual(["pytest.xml"]);
      // The history file sits inside the folder read: it is not taken for a report.
      const first = await run(["--history", "r/h.json", "--run-id", "1-1", "r"], { cwd: t.dir });
      const second = await run(["--history", "r/h.json", "--run-id", "2-1", "r"], { cwd: t.dir });
      expect([first.code, second.code]).toEqual([0, 0]);
      expect(second.stderr).toBe("");
    } finally {
      t.done();
    }
  });

  it("a pattern without ** does not walk deeper than it names", async () => {
    const t = tempDir();
    try {
      mkdirSync(join(t.dir, "deep", "deeper"), { recursive: true });
      copyFileSync(fx("junit/jest-junit.xml"), join(t.dir, "top.xml"));
      copyFileSync(fx("junit/pytest.xml"), join(t.dir, "deep", "deeper", "TEST-x.xml"));
      const r = await run(["--format", "json", "*.xml"], { cwd: t.dir });
      expect((JSON.parse(r.stdout) as { runs: { label: string }[] }).runs.map((x) => x.label)).toEqual(["top.xml"]);
    } finally {
      t.done();
    }
  });

  it("pattern segments: * and ? stay inside a segment, ** spans any", () => {
    const re = patternRegExp(["**", "TEST-?.xml"], false);
    expect(re.test("TEST-1.xml")).toBe(true);
    expect(re.test("x/y/TEST-2.xml")).toBe(true);
    expect(re.test("x/TEST-12.xml")).toBe(false);
    expect(patternRegExp(["*.xml"], false).test("x/a.xml")).toBe(false);
    expect(patternRegExp(["a.b"], false).test("axb")).toBe(false);
  });

  it("a zip of reports", async () => {
    const t = tempDir();
    try {
      const zip = makeZip([
        { name: "reports/jest.xml", data: new Uint8Array(readFileSync(fx("junit/jest-junit.xml"))) },
        { name: "reports/ctrf.json", data: new Uint8Array(readFileSync(fx("ctrf/ctrf-v0.3.json"))) },
      ]);
      writeFileSync(join(t.dir, "artifacts.zip"), zip);
      const r = await run(["--format", "json", "artifacts.zip"], { cwd: t.dir });
      expect(r.code).toBe(0);
      expect((JSON.parse(r.stdout) as { runs: { label: string }[] }).runs.map((x) => x.label).sort()).toEqual([
        "artifacts.zip/reports/ctrf.json",
        "artifacts.zip/reports/jest.xml",
      ]);
    } finally {
      t.done();
    }
  });

  it("exit 2 when nothing can be read; a missing path warns", async () => {
    const t = tempDir();
    try {
      writeFileSync(join(t.dir, "notes.json"), "not json at all");
      const r = await run(["notes.json"], { cwd: t.dir });
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("warning: notes.json:");
      const missing = await run(["missing.xml"], { cwd: t.dir });
      expect(missing.code).toBe(2);
      expect(missing.stderr).toContain("warning: no report found at missing.xml");
      const some = await run([fx("junit/pytest.xml"), "missing.xml"], { cwd: t.dir });
      expect(some.code).toBe(0);
    } finally {
      t.done();
    }
  });
});

describe("text output and exit codes", () => {
  it("summary line, groups, flaky tests and the footer", async () => {
    const r = await run([fx("playwright/report-shard1.json"), fx("playwright/report-shard2.json")]);
    expect(r.code).toBe(0);
    const lines = r.stdout.split("\n");
    expect(lines[0]).toMatch(/^CI Failure Triage · 1 run · \d+ tests · \d+ failed in \d+ groups/);
    expect(r.stdout).toMatch(/\n {2}1 {2}\S/);
    expect(r.stdout.trimEnd().endsWith("Fixed rules, no AI. Nothing left this machine.")).toBe(true);
  });

  it("control characters in a report never reach the terminal", async () => {
    const t = tempDir();
    try {
      const evil = "pays \u001b]0;pwned\u0007 with \u001b[31mred\u001b[0m\r\u009b2J";
      writeFileSync(join(t.dir, "r.json"), ctrfText([{ name: evil, status: "failed", message: `${BOOM} ${evil}` }, { name: `${evil} 2`, status: "passed", flaky: true }]));
      const r = await run(["r.json"], { cwd: t.dir });
      // eslint-disable-next-line no-control-regex
      expect(r.stdout).not.toMatch(/[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
    } finally {
      t.done();
    }
  });

  it("--fail-on failures: 1 with a failed test, 0 without; --out writes the file", async () => {
    const t = tempDir();
    try {
      writeFileSync(join(t.dir, "red.json"), ctrfText([{ name: "a", status: "failed", message: BOOM }]));
      writeFileSync(join(t.dir, "green.json"), ctrfText([{ name: "a", status: "passed" }]));
      expect((await run(["--fail-on", "failures", "red.json"], { cwd: t.dir })).code).toBe(1);
      expect((await run(["red.json"], { cwd: t.dir })).code).toBe(0);
      expect((await run(["--fail-on", "failures", "green.json"], { cwd: t.dir })).code).toBe(0);
      const out = await run(["--fail-on", "failures", "--format", "markdown", "--out", "out/report.md", "red.json"], { cwd: t.dir });
      expect(out.code).toBe(1);
      expect(out.stdout).toBe("");
      expect(readFileSync(join(t.dir, "out", "report.md"), "utf8")).toContain("# CI failure triage");
    } finally {
      t.done();
    }
  });
});

describe("history file", () => {
  it("round trip: compares, appends, holds hashes only; --no-history-write leaves it", async () => {
    const t = tempDir();
    try {
      const red = ctrfText([
        { name: "checkout pays with a saved card", status: "failed", message: BOOM },
        { name: "search filters by price", status: "passed", flaky: true, message: OTHER },
      ]);
      writeFileSync(join(t.dir, "r1.json"), red);
      const first = await run(["--history", "h.json", "--suite", "e2e", "--run-id", "1-1", "--commit", C1, "r1.json"], { cwd: t.dir });
      expect(first.code).toBe(0);
      expect(first.stdout).toContain("No history yet: this run starts it");
      const text = readFileSync(join(t.dir, "h.json"), "utf8");
      for (const word of ["checkout", "search", "order service", "x.spec.ts", "r1.json"]) expect(text).not.toContain(word);
      const h1 = parseHistory(text).history!;
      expect(h1.suite).toBe("e2e");
      expect(h1.runs.map((r) => [r.id, r.commit])).toEqual([["1-1", C1]]);

      // A second CI run of the same commit (from the environment); the suite comes from the file.
      writeFileSync(join(t.dir, "r2.json"), ctrfText([{ name: "checkout pays with a saved card", status: "passed" }, { name: "search filters by price", status: "passed" }]));
      const env = { GITHUB_RUN_ID: "2", GITHUB_RUN_ATTEMPT: "1", GITHUB_SHA: C1 };
      const second = await run(["--history", "h.json", "r2.json"], { cwd: t.dir, env });
      expect(second.code).toBe(0);
      expect(second.stdout).toContain("Compared with the last 1 run (small sample)");
      expect(second.stdout).toContain("checkout pays with a saved card");
      expect(second.stdout).toMatch(/search filters by price +1 of 2 runs {2}⬒□/);
      const h2 = parseHistory(readFileSync(join(t.dir, "h.json"), "utf8")).history!;
      expect(h2.runs.map((r) => r.id)).toEqual(["1-1", "2-1"]);

      const dry = await run(["--history", "h.json", "--no-history-write", "--run-id", "3-1", "r2.json"], { cwd: t.dir });
      expect(dry.code).toBe(0);
      expect(parseHistory(readFileSync(join(t.dir, "h.json"), "utf8")).history!.runs).toHaveLength(2);
    } finally {
      t.done();
    }
  });

  it("commit in the history: --commit, else the CI's, else the report's", async () => {
    const t = tempDir();
    try {
      const C2 = "2222222bbbbbbb";
      const C3 = "3333333ccccccc";
      writeFileSync(join(t.dir, "a.json"), ctrfText([{ name: "a", status: "passed" }], { commit: C1 }));
      await run(["--history", "h.json", "--run-id", "1-1", "a.json"], { cwd: t.dir });
      await run(["--history", "h.json", "--run-id", "2-1", "a.json"], { cwd: t.dir, env: { CI_COMMIT_SHA: C2 } });
      await run(["--history", "h.json", "--run-id", "3-1", "--commit", C3, "a.json"], { cwd: t.dir, env: { CI_COMMIT_SHA: C2 } });
      expect(parseHistory(readFileSync(join(t.dir, "h.json"), "utf8")).history!.runs.map((r) => r.commit)).toEqual([C1, C2, C3]);
    } finally {
      t.done();
    }
  });

  it("--fail-on new-groups: not without history, 1 when a new group appears", async () => {
    const t = tempDir();
    try {
      writeFileSync(join(t.dir, "a.json"), ctrfText([{ name: "a", status: "failed", message: BOOM }]));
      writeFileSync(join(t.dir, "b.json"), ctrfText([{ name: "a", status: "failed", message: BOOM }, { name: "b", status: "failed", message: OTHER }]));
      const first = await run(["--history", "h.json", "--fail-on", "new-groups", "--run-id", "1-1", "a.json"], { cwd: t.dir });
      expect(first.code).toBe(0);
      expect(first.stderr).toContain("cannot be told");
      expect((await run(["--history", "h.json", "--fail-on", "new-groups", "--run-id", "2-1", "a.json"], { cwd: t.dir })).code).toBe(0);
      const third = await run(["--history", "h.json", "--fail-on", "new-groups", "--run-id", "3-1", "b.json"], { cwd: t.dir });
      expect(third.code).toBe(1);
      expect(third.stdout).toContain("1 new group");
    } finally {
      t.done();
    }
  });

  it("a malformed history or another suite's: exit 2 and the file is left as it was", async () => {
    const t = tempDir();
    try {
      writeFileSync(join(t.dir, "a.json"), ctrfText([{ name: "a", status: "passed" }]));
      writeFileSync(join(t.dir, "h.json"), "{ not history");
      const bad = await run(["--history", "h.json", "a.json"], { cwd: t.dir });
      expect(bad.code).toBe(2);
      expect(bad.stderr).toContain("is not a CI Failure Triage history file");
      expect(readFileSync(join(t.dir, "h.json"), "utf8")).toBe("{ not history");
      expect((await run(["--history", "e2e.json", "--suite", "e2e", "a.json"], { cwd: t.dir })).code).toBe(0);
      const other = await run(["--history", "e2e.json", "--suite", "unit", "a.json"], { cwd: t.dir });
      expect(other.code).toBe(2);
      expect(other.stderr).toContain('belongs to the suite "e2e"');
    } finally {
      t.done();
    }
  });
});

describe("CI variables", () => {
  it("commit: the pull request's head from the event file, else the first variable set", () => {
    const t = tempDir();
    try {
      const event = join(t.dir, "event.json");
      writeFileSync(event, JSON.stringify({ pull_request: { head: { sha: "ABCDEF1234567" } } }));
      expect(ciCommit({ GITHUB_EVENT_NAME: "pull_request", GITHUB_EVENT_PATH: event, GITHUB_SHA: C1 })).toBe("abcdef1234567");
      expect(ciCommit({ GITHUB_EVENT_NAME: "push", GITHUB_EVENT_PATH: event, GITHUB_SHA: C1 })).toBe(C1);
      expect(ciCommit({ CI_COMMIT_SHA: C1 })).toBe(C1);
      expect(ciCommit({ GITHUB_SHA: "not-a-sha" })).toBeNull();
      expect(ciCommit({})).toBeNull();
    } finally {
      t.done();
    }
  });

  it("run id: GitHub's run id and attempt, else other systems'", () => {
    expect(ciRunId({ GITHUB_RUN_ID: "123", GITHUB_RUN_ATTEMPT: "2" })).toBe("123-2");
    expect(ciRunId({ GITHUB_RUN_ID: "123" })).toBe("123");
    expect(ciRunId({ CI_JOB_ID: "77" })).toBe("77");
    expect(ciRunId({ BUILD_TAG: "jenkins job/1" })).toBeNull();
    expect(ciRunId({})).toBeNull();
  });
});
