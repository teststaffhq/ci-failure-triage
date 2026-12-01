import { causeFingerprint, causeKey, FINGERPRINT_VERSION } from "./cluster";
import type { Result, Status, TestResult } from "./model";
import { isGeneric } from "./normalize";
import { commitFrom, compareStrings } from "./util";

/**
 * Run history for CI: a small file of hashes per run (each test's key and status, each failed cause's fingerprint, the
 * commit and time), and the comparison of a new run with it. No names, messages, files or paths are stored: a history
 * can sit in a CI cache without holding report text. Pure: no I/O, no clustering (fingerprints are read from the
 * result). `analyze` never calls this module, so the page's bundle and timing do not change.
 *
 *   { "schema": "ci-failure-triage-history/1", "fingerprintVersion": 1, "suite": "e2e",
 *     "runs": [ { "id": "1234567890-1", "commit": "abc123…", "at": "2026-11-30T10:00:00.000Z",
 *                 "tests": { "t0123456789abcd": "P" }, "groups": ["0123456789abcd"] } ] }   // oldest first
 */

export const HISTORY_SCHEMA = "ci-failure-triage-history/1";
/** Runs kept in a history file. */
export const HISTORY_MAX_RUNS = 50;
/** A saved history stays under this many bytes; the oldest runs go first. */
export const HISTORY_MAX_BYTES = 5 * 1024 * 1024;
/** Runs compared by default. */
const DEFAULT_WINDOW = 20;
/** Under this many runs of history, results are a small sample. */
const SMALL_SAMPLE_RUNS = 5;
/** A history file larger than this is not read. */
const MAX_HISTORY_TEXT = 4 * HISTORY_MAX_BYTES;

/** P passed · F failed · R passed on a retry · S skipped. */
export type HistoryStatus = "P" | "F" | "R" | "S";

export interface HistoryRun {
  /** The CI run, e.g. `<run id>-<attempt>`; else the engine's run id. */
  id: string;
  commit: string | null;
  /** ISO time of the run's start: the report's, else the job's. */
  at: string | null;
  /** Test key (`t` + 14 hex) → status. */
  tests: Record<string, HistoryStatus>;
  /** Fingerprints (14 hex) of the causes that failed in this run, sorted. */
  groups: string[];
}

export interface History {
  schema: typeof HISTORY_SCHEMA;
  fingerprintVersion: number;
  /** The customer's own label, reduced by `cleanSuite`. */
  suite: string;
  /** Oldest first. */
  runs: HistoryRun[];
}

export interface HistoryEntryMeta {
  /** The CI run id (`[A-Za-z0-9._:-]`, 1–128 characters); else the engine's run id. */
  id?: string | null;
  /** Overrides the run's commit (hex, 7–64). */
  commit?: string | null;
  /** The job's start, used when the reports carry no time. */
  at?: number | string | Date | null;
}

export type HistoryProblem = "too-large" | "malformed" | "unsupported-schema";

export interface ClusterComparison {
  clusterId: string;
  /** `new`: none of its fingerprints failed in the compared runs; `unknown` when "new" cannot be computed. */
  status: "new" | "seen" | "unknown";
  /** Compared runs in which one of its causes failed. */
  failedRuns: number;
  /** How many runs ago it first failed within the compared runs (1 = the previous run), when seen. */
  firstSeenRunsAgo: number | null;
}

export interface FlakyComparison {
  key: string;
  name: string;
  file: string;
  /** No `intermittent` in CI: every run carries its commit, so a pass then a later failure is a code change. */
  labels: ("retry" | "same-commit")[];
  /** Runs counted as flaky: passed on a retry, or the failing side of a same-commit pair. */
  flakyRuns: number;
  /** Runs in which the test ran (skipped and absent runs do not count). */
  ranRuns: number;
  /** flakyRuns ÷ ranRuns. */
  rate: number;
  /** The commit of a same-commit pair, if any. */
  commit: string | null;
  /** The compared runs then this one, oldest first; null where the test did not run. */
  strip: (HistoryStatus | null)[];
}

