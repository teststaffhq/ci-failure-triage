import { clusterFailures } from "./cluster";
import { findFlaky } from "./flaky";
import { LIMITS } from "./limits";
import { issueMessage } from "./messages";
import type { AnalyzeOptions, FileIssue, InputFile, Progress, Result, Run, TestResult } from "./model";
import { ParseError } from "./parse/types";
import { buildRuns, orderRuns, type LoadedReport } from "./runs";
import { decodeText, isZip, readReport, UnsupportedError } from "./sniff";
import { buildSummary, flakyHeadline, headline } from "./summary";
import { commitFrom, hash } from "./util";
import { readZip } from "./zip";

/**
 * CI Failure Triage engine. Pure TypeScript, zero runtime dependencies, no network, DOM or
 * storage API: it runs in a classic Web Worker, in Node and on the main thread alike.
 *
 *   const result = await analyze([{ name, lastModified, data }], {}, onProgress);
 */

export const ENGINE_VERSION = "1.3.1";

export * from "./model";
export { LIMITS, THRESHOLDS } from "./limits";
export { MASKS, CATEGORY_RULES, OTHER_RULE, ruleLabel } from "./normalize";
export { RUNNER_FRAME_MARKERS } from "./frames";
export { ATTRIBUTION, CATEGORY_NAMES, COMMENT_MAX_CHARS, LABEL_NAMES, commentMarker, exportComment, exportJson, exportMarkdown, exportPrompt } from "./export";
export type { CommentOptions } from "./export";
export { SUMMARY_KEYS, summaryParams } from "./summary";
export { HINT_TEXT } from "./flaky";
export { UNSUPPORTED_LOOKS_LIKE } from "./messages";
export { FINGERPRINT_VERSION } from "./cluster";
export { INGEST_LIMITS, ingestBody } from "./ingest";
export type { IngestBody, IngestBodyTest, IngestMeta, IngestPayload } from "./ingest";
export {
  HISTORY_SCHEMA,
  HISTORY_MAX_RUNS,
  HISTORY_MAX_BYTES,
  appendHistory,
  cleanSuite,
  compareWithHistory,
  emptyHistory,
  historyEntry,
  parseHistory,
  serializeHistory,
} from "./history";
export type {
  ClusterComparison,
  FlakyComparison,
  History,
  HistoryComparison,
  HistoryEntryMeta,
  HistoryProblem,
  HistoryRun,
  HistoryStatus,
} from "./history";

interface Pending {
  name: string;
  fileTime: number | null;
  dropIndex: number;
  data: Uint8Array | string;
}

function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function size(data: Uint8Array | string): number {
  return typeof data === "string" ? data.length : data.byteLength;
}

export async function analyze(files: InputFile[], options: AnalyzeOptions = {}, onProgress?: (p: Progress) => void): Promise<Result> {
  const issues: FileIssue[] = [];
  const loaded: LoadedReport[] = [];
  const seen = new Set<string>();
  const budget = { remaining: LIMITS.maxTotalBytes };
  const issue = (file: string, e: unknown) => {
    const code = e instanceof ParseError ? e.code : "unsupported";
    issues.push({ file, code, message: issueMessage(code, e instanceof UnsupportedError ? e.looksLike : undefined) });
  };

  const read = (p: Pending) => {
    try {
      // A string keeps a leading BOM (File.text() does); TextDecoder drops it from bytes.
      const text = typeof p.data === "string" ? stripBom(p.data) : decodeText(p.data);
      const report = readReport(text);
      // Most reports have no CR: no 4 MB copy to hash.
      const contentHash = hash(text.includes("\r") ? text.replace(/\r\n?/g, "\n") : text);
      if (seen.has(contentHash)) {
        issues.push({ file: p.name, code: "duplicate-file", message: issueMessage("duplicate-file") });
        return;
      }
      seen.add(contentHash);
      loaded.push({ file: p.name, fileTime: p.fileTime, dropIndex: p.dropIndex, contentHash, report });
    } catch (e) {
      issue(p.name, e);
    }
  };

  for (let i = 0; i < files.length; i++) {
    const f = files[i]!;
    onProgress?.({ phase: "read", file: f.name, done: i, total: files.length });
    const fileTime = typeof f.lastModified === "number" && Number.isFinite(f.lastModified) && f.lastModified > 0 ? f.lastModified : null;
    const n = size(f.data);
    if (typeof f.data !== "string" && isZip(f.data)) {
      // The archive itself may be larger than one report; its entries are capped one by one (and in total).
      const { entries, issues: zipIssues } = await readZip(f.name, f.data, budget);
      for (const zi of zipIssues) issues.push({ file: zi.name, code: zi.code, message: issueMessage(zi.code) });
      entries.forEach((e, k) => read({ name: e.name, fileTime, dropIndex: i * 10_000 + k, data: e.bytes }));
      continue;
    }
    if (n > LIMITS.maxFileBytes) {
      issues.push({ file: f.name, code: "too-large", message: issueMessage("too-large") });
      continue;
    }
    if (n > budget.remaining) {
      issues.push({ file: f.name, code: "total-too-large", message: issueMessage("total-too-large") });
      continue;
    }
    budget.remaining -= n;
    read({ name: f.name, fileTime, dropIndex: i * 10_000, data: f.data });
  }
  onProgress?.({ phase: "analyze", done: files.length, total: files.length });
  const built = buildRuns(loaded, options.runs === "single" ? "single" : "auto");
  // A commit given by the caller (the CI job's) wins over the reports' own.
  const commit = options.commit ? commitFrom(options.commit) : null;
  const runs = commit ? built.runs.map((r) => ({ ...r, commit })) : built.runs;
  const result = derive(runs, built.tests, [...issues, ...built.issues], options);
  onProgress?.({ phase: "done", done: files.length, total: files.length });
  return result;
}

/** Everything that depends on the run order: groups, flaky labels, summary. Cluster ids do not depend on it. */
export function derive(runs: Run[], tests: TestResult[], issues: FileIssue[], options: AnalyzeOptions = {}): Result {
  const ordered = orderRuns(runs, options.runOrder);
  const { clusters, byFile, tierBSkipped } = clusterFailures(ordered, tests);
  const flaky = findFlaky(ordered, tests);
  const summary = buildSummary(ordered, tests, clusters, flaky);
  return {
    engineVersion: ENGINE_VERSION,
    runs: ordered,
    tests,
    clusters,
    newInLatest: clusters.filter((c) => c.newInLatest).map((c) => c.id),
    flaky,
    byFile,
    summary,
    headline: headline(clusters, summary.failed_attempts),
    flakyHeadline: flakyHeadline(clusters),
    issues,
    tierBSkipped,
  };
}

/** The visitor corrected the run order: recompute without reading the files again. */
export function reorder(result: Result, runOrder: string[]): Result {
  return derive(result.runs, result.tests, result.issues, { runOrder });
}
