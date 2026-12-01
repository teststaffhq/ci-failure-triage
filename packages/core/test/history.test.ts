import { describe, expect, it } from "vitest";

import {
  analyze,
  appendHistory,
  cleanSuite,
  compareWithHistory,
  emptyHistory,
  FINGERPRINT_VERSION,
  HISTORY_SCHEMA,
  historyEntry,
  parseHistory,
  serializeHistory,
  type History,
  type HistoryRun,
  type Result,
} from "../src/index";
import { ctrf, fixture, SCENARIOS, T0, type SynthTest } from "./helpers";

const C1 = "1111111aaaaaaa";
const C2 = "2222222bbbbbbb";
const BOOM = "Error: the order service returned an unexpected payload while saving the cart";
const OTHER = "TypeError: Cannot read properties of undefined (reading 'total') while rendering the summary";

async function one(tests: SynthTest[], opts: { commit?: string; start?: number } = {}): Promise<Result> {
  return analyze([ctrf("run.json", tests, opts)], { runs: "single" });
}

function hist(runs: HistoryRun[], version = FINGERPRINT_VERSION): History {
  return { ...emptyHistory("e2e"), fingerprintVersion: version, runs };
}

function run(id: string, tests: Record<string, "P" | "F" | "R" | "S">, groups: string[] = [], commit: string | null = null): HistoryRun {
  return { id, commit, at: null, tests, groups };
}

describe("runs: single", () => {
  it("reads every report as one run; the same test twice is two attempts", async () => {
    const a = ctrf("a.xml.json", [{ name: "x", status: "failed", message: BOOM }], { start: T0 });
    const b = ctrf("b.xml.json", [
      { name: "x", status: "passed" },
      { name: "y", status: "passed" },
    ]);
    const auto = await analyze([a, b]);
    expect(auto.runs).toHaveLength(2);
    const single = await analyze([a, b], { runs: "single" });
    expect(single.runs).toHaveLength(1);
    expect(single.runs[0]!.files.sort()).toEqual(["a.xml.json", "b.xml.json"]);
    expect(single.tests.map((t) => [t.name, t.status])).toEqual([
      ["x", "flaky"],
      ["y", "passed"],
    ]);
  });

  it("orders one job's reports by time, so a re-run's later pass is the test's last word", async () => {
    const first = ctrf("results.json", [{ name: "x", status: "failed", message: BOOM }], { start: T0 });
    const rerun = ctrf("results-rerun.json", [{ name: "x", status: "passed" }], { start: T0 + 300_000 });
    for (const files of [
      [first, rerun],
      [rerun, first],
    ]) {
      const r = await analyze(files, { runs: "single" });
      expect(r.tests.map((t) => t.status)).toEqual(["flaky"]);
    }
  });

  it("is the page's behaviour by default", async () => {
    const files = SCENARIOS["mochawesome-two-runs"]!.map((f) => fixture(f));
    expect((await analyze(files)).runs).toHaveLength(2);
    expect((await analyze(files, { runs: "auto" })).runs).toHaveLength(2);
  });
});

describe("commit option", () => {
  it("overrides the reports' commit; an invalid value is ignored", async () => {
    const f = ctrf("r.json", [{ name: "x", status: "passed" }], { commit: C1 });
    expect((await analyze([f])).runs[0]!.commit).toBe(C1);
    expect((await analyze([f], { commit: C2.toUpperCase() })).runs[0]!.commit).toBe(C2);
    expect((await analyze([f], { commit: "main" })).runs[0]!.commit).toBe(C1);
  });
});

