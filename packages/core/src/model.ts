/**
 * The engine's data model. The per-test part follows the TestStaff portal's test-run ingest contract:
 * `name` is `[project] describe › title`, `file` is relative, `status` is passed | failed | flaky | skipped.
 */

export type Status = "passed" | "failed" | "flaky" | "skipped";
export type Format = "playwright-json" | "junit-xml" | "mochawesome-json" | "ctrf-json";
export type SummaryFormat = Format | "mixed";

export type Category =
  | "timeout"
  | "element-not-found"
  | "assertion"
  | "network"
  | "snapshot"
  | "auth"
  | "crash"
  | "hook"
  | "code-error"
  | "other";

export type AttemptKind = "failed" | "timedOut" | "interrupted" | "error";

/** One failed attempt of a test (or a run-level error, such as a file that failed to load). */
export interface Attempt {
  /** 0 for the first attempt; retries count up. */
  index: number;
  kind: AttemptKind;
  /** The meaningful leading lines of the error, ANSI stripped, as the report wrote them (raw values kept). */
  message: string;
  /** The stack or failure body, ANSI stripped, capped (LIMITS.maxStackChars / maxStackFrames). */
  stack: string;
  errorType: string | null;
  /** Where the error was raised, relative when the report allowed it. */
  file: string | null;
  line: number | null;
  // Filled by normalization (normalize.ts, frames.ts):
  /** The first line of `message`, the cluster title candidate. */
  firstLine: string;
  /** Masked, lowercased, whitespace-collapsed message (≤ LIMITS.maxTemplateChars): what grouping compares. */
  template: string;
  /** The same masked message with its original case, for people to read (lowercased, it equals `template`). */
  display: string;
  /**
   * The raw lines shown as evidence: the message's first lines with its call log (up to LIMITS.maxEvidenceLines), and
   * the first own stack frame when the message has none. Raw values kept; never part of the prompt export.
   */
  evidence: string;
  category: Category;
  /** Id of the category rule that matched (see CATEGORY_RULES). */
  rule: string;
  /** Top own stack frames as `function@basename` (no line numbers). */
  frames: string[];
  /** The top own frame outside a test file, if any. */
  helperFrame: string | null;
  /** The failure group this attempt belongs to; null for run-level errors. */
  clusterId: string | null;
}

export interface Shard {
  current: number;
  total: number;
}

export interface Run {
  id: string;
  /** File names of the reports in this run (shards merged into one run list each). */
  label: string;
  files: string[];
  format: Format;
  /** Epoch ms from the report, else null. */
  startedAt: number | null;
  /** Epoch ms of the file's lastModified, when given. */
  fileTime: number | null;
  /** 0 = oldest. */
  order: number;
  orderSource: "report" | "file" | "drop" | "visitor";
  commit: string | null;
  /** The shard of a single-shard report; null for merged or unsharded runs. */
  shard: Shard | null;
  /** For Playwright shards merged into this run: the shard numbers present, and the total. */
  shards: { present: number[]; total: number } | null;
  tests: number;
  passed: number;
  failed: number;
  flaky: number;
  skipped: number;
  durationMs: number | null;
  /** Errors outside any test, e.g. a test file that failed to load (the run then did not start). */
  runErrors: Attempt[];
  didNotStart: boolean;
  notices: Notice[];
}

export interface TestResult {
  runId: string;
  /** Hash of suite, file and name (the portal's `ident` hashes the same three). */
  key: string;
  suite: string;
  file: string;
  name: string;
  status: Status;
  retries: number;
  durationMs: number | null;
  /** Failed attempts only. */
  attempts: Attempt[];
}

export type NoticeCode =
  | "mochawesome-final-attempt-only"
  | "playwright-junit-flakes-hidden"
  | "did-not-start"
  | "empty-report"
  | "shards-missing"
  | "duplicate-tests";

export interface Notice {
  code: NoticeCode;
  message: string;
}

export type IssueCode =
  | "too-large"
  | "total-too-large"
  | "empty"
  | "binary"
  | "not-utf8"
  | "malformed-json"
  | "malformed-xml"
  | "unsupported"
  | "too-many-tests"
  | "too-many-runs"
  | "duplicate-file"
  | "zip-unsupported"
  | "zip-encrypted"
  | "zip64"
  | "zip-nested"
  | "zip-method"
  | "zip-corrupt"
  | "zip-too-large"
  | "zip-no-reports"
  | "zip-too-many-entries";

/** A file (or zip entry) that was not read, or only partly. Messages are the engine's own words, never input. */
export interface FileIssue {
  file: string;
  code: IssueCode;
  message: string;
}

export type MergeKind = "exact" | "positional" | "jaccard" | "helper" | "generic";