export interface HistoryComparison {
  fingerprintVersion: number;
  /** History runs compared (at most the window). */
  comparedRuns: number;
  smallSample: boolean;
  /** Why "new" was not computed: no history yet, or a history written by another fingerprint version. */
  newUnknownReason: "empty" | "fingerprint-version" | null;
  /** The clusters with a failure in the current run, in rank order. */
  clusters: ClusterComparison[];
  newGroups: number;
  /** Flaky tests among the current run's tests, most flaky first. */
  flaky: FlakyComparison[];
}

const TEST_KEY = /^t[0-9a-f]{14}$/;
const FINGERPRINT = /^[0-9a-f]{14}$/;
const RUN_ID = /^[A-Za-z0-9._:-]{1,128}$/;
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/;
const STATUSES = new Set<string>(["P", "F", "R", "S"]);
const LETTER: Record<Status, HistoryStatus> = { passed: "P", failed: "F", flaky: "R", skipped: "S" };

/** A suite name for files, cache keys and headings: `[A-Za-z0-9._-]`, 1–64 characters ("tests" when nothing is left). */
export function cleanSuite(suite: string | null | undefined): string {
  // Trimmed again after the cut, so cleaning a cleaned name changes nothing (a cut could end on a "-").
  const trim = (v: string) => v.replace(/^[-.]+|-+$/g, "");
  const s = trim(trim((suite ?? "").replace(/[^A-Za-z0-9._-]+/g, "-")).slice(0, 64));
  return s || "tests";
}

export function emptyHistory(suite: string): History {
  return { schema: HISTORY_SCHEMA, fingerprintVersion: FINGERPRINT_VERSION, suite: cleanSuite(suite), runs: [] };
}

/** An ISO time a history file accepts (years 0000–9999), else null: a report's odd timestamp never breaks the file. */
function isoTime(v: number | string | Date | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const t = v instanceof Date ? v.getTime() : typeof v === "number" ? v : Date.parse(v);
  if (!Number.isFinite(t) || Math.abs(t) > 8.64e15) return null;
  const iso = new Date(t).toISOString();
  return ISO_TIME.test(iso) ? iso : null;
}

function latestRunTests(result: Result): { runId: string | null; tests: TestResult[] } {
  const run = result.runs[result.runs.length - 1];
  if (!run) return { runId: null, tests: [] };
  return { runId: run.id, tests: result.tests.filter((t) => t.runId === run.id) };
}

/** The fingerprints of the causes that failed in these tests (tier-A keys of their attempts, hashed). */
function failedCauses(tests: TestResult[]): string[] {
  const generic = new Map<string, boolean>();
  const out = new Set<string>();
  for (const t of tests) {
    for (const a of t.attempts) {
      let g = generic.get(a.template);
      if (g === undefined) {
        g = isGeneric(a.template);
        generic.set(a.template, g);
      }
      out.add(causeFingerprint(causeKey(a.errorType, a.template, g, t.file)));
    }
  }
  return [...out].sort();
}

/** The history entry of the result's latest run (in CI, analysed as one run, its only run). */
export function historyEntry(result: Result, meta: HistoryEntryMeta = {}): HistoryRun {
  const run = result.runs[result.runs.length - 1] ?? null;
  const { tests } = latestRunTests(result);
  const statuses: Record<string, HistoryStatus> = {};
  for (const t of tests) statuses[t.key] = LETTER[t.status];
  const id = meta.id && RUN_ID.test(meta.id) ? meta.id : (run?.id ?? "r0");
  return {
    id,
    commit: commitFrom(meta.commit) ?? run?.commit ?? null,
    at: isoTime(run?.startedAt ?? null) ?? isoTime(meta.at),
    tests: statuses,
    groups: failedCauses(tests),
  };
}

function runSize(run: HistoryRun): number {
  return JSON.stringify(run).length + 1;
}

/**
 * Adds a run (replacing one with the same id), keeps the newest `maxRuns`, then drops the oldest until the file fits
 * `maxBytes`. A history written by another fingerprint version starts again from this run: its causes cannot be
 * compared with today's ("new" is unknown for one run).
 */