describe("cause fingerprints", () => {
  it("every cluster lists its members' fingerprints, sorted, 14 hex digits", async () => {
    for (const files of Object.values(SCENARIOS)) {
      const r = await analyze(files.map((f) => fixture(f)));
      for (const c of r.clusters) {
        expect(c.fingerprints.length).toBeGreaterThan(0);
        expect(c.fingerprints).toEqual([...c.fingerprints].sort());
        for (const f of c.fingerprints) expect(f).toMatch(/^[0-9a-f]{14}$/);
      }
    }
  });

  it("a run's failed causes are its clusters' fingerprints (single run)", async () => {
    for (const files of Object.values(SCENARIOS)) {
      const r = await analyze(
        files.map((f) => fixture(f)),
        { runs: "single" },
      );
      const fromClusters = [...new Set(r.clusters.flatMap((c) => c.fingerprints))].sort();
      expect(historyEntry(r).groups).toEqual(fromClusters);
    }
  });

  // Pinned: a change here means masks, templates, the tier-A key or the hash changed. Bump FINGERPRINT_VERSION (old
  // histories then stop being compared) and update these values in the same change.
  it("are pinned for the fixtures (FINGERPRINT_VERSION 1)", async () => {
    expect(FINGERPRINT_VERSION).toBe(1);
    const pinned: Record<string, string[]> = {};
    for (const [name, files] of Object.entries(SCENARIOS)) {
      const r = await analyze(files.map((f) => fixture(f)));
      pinned[name] = [...new Set(r.clusters.flatMap((c) => c.fingerprints))].sort();
    }
    expect(pinned).toEqual(PINNED);
  });
});