export interface ClusterExample {
  runId: string;
  testKey: string;
  testName: string;
  file: string;
  /** The attempt's evidence lines (Attempt.evidence: message, call log, first own frame; raw values). */
  message: string;
  errorFile: string | null;
  line: number | null;
}

export interface ClusterRunCell {
  runId: string;
  attempts: number;
  tests: number;
}

export interface Cluster {
  /** Stable: a hash of the sorted tier-A keys of its members. */
  id: string;
  rank: number;
  /** The most common raw first line. */
  title: string;
  /** The members' template; positions that differ shown as `<*>`. */
  template: string;
  /** `template` with the original case of its most common member (the page and the Markdown export; the prompt keeps `template`). */
  display: string;
  errorType: string | null;
  category: Category;
  rule: string;
  reason: { kinds: MergeKind[]; text: string };
  generic: boolean;
  failedAttempts: number;
  tests: number;
  runs: number;
  files: number;
  /** failedAttempts ÷ all failed attempts, 0–1. */
  share: number;
  firstRunId: string;
  lastRunId: string;
  perRun: ClusterRunCell[];
  /** Failed attempts of tests that passed on a retry in that run. */
  retryFlakeAttempts: number;
  examples: ClusterExample[];
  /** Keys of the affected tests, in rank order of first appearance. */
  testKeys: string[];
  /** The distinct templates of the members (for "why grouped"). */
  memberTemplates: string[];
  /**
   * Cause fingerprints: each tier-A member's key (error type + template, plus the test's file for a generic template)
   * hashed, sorted. They name a cause across runs without its text (history files hold them); FINGERPRINT_VERSION
   * changes whenever they would.
   */
  fingerprints: string[];
  newInLatest: boolean;
  notInLatest: boolean;
}

export type FlakyLabel = "retry" | "same-commit" | "intermittent";
export type ShapeHint = "likely-flaky" | "new-failure" | "fixed-or-flaky";

export interface FlakyTest {
  key: string;
  name: string;
  file: string;
  suite: string;
  labels: FlakyLabel[];
  primary: FlakyLabel;
  hint: ShapeHint | null;
  /** Runs counted as flaky (passed on retry, or the failing side of a same-commit pair). */
  flakyRuns: number;
  failedRuns: number;
  /** Runs in which the test ran (skipped and absent runs do not count). */
  ranRuns: number;
  /** flakyRuns ÷ ranRuns for flaky labels, failedRuns ÷ ranRuns for intermittent. */
  rate: number;
  smallSample: boolean;
  commit: string | null;
  strip: { runId: string; status: Status | "absent" }[];
  clusterIds: string[];
  /** One sentence of evidence, e.g. "passed on retry in 2 of 5 runs". */
  text: string;
}

export interface FileGroup {
  file: string;
  failedAttempts: number;
  tests: number;
  clusterIds: string[];
}

/** The numbers a summary link may carry: integers and the format, nothing else. */
export interface Summary {
  runs: number;
  tests: number;
  failed_tests: number;
  failed_attempts: number;
  groups: number;
  top3_share_pct: number;
  flaky_tests: number;
  intermittent_tests: number;
  new_failures: number;
  format: SummaryFormat;
}

export interface Result {
  engineVersion: string;
  runs: Run[];
  tests: TestResult[];
  clusters: Cluster[];
  /** Cluster ids first seen in the latest run (two or more runs loaded). */
  newInLatest: string[];
  flaky: FlakyTest[];
  byFile: FileGroup[];
  summary: Summary;
  /** "The top 3 groups cover 83% of failed attempts", or null without failures. */
  headline: string | null;
  /** "2 causes explain 100% of your flaky failures", or null without retry flakes. */
  flakyHeadline: string | null;
  issues: FileIssue[];
  /** Tier B was skipped because there were too many tier-A groups. */
  tierBSkipped: boolean;
}

export interface InputFile {
  name: string;
  /** File.lastModified, epoch ms, when known. */
  lastModified?: number | null;
  data: Uint8Array | string;
}

export interface AnalyzeOptions {
  /** Run ids in the order the visitor set; runs not listed follow in the default order. */
  runOrder?: string[];
  /**
   * How reports become runs. `auto` (the default, the page's rule): each report is a run, Playwright shards of one run
   * merged. `single`: every report read is one run (the files of one CI job), duplicate tests read as attempts.
   */
  runs?: "auto" | "single";
  /**
   * The commit of every run, overriding the reports' own (a CI job knows its commit better than a reporter, which may
   * record a pull request's merge commit). Hex, 7–64 characters; anything else is ignored.
   */
  commit?: string | null;
}

export interface Progress {
  phase: "read" | "analyze" | "done";
  file?: string;
  done: number;
  total: number;
}