export function appendHistory(history: History, entry: HistoryRun, options: { maxRuns?: number; maxBytes?: number } = {}): History {
  const maxRuns = Math.max(1, Math.min(options.maxRuns ?? HISTORY_MAX_RUNS, HISTORY_MAX_RUNS));
  const maxBytes = options.maxBytes ?? HISTORY_MAX_BYTES;
  const kept = history.fingerprintVersion === FINGERPRINT_VERSION ? history.runs.filter((r) => r.id !== entry.id) : [];
  let runs = [...kept, entry].slice(-maxRuns);
  const head = JSON.stringify({ ...history, runs: [] }).length;
  const sizes = runs.map(runSize);
  let total = head + sizes.reduce((n, s) => n + s, 0);
  let drop = 0;
  while (total > maxBytes && drop < runs.length - 1) total -= sizes[drop++]!;
  runs = runs.slice(drop);
  return { schema: HISTORY_SCHEMA, fingerprintVersion: FINGERPRINT_VERSION, suite: cleanSuite(history.suite), runs };
}

/** Compact JSON: about 20 bytes per test per run. */
export function serializeHistory(history: History): string {
  return JSON.stringify(history);
}

function validRun(v: unknown): HistoryRun | null {
  if (!v || typeof v !== "object" || Array.isArray(v)) return null;
  const r = v as Record<string, unknown>;
  if (typeof r["id"] !== "string" || !RUN_ID.test(r["id"])) return null;
  const commit = r["commit"];
  if (commit !== null && (typeof commit !== "string" || !/^[0-9a-f]{7,64}$/.test(commit))) return null;
  const at = r["at"];
  if (at !== null && (typeof at !== "string" || !ISO_TIME.test(at))) return null;
  const tests = r["tests"];
  if (!tests || typeof tests !== "object" || Array.isArray(tests)) return null;
  const clean: Record<string, HistoryStatus> = {};
  for (const [k, s] of Object.entries(tests as Record<string, unknown>)) {
    if (!TEST_KEY.test(k) || typeof s !== "string" || !STATUSES.has(s)) return null;
    clean[k] = s as HistoryStatus;
  }
  const groups = r["groups"];
  if (!Array.isArray(groups) || !groups.every((g) => typeof g === "string" && FINGERPRINT.test(g))) return null;
  return { id: r["id"], commit: commit as string | null, at: at as string | null, tests: clean, groups: [...(groups as string[])].sort() };
}

/**
 * Reads a history file. Strict: a run holding anything that is not a key, a fingerprint, a status letter, a commit, an
 * id or a time is dropped, and a bad header makes the file malformed, so a tampered cache entry cannot carry text
 * into a comment.
 */
export function parseHistory(
  text: string,
): { history: History; problem: null; droppedRuns: number } | { history: null; problem: HistoryProblem; droppedRuns: 0 } {
  if (text.length > MAX_HISTORY_TEXT) return { history: null, problem: "too-large", droppedRuns: 0 };
  let v: unknown;
  try {
    v = JSON.parse(text);
  } catch {
    return { history: null, problem: "malformed", droppedRuns: 0 };
  }
  if (!v || typeof v !== "object" || Array.isArray(v)) return { history: null, problem: "malformed", droppedRuns: 0 };
  const h = v as Record<string, unknown>;
  if (h["schema"] !== HISTORY_SCHEMA) return { history: null, problem: "unsupported-schema", droppedRuns: 0 };
  const version = h["fingerprintVersion"];
  const suite = h["suite"];
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) return { history: null, problem: "malformed", droppedRuns: 0 };
  if (typeof suite !== "string" || cleanSuite(suite) !== suite) return { history: null, problem: "malformed", droppedRuns: 0 };
  if (!Array.isArray(h["runs"])) return { history: null, problem: "malformed", droppedRuns: 0 };
  // A run that fails the check is dropped (never passed on); the others still count.
  const runs: HistoryRun[] = [];
  let droppedRuns = 0;
  for (const r of h["runs"]) {
    const run = validRun(r);
    if (run) runs.push(run);
    else droppedRuns++;
  }
  return { history: { schema: HISTORY_SCHEMA, fingerprintVersion: version, suite, runs: runs.slice(-HISTORY_MAX_RUNS) }, problem: null, droppedRuns };
}