describe("history entry and file", () => {
  it("records statuses as letters, the commit, the id and the time", async () => {
    const r = await one(
      [
        { name: "a", status: "passed" },
        { name: "b", status: "failed", message: BOOM },
        { name: "c", status: "passed", flaky: true, message: OTHER },
        { name: "d", status: "skipped" },
      ],
      { commit: C1 },
    );
    const e = historyEntry(r, { id: "123-1", at: T0 });
    const byName = Object.fromEntries(r.tests.map((t) => [t.name, e.tests[t.key]]));
    expect(byName).toEqual({ a: "P", b: "F", c: "R", d: "S" });
    expect(e.id).toBe("123-1");
    expect(e.commit).toBe(C1);
    expect(e.at).toBe(new Date(T0).toISOString());
    expect(e.groups).toHaveLength(2);
    expect(historyEntry(r, { commit: C2 }).commit).toBe(C2);
    // A bad id falls back to the engine's run id.
    expect(historyEntry(r, { id: "has space" }).id).toBe(r.runs[0]!.id);
  });

  it("an odd report timestamp (micro- or nanoseconds) never breaks the file", async () => {
    for (const start of [T0 * 1000, T0 * 1_000_000]) {
      const r = await one([{ name: "a", status: "passed" }], { start });
      const e = historyEntry(r, { id: "1-1", at: T0 });
      expect(e.at === null || /^\d{4}-/.test(e.at)).toBe(true);
      expect(parseHistory(serializeHistory(appendHistory(emptyHistory("e2e"), e))).droppedRuns).toBe(0);
    }
  });

  it("the report's own start wins over the job's", async () => {
    const r = await one([{ name: "a", status: "passed" }], { start: T0 });
    expect(historyEntry(r, { at: T0 + 1000 }).at).toBe(new Date(T0).toISOString());
  });

  it("holds hashes only: no name, message, file or path from any fixture", async () => {
    let h = emptyHistory("e2e");
    const names = new Set<string>();
    let i = 0;
    for (const files of Object.values(SCENARIOS)) {
      const r = await analyze(
        files.map((f) => fixture(f)),
        { runs: "single", commit: C1 },
      );
      for (const t of r.tests) {
        names.add(t.name);
        if (t.file) names.add(t.file);
        for (const a of t.attempts) names.add(a.firstLine);
      }
      h = appendHistory(h, historyEntry(r, { id: `run-${++i}`, at: T0 }));
    }
    const text = serializeHistory(h);
    const allowed = (s: string) =>
      s === HISTORY_SCHEMA ||
      s === "e2e" ||
      /^run-\d+$/.test(s) ||
      s === C1 ||
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(s) ||
      /^t[0-9a-f]{14}$/.test(s) ||
      /^[0-9a-f]{14}$/.test(s) ||
      /^[PFRS]$/.test(s);
    const strings: string[] = [];
    JSON.parse(text, function (key, value) {
      if (key && !/^\d+$/.test(key)) strings.push(key);
      if (typeof value === "string") strings.push(value);
      return value;
    });
    const fieldNames = new Set(["schema", "fingerprintVersion", "suite", "runs", "id", "commit", "at", "tests", "groups"]);
    expect(strings.filter((s) => !fieldNames.has(s) && !allowed(s))).toEqual([]);
    for (const n of names) if (n.length > 3) expect(text.includes(n), n).toBe(false);
    expect(h.runs).toHaveLength(Object.keys(SCENARIOS).length);
  });

  it("round-trips through parseHistory", async () => {
    const r = await one([{ name: "b", status: "failed", message: BOOM }], { commit: C1 });
    const h = appendHistory(emptyHistory("e2e"), historyEntry(r, { id: "1-1", at: T0 }));
    expect(parseHistory(serializeHistory(h))).toEqual({ history: h, problem: null, droppedRuns: 0 });
  });

  it("refuses anything that is not a hash, a letter, a commit, an id or a time", () => {
    const ok = hist([run("1-1", { t0123456789abcd: "P" }, ["0123456789abcd"], C1)]);
    expect(parseHistory(serializeHistory(ok)).problem).toBeNull();
    const badHeader: unknown[] = [
      { ...ok, schema: "ci-failure-triage-history/2" },
      { ...ok, suite: "has space" },
      { ...ok, fingerprintVersion: "1" },
      { ...ok, runs: {} },
    ];
    for (const b of badHeader) expect(parseHistory(JSON.stringify(b)).problem, JSON.stringify(b)).not.toBeNull();
    // A bad run is dropped; the good ones still count.
    const badRuns: HistoryRun[] = [
      run("1-1", { "checkout pays": "P" }),
      run("1-1", { t0123456789abcd: "passed" as "P" }),
      run("1-1", {}, ["[click](https://example.test)"]),
      run("1 1", {}),
      { ...run("1-1", {}), commit: "main" },
      { ...run("1-1", {}), at: "yesterday" },
      { ...run("1-1", {}), groups: "x" as unknown as string[] },
    ];
    for (const b of badRuns) {
      const parsed = parseHistory(JSON.stringify(hist([b, ok.runs[0]!])));
      expect(parsed.problem, JSON.stringify(b)).toBeNull();
      expect(parsed.droppedRuns, JSON.stringify(b)).toBe(1);
      expect(parsed.history!.runs).toEqual(ok.runs);
    }
    const proto = parseHistory(serializeHistory(ok).replace('"tests":{', '"tests":{"__proto__":"P",'));
    expect(proto.droppedRuns).toBe(1);
    expect(proto.history!.runs).toEqual([]);
    expect(parseHistory("{").problem).toBe("malformed");
    expect(parseHistory("[]").problem).toBe("malformed");
    expect(parseHistory(JSON.stringify({ ...ok, schema: "x" })).problem).toBe("unsupported-schema");
  });

  it("appends: newest last, same id replaced, at most maxRuns, under maxBytes", () => {
    let h = emptyHistory("e2e");
    for (let i = 1; i <= 60; i++) h = appendHistory(h, run(`${i}-1`, { t0123456789abcd: "P" }));
    expect(h.runs).toHaveLength(50);
    expect(h.runs[0]!.id).toBe("11-1");
    expect(h.runs[49]!.id).toBe("60-1");
    h = appendHistory(h, run("60-1", { t0123456789abcd: "F" }));
    expect(h.runs).toHaveLength(50);
    expect(h.runs[49]!.tests["t0123456789abcd"]).toBe("F");
    const small = appendHistory(h, run("61-1", { t0123456789abcd: "P" }), { maxBytes: 400 });
    expect(serializeHistory(small).length).toBeLessThanOrEqual(400);
    expect(small.runs.at(-1)!.id).toBe("61-1");
    expect(appendHistory(h, run("62-1", {}), { maxRuns: 5 }).runs.map((r) => r.id)).toEqual(["57-1", "58-1", "59-1", "60-1", "62-1"]);
  });

  it("starts again after a fingerprint version change", () => {
    const old = hist([run("1-1", { t0123456789abcd: "P" }, ["0123456789abcd"])], FINGERPRINT_VERSION + 1);
    const h = appendHistory(old, run("2-1", {}));
    expect(h.fingerprintVersion).toBe(FINGERPRINT_VERSION);
    expect(h.runs.map((r) => r.id)).toEqual(["2-1"]);
  });

  it("cleanSuite keeps [A-Za-z0-9._-], 1–64 characters", () => {
    expect(cleanSuite("e2e (chromium) / main")).toBe("e2e-chromium-main");
    expect(cleanSuite("<img src=x>")).toBe("img-src-x");
    expect(cleanSuite("@@@")).toBe("tests");
    expect(cleanSuite("")).toBe("tests");
    expect(cleanSuite("a".repeat(100))).toHaveLength(64);
    // Cleaning a cleaned name changes nothing, even when the cut ends on a dash.
    for (const s of ["a".repeat(63) + " b", "x".repeat(64) + "-y", "-.-a b-"]) expect(cleanSuite(cleanSuite(s))).toBe(cleanSuite(s));
    expect(cleanSuite("a".repeat(63) + " b")).toBe("a".repeat(63));
  });
});

