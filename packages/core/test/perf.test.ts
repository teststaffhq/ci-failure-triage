import { describe, expect, it } from "vitest";

import { analyze, compareWithHistory, emptyHistory, historyEntry, type HistoryRun, type HistoryStatus } from "../src/index";

/**
 * A generated 10,000-test report within a fixed time (2 s in CI).
 * And the history comparison of such a run with 50 runs (1 s). The measured value is printed. It runs alone
 * (`pnpm test:perf`, its own CI step), not in `pnpm test`: next to other suites the wall clock measures contention.
 */

const MESSAGES = [
  (i: number) => `Error: expect(received).toBe(expected) // Object.is equality\n\nExpected: ${i}\nReceived: ${i + 1}`,
  (i: number) => `Error: expect(locator).toBeVisible() failed\n\nLocator: getByTestId('row-${i}')\nExpected: visible\nTimeout: 5000ms\nError: element(s) not found`,
  (i: number) => `Test timeout of 30000ms exceeded while running "beforeEach" hook number ${i}.`,
  (i: number) => `Error: page.goto: net::ERR_CONNECTION_REFUSED at http://localhost:${3000 + (i % 50)}/orders/${i}`,
  (i: number) => `TypeError: Cannot read properties of undefined (reading 'field${i % 40}')`,
  (i: number) => `Error: order ${i} was not saved: request ${i * 13} returned status ${500 + (i % 4)}`,
];

function bigReport(tests: number) {
  const files = 100;
  const per = tests / files;
  const suites = Array.from({ length: files }, (_, f) => ({
    title: `area${f}.spec.ts`,
    file: `area${f}.spec.ts`,
    line: 0,
    column: 0,
    specs: Array.from({ length: per }, (_, s) => {
      const i = f * per + s;
      const failing = i % 10 === 0;
      const flaky = i % 50 === 7;
      const err = (k: number) => ({
        message: MESSAGES[i % MESSAGES.length]!(i + k),
        stack: `${MESSAGES[i % MESSAGES.length]!(i + k).split("\n")[0]}\n    at /work/app/tests/area${f}.spec.ts:${s + 3}:11\n    at /work/app/node_modules/@playwright/test/lib/x.js:1:1`,
        location: { file: `/work/app/tests/area${f}.spec.ts`, line: s + 3, column: 11 },
      });
      const results = failing
        ? [0, 1].map((retry) => ({ retry, status: "failed", duration: 100, error: err(retry), errors: [err(retry)] }))
        : flaky
          ? [
              { retry: 0, status: "failed", duration: 100, error: err(0), errors: [err(0)] },
              { retry: 1, status: "passed", duration: 90, errors: [] },
            ]
          : [{ retry: 0, status: "passed", duration: 50, errors: [] }];
      return {
        title: `does thing ${i}`,
        ok: !failing,
        file: `area${f}.spec.ts`,
        line: s + 3,
        column: 1,
        tests: [{ projectName: "chromium", expectedStatus: "passed", status: failing ? "unexpected" : flaky ? "flaky" : "expected", results }],
      };
    }),
  }));
  return JSON.stringify({
    config: { version: "1.65.0", rootDir: "/work/app/tests", shard: null, metadata: {} },
    suites,
    errors: [],
    stats: { startTime: "2026-11-30T10:00:00.000Z", duration: 600000, expected: 0, unexpected: 0, flaky: 0, skipped: 0 },
  });
}

describe("performance", () => {
  it("analyzes a 10,000-test report within 2 s", async () => {
    const data = new TextEncoder().encode(bigReport(10_000));
    const start = performance.now();
    const r = await analyze([{ name: "big.json", data }]);
    const ms = performance.now() - start;
    console.log(`[triage perf] 10,000 tests, ${(data.byteLength / 1024 / 1024).toFixed(1)} MB, ${r.summary.failed_attempts} failed attempts, ${r.clusters.length} groups: ${ms.toFixed(0)} ms`);
    expect(r.summary.tests).toBe(10_000);
    expect(r.summary.failed_tests).toBe(1_000);
    expect(r.summary.flaky_tests).toBe(200);
    expect(ms).toBeLessThan(2_000);
  });

  it("compares a 10,000-test run with 50 runs of history within 1 s", async () => {
    const data = new TextEncoder().encode(bigReport(10_000));
    const r = await analyze([{ name: "big.json", data }], { runs: "single", commit: "abcdef1234567" });
    const entry = historyEntry(r, { id: "0-1" });
    const letters: HistoryStatus[] = ["P", "P", "P", "F", "R", "S"];
    // Built directly: 10,000 tests × 50 runs is over the 5 MB a saved file keeps (sized for 2,000 tests × 50 runs).
    const h = emptyHistory("e2e");
    for (let i = 1; i <= 50; i++) {
      const tests: Record<string, HistoryStatus> = {};
      let k = 0;
      for (const key of Object.keys(entry.tests)) tests[key] = letters[(k++ + i) % letters.length]!;
      const run: HistoryRun = { id: `${i}-1`, commit: i % 2 ? "abcdef1234567" : "1234567abcdef", at: null, tests, groups: i % 3 ? entry.groups : [] };
      h.runs.push(run);
    }
    expect(h.runs).toHaveLength(50);
    const start = performance.now();
    const c = compareWithHistory(r, h, { window: 50 });
    const ms = performance.now() - start;
    console.log(`[triage perf] compare 10,000 tests with 50 runs: ${c.flaky.length} flaky, ${c.clusters.length} groups: ${ms.toFixed(0)} ms`);
    expect(c.comparedRuns).toBe(50);
    expect(c.flaky.length).toBeGreaterThan(0);
    expect(ms).toBeLessThan(1_000);
  });
});