/**
 * Compares the result's latest run with the newest `window` runs of a history (default 20). Clusters are new or
 * seen by their fingerprints; flaky tests by the CI rules: passed on a retry, or failed and passed on one commit.
 * `excludeId` leaves out a history run with the current run's id (the same run saved earlier); `commit` overrides the
 * current run's commit (pass the same value as to `historyEntry`).
 */
export function compareWithHistory(
  result: Result,
  history: History,
  options: { window?: number; excludeId?: string | null; commit?: string | null } = {},
): HistoryComparison {
  const window = Math.max(1, Math.min(Math.floor(options.window ?? DEFAULT_WINDOW), HISTORY_MAX_RUNS));
  const past = history.runs.filter((r) => !options.excludeId || r.id !== options.excludeId).slice(-window);
  const versionOk = history.fingerprintVersion === FINGERPRINT_VERSION;
  const newUnknownReason = !versionOk ? "fingerprint-version" : past.length === 0 ? "empty" : null;
  const { runId, tests } = latestRunTests(result);
  const current = result.runs[result.runs.length - 1] ?? null;

  // Causes: run index lists per fingerprint, built once.
  const runsOf = new Map<string, number[]>();
  if (newUnknownReason === null) {
    past.forEach((r, i) => {
      for (const g of r.groups) {
        const list = runsOf.get(g);
        if (list) list.push(i);
        else runsOf.set(g, [i]);
      }
    });
  }
  const clusters: ClusterComparison[] = [];
  for (const c of result.clusters) {
    if (runId === null || !c.perRun.some((p) => p.runId === runId && p.attempts > 0)) continue;
    if (newUnknownReason !== null) {
      clusters.push({ clusterId: c.id, status: "unknown", failedRuns: 0, firstSeenRunsAgo: null });
      continue;
    }
    const hit = new Set<number>();
    for (const f of c.fingerprints) for (const i of runsOf.get(f) ?? []) hit.add(i);
    const first = hit.size ? Math.min(...hit) : null;
    clusters.push({
      clusterId: c.id,
      status: hit.size ? "seen" : "new",
      failedRuns: hit.size,
      firstSeenRunsAgo: first === null ? null : past.length - first,
    });
  }

  // Flaky: each current test over the compared runs plus this one.
  const commits = [...past.map((r) => r.commit), commitFrom(options.commit) ?? current?.commit ?? null];
  const flaky: FlakyComparison[] = [];
  for (const t of tests) {
    const strip: (HistoryStatus | null)[] = past.map((r) => r.tests[t.key] ?? null);
    strip.push(LETTER[t.status]);
    let retryRuns = 0;
    let ranRuns = 0;
    let anyFailed = false;
    for (const s of strip) {
      if (s === "R") retryRuns++;
      if (s === "F") anyFailed = true;
      if (s === "P" || s === "F" || s === "R") ranRuns++;
    }
    let sameCommitFailed = 0;
    let commit: string | null = null;
    if (anyFailed) {
      const passedOn = new Set<string>();
      strip.forEach((s, i) => {
        const c = commits[i];
        if (c && (s === "P" || s === "R")) passedOn.add(c);
      });
      strip.forEach((s, i) => {
        const c = commits[i];
        if (s === "F" && c && passedOn.has(c)) {
          sameCommitFailed++;
          commit ??= c;
        }
      });
    }
    if (!retryRuns && !sameCommitFailed) continue;
    const labels: FlakyComparison["labels"] = [];
    if (retryRuns) labels.push("retry");
    if (sameCommitFailed) labels.push("same-commit");
    const flakyRuns = retryRuns + sameCommitFailed;
    flaky.push({ key: t.key, name: t.name, file: t.file, labels, flakyRuns, ranRuns, rate: ranRuns ? flakyRuns / ranRuns : 0, commit, strip });
  }
  flaky.sort((a, b) => b.flakyRuns - a.flakyRuns || b.rate - a.rate || compareStrings(a.name, b.name) || compareStrings(a.key, b.key));

  return {
    fingerprintVersion: FINGERPRINT_VERSION,
    comparedRuns: past.length,
    smallSample: past.length < SMALL_SAMPLE_RUNS,
    newUnknownReason,
    clusters,
    newGroups: clusters.filter((c) => c.status === "new").length,
    flaky,
  };
}
