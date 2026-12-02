import type { Result, Status, TestResult } from "./model";
import { commitFrom } from "./util";

/**
 * The body of one run for TestStaff's ingest endpoint (`POST /api/ingest/test-runs`): the run's counts, duration,
 * commit and link, and one entry per test (name, file, status, retries, duration). Never messages, stacks, groups or
 * the report. Pure: the CLI sends it, TestStaff's own tests feed it to the endpoint, so both share one mapping.
 *
 * The endpoint refuses the whole body for one bad entry, so every entry is cleaned to its rules first: control
 * characters become spaces, text is trimmed, names and files are cut to 300 characters (an empty file is `null`),
 * retries are whole numbers from 0 to 10 and durations whole milliseconds.
 */

export const INGEST_LIMITS = {
  /** Per-test entries the endpoint takes in one run. */
  maxTests: 2_000,
  /**
   * The body's size in UTF-8 bytes before the tests are left out (the endpoint refuses over 256 KB). Measured on
   * `JSON.stringify(body)`, compact: send exactly that text.
   */
  maxBodyBytes: 250_000,
  nameChars: 300,
  fileChars: 300,
  suiteChars: 200,
  maxRetries: 10,
  runUrlChars: 500,
  commitChars: 64,
  /** The endpoint's largest count and duration. */
  maxCount: 1_000_000,
  maxDurationMs: 2_147_483_647,
} as const;

/** One test as the endpoint stores it. */
export interface IngestBodyTest {
  name: string;
  file: string | null;
  status: Status;
  retries: number;
  duration_ms: number | null;
}

export interface IngestBody {
  suite: string;
  passed: number;
  failed: number;
  flaky: number;
  duration_ms: number | null;
  commit_sha: string | null;
  run_url: string | null;
  /** Left out when the run has more than 2,000 tests or the body would pass 250 KB: the counts alone go. */
  tests?: IngestBodyTest[];
}

export interface IngestMeta {
  /** The suite's name in the portal; "tests" when empty. */
  suite?: string;
  /** The CI's commit; wins over the reports' own when it is a plain commit id. */
  commit?: string | null;
  /** A link to the CI run (https only; anything else is left out). */
  runUrl?: string | null;
}

export interface IngestPayload {
  body: IngestBody;
  /** The run the body describes: the result's latest (one CI job read as one run has only one). */
  runId: string | null;
  /** Runs in the result that the body does not describe. */
  otherRuns: number;
  /** Tests sent once because another test had the same name and file (two suites in one job). */
  merged: number;
  /** Why the tests were left out, or null when they are in the body. */
  testsLeftOut: "too-many-tests" | "too-large" | null;
}

const WORSE: Record<Status, number> = { failed: 3, flaky: 2, passed: 1, skipped: 0 };

/**
 * C0 controls and DEL (the endpoint's rule) become spaces, and half a character (a lone surrogate, which the
 * portal's database refuses, losing the whole run) becomes U+FFFD; then trimmed, cut and trimmed again.
 */
function clean(text: string, max: number): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) out += " ";
    else if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      out += text[i]! + text[i + 1]!;
      i++;
    } else if (code >= 0xd800 && code <= 0xdfff) out += "�";
    else out += text[i];
  }
  out = out.trim();
  if (out.length > max) {
    out = out.slice(0, max);
    // A cut between the halves of a surrogate pair would leave half a character.
    const last = out.charCodeAt(out.length - 1);
    if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
    out = out.trim();
  }
  return out;
}

function wholeNumber(n: number | null | undefined, max: number): number | null {
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return Math.min(max, Math.max(0, Math.round(n)));
}

function count(n: number): number {
  return wholeNumber(n, INGEST_LIMITS.maxCount) ?? 0;
}

function runUrl(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const v = value.trim();
  if (!v || v.length > INGEST_LIMITS.runUrlChars || !/^https:\/\/[^\s]+$/i.test(v)) return null;
  try {
    return new URL(v).protocol === "https:" ? v : null;
  } catch {
    return null;
  }
}

function commit(meta: string | null | undefined, reports: string | null): string | null {
  const c = commitFrom(meta) ?? reports;
  return c && c.length <= INGEST_LIMITS.commitChars && /^[A-Za-z0-9._/-]+$/.test(c) ? c : null;
}

/** UTF-8 length of a string without an encoder (lone surrogates count as the 3 bytes of U+FFFD). */
function utf8Bytes(text: string): number {
  let n = 0;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) n += 1;
    else if (c < 0x800) n += 2;
    else if (c >= 0xd800 && c <= 0xdbff && i + 1 < text.length && (text.charCodeAt(i + 1) & 0xfc00) === 0xdc00) {
      n += 4;
      i++;
    } else n += 3;
  }
  return n;
}

function entry(t: TestResult): IngestBodyTest {
  return {
    name: clean(t.name, INGEST_LIMITS.nameChars) || "(unnamed test)",
    file: clean(t.file, INGEST_LIMITS.fileChars) || null,
    status: t.status,
    retries: wholeNumber(t.retries, INGEST_LIMITS.maxRetries) ?? 0,
    duration_ms: wholeNumber(t.durationMs, INGEST_LIMITS.maxDurationMs),
  };
}

/**
 * The ingest body for the result's latest run. The same name and file twice (the engine keys a test by its suite too,
 * the endpoint does not) are sent once, keeping the worse status (failed, flaky, passed, skipped); `merged` counts
 * them. Over 2,000 tests or 250 KB the body holds the counts alone (`testsLeftOut`).
 */
export function ingestBody(result: Result, meta: IngestMeta = {}): IngestPayload {
  const run = result.runs[result.runs.length - 1] ?? null;
  const own = run ? result.tests.filter((t) => t.runId === run.id) : [];

  const byKey = new Map<string, IngestBodyTest>();
  let merged = 0;
  for (const t of own) {
    const e = entry(t);
    const key = `${e.file ?? ""}\u0000${e.name}`;
    const before = byKey.get(key);
    if (!before) byKey.set(key, e);
    else {
      merged++;
      // The worse status wins; on a tie, more retries (the portal reads a pass after retries as a flake).
      if (WORSE[e.status] > WORSE[before.status] || (WORSE[e.status] === WORSE[before.status] && e.retries > before.retries)) byKey.set(key, e);
    }
  }
  const tests = [...byKey.values()];
  // The counts are the run's (every test the reports hold), so after a merge they can exceed the entries sent.

  const body: IngestBody = {
    suite: clean(meta.suite ?? "", INGEST_LIMITS.suiteChars) || "tests",
    passed: count(run?.passed ?? 0),
    failed: count(run?.failed ?? 0),
    flaky: count(run?.flaky ?? 0),
    duration_ms: wholeNumber(run?.durationMs, INGEST_LIMITS.maxDurationMs),
    commit_sha: commit(meta.commit, run?.commit ?? null),
    run_url: runUrl(meta.runUrl),
  };

  let testsLeftOut: IngestPayload["testsLeftOut"] = null;
  if (tests.length > INGEST_LIMITS.maxTests) testsLeftOut = "too-many-tests";
  else if (utf8Bytes(JSON.stringify({ ...body, tests })) > INGEST_LIMITS.maxBodyBytes) testsLeftOut = "too-large";
  else body.tests = tests;

  return { body, runId: run?.id ?? null, otherRuns: Math.max(0, result.runs.length - 1), merged, testsLeftOut };
}