describe("compareWithHistory", () => {
  const tests: SynthTest[] = [
    { name: "a", status: "failed", message: BOOM },
    { name: "b", status: "failed", message: OTHER },
    { name: "c", status: "passed" },
  ];

  it("no history: new is unknown, the result says why", async () => {
    const r = await one(tests);
    const c = compareWithHistory(r, emptyHistory("e2e"));
    expect(c.newUnknownReason).toBe("empty");
    expect(c.clusters.map((x) => x.status)).toEqual(["unknown", "unknown"]);
    expect(c.newGroups).toBe(0);
    expect(c.smallSample).toBe(true);
  });

  it("another fingerprint version: new is unknown", async () => {
    const r = await one(tests);
    const c = compareWithHistory(r, hist([run("1-1", {})], FINGERPRINT_VERSION + 1));
    expect(c.newUnknownReason).toBe("fingerprint-version");
    expect(c.clusters.every((x) => x.status === "unknown")).toBe(true);
  });

  it("new when no fingerprint failed in the window; seen with its runs and first appearance", async () => {
    const r = await one(tests);
    const boom = r.clusters.find((c) => c.title.startsWith("Error: the order"))!;
    const runs = Array.from({ length: 10 }, (_, i) => run(`${i}-1`, {}, i === 3 || i === 7 ? boom.fingerprints : []));
    const c = compareWithHistory(r, hist(runs));
    expect(c.newUnknownReason).toBeNull();
    const byId = new Map(c.clusters.map((x) => [x.clusterId, x]));
    expect(byId.get(boom.id)).toEqual({ clusterId: boom.id, status: "seen", failedRuns: 2, firstSeenRunsAgo: 7 });
    const other = r.clusters.find((x) => x !== boom)!;
    expect(byId.get(other.id)).toEqual({ clusterId: other.id, status: "new", failedRuns: 0, firstSeenRunsAgo: null });
    expect(c.newGroups).toBe(1);
    expect(c.comparedRuns).toBe(10);
    expect(c.smallSample).toBe(false);
    // Outside the window, it is new again.
    expect(compareWithHistory(r, hist(runs), { window: 2 }).clusters.find((x) => x.clusterId === boom.id)!.status).toBe("new");
  });

  it("flaky: passed on a retry in the window or now, with the strip and the rate", async () => {
    const r = await one(tests, { commit: C1 });
    const key = (n: string) => r.tests.find((t) => t.name === n)!.key;
    const runs = [run("1-1", { [key("c")]: "R" }), run("2-1", { [key("c")]: "P" }), run("3-1", {}), run("4-1", { [key("c")]: "S" })];
    const c = compareWithHistory(r, hist(runs));
    expect(c.flaky).toEqual([
      { key: key("c"), name: "c", file: "tests/x.spec.ts", labels: ["retry"], flakyRuns: 1, ranRuns: 3, rate: 1 / 3, commit: null, strip: ["R", "P", null, "S", "P"] },
    ]);
  });

  it("flaky: failed and passed on one commit; a pass then a failure on later commits is not flaky", async () => {
    const r = await one(tests, { commit: C1 });
    const key = (n: string) => r.tests.find((t) => t.name === n)!.key;
    const runs = [run("1-1", { [key("a")]: "P" }, [], C1), run("2-1", { [key("b")]: "P" }, [], C2)];
    const c = compareWithHistory(r, hist(runs));
    expect(c.flaky.map((f) => [f.name, f.labels, f.flakyRuns, f.ranRuns, f.commit])).toEqual([["a", ["same-commit"], 1, 2, C1]]);
  });

  it("the commit option sets the current run's commit, as historyEntry's does", async () => {
    const r = await one(tests);
    const key = r.tests.find((t) => t.name === "a")!.key;
    const h = hist([run("1-1", { [key]: "P" }, [], C1)]);
    expect(compareWithHistory(r, h).flaky).toEqual([]);
    expect(compareWithHistory(r, h, { commit: C1 }).flaky.map((f) => f.labels)).toEqual([["same-commit"]]);
  });

  it("leaves out the current run when it was saved before", async () => {
    const r = await one(tests);
    const e = historyEntry(r, { id: "9-1" });
    const h = appendHistory(emptyHistory("e2e"), e);
    expect(compareWithHistory(r, h).clusters.every((x) => x.status === "seen")).toBe(true);
    expect(compareWithHistory(r, h, { excludeId: "9-1" }).newUnknownReason).toBe("empty");
  });

  it("only the latest run's clusters and tests are compared", async () => {
    const older = ctrf("old.json", [{ name: "z", status: "failed", message: OTHER }], { start: T0 });
    const newer = ctrf("new.json", [{ name: "a", status: "failed", message: BOOM }], { start: T0 + 1000 });
    const r = await analyze([older, newer]);
    const c = compareWithHistory(r, hist([run("1-1", {})]));
    expect(c.clusters).toHaveLength(1);
    expect(r.clusters.find((x) => x.id === c.clusters[0]!.clusterId)!.title).toBe(BOOM);
  });
});

// Generated from the fixtures with FINGERPRINT_VERSION 1.
const PINNED: Record<string, string[]> = {
  "playwright-shards": ["0ebdacfd686382", "0f3f0ea10d162d", "1429e19e4d9abb", "17b51a907461ba"],
  "playwright-broken": [],
  "playwright-mixed": [],
  "playwright-ci-color-and-nocolor": ["17b51a907461ba"],
  "playwright-three-runs": ["0ebdacfd686382", "0f3f0ea10d162d", "1429e19e4d9abb", "17b51a907461ba"],
  "playwright-junit-shards": ["0ebdacfd686382", "1429e19e4d9abb", "17b51a907461ba"],
  "playwright-junit-broken": [],
  "mochawesome-single": ["126856fc45e474", "1c654366d05abd"],
  "mochawesome-two-runs": ["126856fc45e474", "1c654366d05abd"],
  "mochawesome-merged": ["126856fc45e474", "1c654366d05abd"],
  "junit-surefire-reruns": ["0d689209bf9300", "1da47048c42b57"],
  "junit-jest": ["0c9b8b784243f5", "17b51a907461ba"],
  "junit-pytest": ["01b9a3229f47d8", "05431503bb57b3", "0f3a73b4b6e30e", "19e207ec5f56cb"],
  "junit-duplicate-testcases": ["0919a3464a76a4", "1411acd6a2dc7c", "1abe9dcbd39df3"],
  "ctrf-v0.3": ["04ec5b0137da50", "1637caf0a8284d"],
  "ctrf-legacy": ["0f1da30a9773aa", "1c47f9de96a423"],
};
