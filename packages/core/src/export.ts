import { cleanSuite, type FlakyComparison, type HistoryComparison, type HistoryStatus } from "./history";
import type { Category, Cluster, FlakyLabel, Result, Status, TestResult } from "./model";
import { ruleLabel } from "./normalize";

/**
 * Exports: issue-ready Markdown, the engine's JSON (per-test part in the ingest `tests[]` shape), a redacted prompt
 * (templates and counts only) and the pull-request comment of a CI run compared with its history. The attribution
 * line is on by default.
 */

export const ATTRIBUTION = "Triaged with TestStaff CI Failure Triage · https://teststaff.com/tools/ci-failure-triage";

export const CATEGORY_NAMES: Record<Category, string> = {
  timeout: "timeout",
  "element-not-found": "element not found",
  assertion: "assertion",
  network: "network",
  snapshot: "snapshot mismatch",
  auth: "auth",
  crash: "crash or infrastructure",
  hook: "setup or teardown hook",
  "code-error": "code error",
  other: "other",
};

export const LABEL_NAMES: Record<FlakyLabel, string> = {
  retry: "Flaky (retry)",
  "same-commit": "Flaky (same commit)",
  intermittent: "Intermittent",
};

const ZWSP = String.fromCharCode(0x200b);

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/g;

/**
 * Escapes Markdown punctuation in plain text (the engine's sentences around report strings, such as a group's
 * reason), so report strings cannot format or link. Control characters become spaces (a CR would end the line) and
 * `&` is escaped (GitHub decodes `&colon;` or `&commat;` before it links). GitHub autolinks `https://…`, `www.…`,
 * emails and @mentions even when they are written with backslashes (checked against its renderer, 2026-12-02), so a
 * zero-width space breaks them: before `://`, after `www` and between `@` and a letter or digit. Report strings that
 * stand alone (titles, test names, files) go in code spans instead, so they copy exactly.
 */
export function escapeMarkdown(text: string): string {
  return text
    .replace(CONTROL, " ")
    .replace(/[\\`*_{}[\]()#+!|<>~&]/g, (c) => `\\${c}`)
    .replace(/:\/\//g, `${ZWSP}://`)
    .replace(/(www)\./gi, `$1${ZWSP}.`)
    .replace(/@(?=[A-Za-z0-9])/g, `@${ZWSP}`);
}

function longestRun(text: string, ch: string): number {
  let best = 0;
  let cur = 0;
  for (const c of text) {
    cur = c === ch ? cur + 1 : 0;
    if (cur > best) best = cur;
  }
  return best;
}

/** Backtick runs longer than this are split with a zero-width space (GitHub reads a fence of 81+ as text). */
const MAX_TICKS = 40;
const LONG_TICKS = new RegExp(`\`{${MAX_TICKS + 1},}`, "g");
const TICK_CHUNKS = new RegExp(`\`{1,${MAX_TICKS}}`, "g");

/**
 * Splits every run of more than MAX_TICKS backticks, so the fence around the text stays short: GitHub ends a code span
 * fence at 80 backticks and a code block fence at 255, and a longer one would let the text out of its code.
 */
function shortTicks(text: string): string {
  return text.replace(LONG_TICKS, (run) => run.match(TICK_CHUNKS)!.join(ZWSP));
}

/** An inline code span that holds any text, backticks included. */
export function codeSpan(text: string): string {
  const t = shortTicks(text.replace(/\n/g, " "));
  const fence = "`".repeat(longestRun(t, "`") + 1);
  const pad = t.startsWith("`") || t.endsWith("`") || t.startsWith(" ") ? " " : "";
  return `${fence}${pad}${t}${pad}${fence}`;
}

/** A fenced block that holds any text. */
export function codeBlock(text: string, lang = "text"): string {
  const t = shortTicks(text);
  const fence = "`".repeat(Math.max(3, longestRun(t, "`") + 1));
  return `${fence}${lang}\n${t}\n${fence}`;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function counts(c: Cluster, totalRuns: number): string {
  const parts = [plural(c.failedAttempts, "failed attempt"), plural(c.tests, "test"), `${c.runs} of ${plural(totalRuns, "run")}`, plural(c.files, "file")];
  let s = `${parts.join(" · ")} (${Math.round(c.share * 100)}% of failed attempts)`;
  if (c.retryFlakeAttempts) s += ` · ${plural(c.retryFlakeAttempts, "retry flake")}`;
  return s;
}

export interface MarkdownOptions {
  attribution?: boolean;
  maxGroups?: number;
}

/**
 * A report string that stands alone (title, test name, file, run label): one line in a code span, never a link. Empty
 * text is "(empty)": an empty span (two backticks) would pair with the next span's fence and let its text out.
 */
function inline(text: string): string {
  return text ? codeSpan(text.replace(CONTROL, " ")) : "(empty)";
}

/**
 * Issue-ready Markdown. Report strings are in code spans or fenced blocks (titles, test names, files, run labels,
 * patterns, messages); the engine's sentences around them go through `escapeMarkdown`.
 */
export function exportMarkdown(result: Result, options: MarkdownOptions = {}): string {
  const { attribution = true, maxGroups = 10 } = options;
  const s = result.summary;
  const out: string[] = [];
  out.push("# CI failure triage", "");
  out.push(
    [
      `**Runs:** ${s.runs}`,
      `**Tests:** ${s.tests}`,
      `**Failed tests:** ${s.failed_tests}`,
      `**Failed attempts:** ${s.failed_attempts}`,
      `**Failure groups:** ${s.groups}`,
      `**Flaky:** ${s.flaky_tests}`,
      `**Intermittent:** ${s.intermittent_tests}`,
    ].join(" · "),
    "",
  );
  if (result.headline) out.push(`${result.headline}.`, "");
  if (result.flakyHeadline) out.push(`${result.flakyHeadline}.`, "");

  const runFindings = result.runs.filter((r) => r.runErrors.length);
  if (runFindings.length) {
    out.push("## Runs that reported errors outside tests", "");
    for (const r of runFindings) {
      out.push(`- ${inline(r.label)}${r.didNotStart ? " (did not start)" : ""}`);
      for (const e of r.runErrors) out.push(`  - ${inline(e.firstLine)}`);
    }
    out.push("");
  }

  if (result.clusters.length) {
    out.push("## Failure groups", "");
    for (const c of result.clusters.slice(0, maxGroups)) {
      // The title is a failure message's first line, not masked: in a code span it can neither format nor link.
      out.push(`### ${c.rank}. ${inline(c.title)}`, "");
      out.push(`- Pattern: ${codeSpan(c.display)}`);
      out.push(`- Category: ${CATEGORY_NAMES[c.category]} (${ruleLabel(c.rule)})`);
      out.push(`- Why grouped: ${escapeMarkdown(c.reason.text)}`);
      out.push(`- Counts: ${counts(c, result.runs.length)}`);
      if (c.newInLatest) out.push("- New in the latest run");
      else if (c.notInLatest) out.push("- Not in the latest run");
      const ex = c.examples[0];
      if (ex) {
        out.push(`- Example: ${inline(ex.testName)}${ex.file ? ` (${inline(ex.file)})` : ""}`, "");
        out.push(codeBlock(ex.message), "");
      } else out.push("");
    }
    if (result.clusters.length > maxGroups) out.push(`…and ${plural(result.clusters.length - maxGroups, "more group")}.`, "");
  }

  if (result.flaky.length) {
    out.push("## Flaky and intermittent tests", "");
    for (const f of result.flaky) {
      out.push(`- **${inline(f.name)}**${f.file ? ` (${inline(f.file)})` : ""}: ${LABEL_NAMES[f.primary]}, ${escapeMarkdown(f.text)}`);
    }
    out.push("");
  }

  const notices = [...new Set(result.runs.flatMap((r) => r.notices.map((n) => n.message)))];
  if (notices.length) {
    out.push("## Notes", "");
    for (const n of notices) out.push(`- ${escapeMarkdown(n)}`);
    out.push("");
  }
  if (attribution) out.push("---", "", ATTRIBUTION, "");
  return out.join("\n");
}

/** The ingest `tests[]` shape. */
export interface IngestTest {
  name: string;
  file: string;
  status: Status;
  retries: number;
  duration_ms: number | null;
}

export interface JsonOptions {
  attribution?: boolean;
}

/** Test key → name, built once (a find per key would be keys × tests on a large result). */
function namesByKey(result: Result): Map<string, string> {
  const m = new Map<string, string>();
  for (const t of result.tests) if (!m.has(t.key)) m.set(t.key, t.name);
  return m;
}

export function exportJson(result: Result, options: JsonOptions = {}): string {
  const { attribution = true } = options;
  const names = namesByKey(result);
  const runs = result.runs.map((r) => ({
    id: r.id,
    label: r.label,
    format: r.format,
    order: r.order,
    started_at: r.startedAt !== null ? new Date(r.startedAt).toISOString() : null,
    commit: r.commit,
    passed: r.passed,
    failed: r.failed,
    flaky: r.flaky,
    skipped: r.skipped,
    duration_ms: r.durationMs,
    did_not_start: r.didNotStart,
    notices: r.notices.map((n) => n.message),
    run_errors: r.runErrors.map((e) => ({ message: e.message, template: e.template, category: e.category, file: e.file, line: e.line })),
    tests: result.tests
      .filter((t) => t.runId === r.id)
      .map((t): IngestTest => ({ name: t.name, file: t.file, status: t.status, retries: t.retries, duration_ms: t.durationMs })),
  }));
  const body = {
    tool: "TestStaff CI Failure Triage",
    engine_version: result.engineVersion,
    summary: result.summary,
    headline: result.headline,
    flaky_headline: result.flakyHeadline,
    runs,
    clusters: result.clusters.map((c) => ({
      id: c.id,
      rank: c.rank,
      title: c.title,
      template: c.template,
      display: c.display,
      error_type: c.errorType,
      category: c.category,
      rule: c.rule,
      reason: c.reason.text,
      failed_attempts: c.failedAttempts,
      tests: c.tests,
      runs: c.runs,
      files: c.files,
      share: Math.round(c.share * 1000) / 1000,
      retry_flake_attempts: c.retryFlakeAttempts,
      new_in_latest: c.newInLatest,
      not_in_latest: c.notInLatest,
      first_run: c.firstRunId,
      last_run: c.lastRunId,
      per_run: c.perRun,
      member_templates: c.memberTemplates,
      examples: c.examples,
      test_names: c.testKeys.map((k) => names.get(k) ?? k),
    })),
    flaky: result.flaky.map((f) => ({
      name: f.name,
      file: f.file,
      labels: f.labels,
      hint: f.hint,
      flaky_runs: f.flakyRuns,
      failed_runs: f.failedRuns,
      ran_runs: f.ranRuns,
      rate: Math.round(f.rate * 1000) / 1000,
      small_sample: f.smallSample,
      commit: f.commit,
      text: f.text,
      strip: f.strip,
    })),
    by_file: result.byFile,
    issues: result.issues,
    ...(attribution ? { attribution: ATTRIBUTION } : {}),
  };
  return JSON.stringify(body, null, 2);
}

export interface PromptOptions {
  /** Test names are left out unless the visitor ticks "include test names". */
  includeTestNames?: boolean;
  maxGroups?: number;
}

/**
 * A prompt for the assistant the visitor's company already approved: templates (masks applied) and counts only, no
 * raw values, files or paths; test names only when asked. The page shows this exact text before it is copied.
 */
export function exportPrompt(result: Result, options: PromptOptions = {}): string {
  const { includeTestNames = false, maxGroups = 15 } = options;
  const names = namesByKey(result);
  const s = result.summary;
  const out: string[] = [];
  out.push(
    "You are helping triage failing CI tests. Below are failure groups produced by a rule-based tool from test reports.",
    "Each pattern is the error message with variable parts masked: <n> number, <str> long or numeric quoted text, <url>, <host>, <ip>, <email>, <uuid>, <hex>, <ts> date or time, <l:c> line and column, <*> words that differ between members; file paths keep only the file name.",
    "For each group, give the most likely cause and the first thing to check. Say when the pattern is not enough to tell. Do not invent details that are not shown.",
    "",
    `Summary: ${s.runs} runs, ${s.tests} tests, ${s.failed_tests} failed tests, ${s.failed_attempts} failed attempts, ${s.groups} groups, ${s.flaky_tests} flaky tests, ${s.intermittent_tests} intermittent tests.`,
    "",
  );
  for (const c of result.clusters.slice(0, maxGroups)) {
    out.push(
      `Group ${c.rank} · ${CATEGORY_NAMES[c.category]} · ${plural(c.failedAttempts, "failed attempt")} in ${plural(c.tests, "test")} across ${plural(c.runs, "run")}${c.retryFlakeAttempts ? ` · ${plural(c.retryFlakeAttempts, "retry flake")}` : ""}${c.newInLatest ? " · new in the latest run" : ""}`,
    );
    if (c.errorType) out.push(`Error type: ${c.errorType}`);
    // The lowercase template, not the display: an unmasked token (an API key the masks missed) goes to the assistant
    // without its working case.
    out.push(`Pattern: ${c.template}`);
    if (includeTestNames) {
      const list = c.testKeys.slice(0, 10).map((k) => names.get(k) ?? "");
      out.push(`Tests: ${list.join("; ")}${c.testKeys.length > 10 ? `; and ${c.testKeys.length - 10} more` : ""}`);
    }
    out.push("");
  }
  if (result.clusters.length > maxGroups) out.push(`(${plural(result.clusters.length - maxGroups, "more group")} not listed.)`, "");
  if (result.flaky.length) {
    const byLabel = (l: FlakyLabel) => result.flaky.filter((f) => f.primary === l).length;
    out.push(
      `Flaky tests: ${byLabel("retry")} passed only on a retry, ${byLabel("same-commit")} failed and passed on the same commit, ${byLabel("intermittent")} intermittent across runs (commit unknown).`,
    );
    if (includeTestNames) for (const f of result.flaky.slice(0, 20)) out.push(`- ${f.name}: ${LABEL_NAMES[f.primary]}, ${f.text}`);
    out.push("");
  }
  return out.join("\n").trimEnd() + "\n";
}

// ---------------------------------------------------------------------------------------------------------------
// The pull-request comment (CI): one run compared with the history of the default branch.

/** A comment stays under this many characters (GitHub allows 65,536; the rest is room for a later summary). */
export const COMMENT_MAX_CHARS = 61_000;
/** `maxChars` below this is raised to it. */
const MIN_CHARS = 10_000;

/** The comment's hidden first line: one comment per suite is found by it and edited in place. */
export function commentMarker(suite: string | null | undefined): string {
  return `<!-- ci-failure-triage:${cleanSuite(suite)} -->`;
}

export interface CommentOptions {
  /** The suite's name (reduced by `cleanSuite`); "tests" by default. */
  suite?: string | null;
  attribution?: boolean;
  /** The branch the history comes from; "main" by default. */
  branch?: string | null;
  /** A pull request ("New in this pull request", the default) or a push ("New in this run"). */
  event?: "pull_request" | "push";
  /** The CI run's page: "N more in the job summary" links there. Only an https URL is used. */
  runUrl?: string | null;
  /** The run's counts and test results were sent to the team's TestStaff portal (the footer says so). */
  portalPost?: boolean;
  /** The comment's size limit: `COMMENT_MAX_CHARS` by default (a job summary can allow more). */
  maxChars?: number;
  /** Groups per table (10), flaky tests (10), groups with their evidence (3). */
  maxGroups?: number;
  maxFlaky?: number;
  maxEvidence?: number;
}

/** □ passed · ⬒ passed on a retry · ■ failed · · not run (skipped or absent): the portal's shapes. */
const SHAPE: Record<HistoryStatus, string> = { P: "□", R: "⬒", F: "■", S: "·" };
const FLAKY_WHY: Record<FlakyComparison["labels"][number], string> = { retry: "passed on a retry", "same-commit": "failed and passed on one commit" };
const MAX_PATTERN = 300;
const MAX_NAME = 200;
const MAX_FRAME = 120;
const MAX_EXAMPLE = 2_000;
const MAX_EXAMPLES = 3;
const MAX_LISTED = 5;

/** One line of report text: control characters as spaces, trimmed, cut to `max` characters. */
function oneLine(text: string, max: number): string {
  let out = "";
  for (const ch of text) {
    const c = ch.codePointAt(0)!;
    out += c < 0x20 || c === 0x7f ? " " : ch;
  }
  const chars = Array.from(out.trim());
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

/** Evidence lines for a fenced block: line endings as `\n`, other control characters (but tabs) as spaces, cut. */
function block(text: string, max: number): string {
  let out = "";
  for (const ch of text.replace(/\r\n?/g, "\n")) {
    const c = ch.codePointAt(0)!;
    out += (c < 0x20 && ch !== "\n" && ch !== "\t") || c === 0x7f ? " " : ch;
  }
  const chars = Array.from(out.replace(/\s+$/, ""));
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : chars.join("");
}

/** Report text in a code span (never a link, image, mention or HTML). Empty text gives an empty string. */
function code(text: string, max: number): string {
  const t = oneLine(text, max);
  return t ? codeSpan(t) : "";
}

/**
 * Report text in a code span inside a table cell. A `|` ends a cell even inside a code span unless written `\|`; a
 * backslash right before it could pair with that escape, so a zero-width space keeps the two apart.
 */
function cellCode(text: string, max: number): string {
  const t = oneLine(text, max);
  if (!t) return "";
  return codeSpan(t.replace(/\\?\|/g, (m) => (m.length === 2 ? `\\${ZWSP}\\|` : "\\|")));
}

function num(n: number): string {
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function many(n: number, one: string, more = `${one}s`): string {
  return `${num(n)} ${n === 1 ? one : more}`;
}

/** `fn@file.ts` → `fn (file.ts)`. */
function frameText(frame: string): string {
  const at = frame.lastIndexOf("@");
  return at > 0 ? `${frame.slice(0, at)} (${frame.slice(at + 1)})` : frame;
}

function safeUrl(url: string | null | undefined): string | null {
  return url && /^https:\/\/[A-Za-z0-9.-]+(?::\d+)?(?:\/[A-Za-z0-9._~%/-]*)?$/.test(url) ? url : null;
}

interface Caps {
  groups: number;
  flaky: number;
  evidence: number;
}

/**
 * The pull-request comment (layout A, the full report): a heading with the run's counts and what it was compared
 * with; the groups new in this pull request (with their evidence, collapsed) and those seen before on the default
 * branch; the flaky tests with their run strips; notes; the footer. `comparison` is `compareWithHistory`'s answer for
 * the result's latest run. Every string from a report sits in a code span (tables: `|` escaped) or a fenced block, so
 * nothing from a report renders as a link, image, mention or HTML; patterns are masked (`display`). Caps keep it
 * under `COMMENT_MAX_CHARS` (or `maxChars`): 10 groups per table, 10 flaky tests, evidence for 3 groups, then fewer
 * until it fits.
 */
export function exportComment(result: Result, comparison: HistoryComparison, options: CommentOptions = {}): string {
  const cap = (v: number | undefined, fallback: number) => (v === undefined || !Number.isFinite(v) ? fallback : Math.max(0, Math.floor(v)));
  // The smallest step (no table rows) is a few thousand characters at most, so any limit from MIN_CHARS holds.
  const limit = Math.max(MIN_CHARS, cap(options.maxChars, COMMENT_MAX_CHARS));
  const first: Caps = { groups: cap(options.maxGroups, 10), flaky: cap(options.maxFlaky, 10), evidence: cap(options.maxEvidence, 3) };
  const steps: Caps[] = [first, { ...first, evidence: Math.min(first.evidence, 1) }, { groups: 5, flaky: 5, evidence: 0 }, { groups: 1, flaky: 1, evidence: 0 }, { groups: 0, flaky: 0, evidence: 0 }];
  let md = "";
  for (const caps of steps) {
    md = renderComment(result, comparison, options, {
      groups: Math.min(caps.groups, first.groups),
      flaky: Math.min(caps.flaky, first.flaky),
      evidence: Math.min(caps.evidence, first.evidence),
    });
    if (md.length < limit) break;
  }
  return md;
}

function renderComment(result: Result, cmp: HistoryComparison, options: CommentOptions, caps: Caps): string {
  const suite = cleanSuite(options.suite);
  const branch = code(options.branch || "main", 100) || "`main`";
  const branchCell = cellCode(options.branch || "main", 100) || "`main`";
  const runUrl = safeUrl(options.runUrl);
  const inSummary = runUrl ? `in [the job summary](${runUrl})` : "in the job summary";
  const latest = result.runs[result.runs.length - 1] ?? null;
  const tests = latest ? result.tests.filter((t) => t.runId === latest.id) : [];
  const failed = tests.filter((t) => t.status === "failed").length;
  const ran = tests.filter((t) => t.status === "passed" || t.status === "flaky").length;
  const skipped = tests.filter((t) => t.status === "skipped").length;
  const byId = new Map(result.clusters.map((c) => [c.id, c]));
  const groups = cmp.clusters.flatMap((g) => {
    const c = byId.get(g.clusterId);
    return c ? [{ c, g }] : [];
  });
  const testsIn = (c: Cluster) => (latest ? (c.perRun.find((p) => p.runId === latest.id)?.tests ?? 0) : c.tests);

  // The helper frame of a group's example (built once for the groups shown).
  const testByKey = new Map<string, TestResult>();
  for (const t of tests) testByKey.set(t.key, t);
  const helperOf = (c: Cluster): string | null => {
    for (const ex of c.examples) {
      const a = testByKey.get(ex.testKey)?.attempts.find((x) => x.clusterId === c.id && x.helperFrame);
      if (a?.helperFrame) return a.helperFrame;
    }
    return null;
  };

  const out: string[] = [commentMarker(suite), `## CI Failure Triage · ${codeSpan(suite)}`, ""];

  // The heading line.
  const head: string[] = [];
  if (failed) {
    // Groups holding a failed test (a group of retry flakes only is listed, not counted here).
    const failedKeys = new Set(tests.filter((t) => t.status === "failed").map((t) => t.key));
    const failing = groups.filter((x) => x.c.testKeys.some((k) => failedKeys.has(k))).length;
    head.push(`${many(failed, "test")} failed in ${many(failing, "group")}`);
  } else if (latest?.didNotStart) head.push("The run did not start");
  else if (!ran) head.push(skipped ? `No test ran: ${num(skipped)} skipped` : "No test ran");
  else head.push(ran === 1 ? "The test passed" : `All ${many(ran, "test")} passed`);
  if (skipped && (ran || failed || latest?.didNotStart)) head.push(`${num(skipped)} skipped`);
  if (cmp.flaky.length) head.push(many(cmp.flaky.length, "flaky test"));
  if (cmp.newUnknownReason === null) head.push(`compared with the last ${many(cmp.comparedRuns, "run")} on ${branch}${cmp.smallSample ? " (small sample)" : ""}`);
  else if (cmp.newUnknownReason === "fingerprint-version" && cmp.comparedRuns)
    head.push(`compared with the last ${many(cmp.comparedRuns, "run")} on ${branch}; new groups not marked: that history was written by another engine version`);
  out.push(head.join(" · "), "");
  if (cmp.newUnknownReason === "empty") out.push(`No history on ${branch} yet: the next run on ${branch} starts it.`, "");

  // Errors outside tests (a test file that failed to load).
  if (latest?.runErrors.length) {
    out.push("### Errors outside tests", "");
    for (const e of latest.runErrors.slice(0, MAX_LISTED)) out.push(`- ${code(e.firstLine, MAX_PATTERN)}`);
    if (latest.runErrors.length > MAX_LISTED) out.push(`- …and ${num(latest.runErrors.length - MAX_LISTED)} more ${inSummary}`);
    out.push("");
  }

  // Groups: new and seen with history; one list without.
  const row = (c: Cluster, extra: string | null) => {
    const helper = helperOf(c);
    const pattern = `${cellCode(c.display, MAX_PATTERN)}${helper ? `<br>at ${cellCode(frameText(helper), MAX_FRAME)}` : ""}`;
    const n = testsIn(c);
    const retry = c.retryFlakeAttempts ? `, ${many(c.retryFlakeAttempts, "retry flake")}` : "";
    return `| ${c.rank} | ${pattern} | ${CATEGORY_NAMES[c.category]} | ${num(n)}${retry} |${extra === null ? "" : ` ${extra} |`}`;
  };
  const table = (list: Cluster[], extra: ((c: Cluster) => string) | null) => {
    out.push(extra ? `| # | Pattern | Category | Tests | On ${branchCell} |` : "| # | Pattern | Category | Tests |", extra ? "|---:|---|---|---|---|" : "|---:|---|---|---|");
    for (const c of list.slice(0, caps.groups)) out.push(row(c, extra ? extra(c) : null));
    out.push("");
    if (list.length > caps.groups) out.push(`…and ${many(list.length - caps.groups, "more group")} ${inSummary}.`, "");
  };
  const evidence = (list: Cluster[]) => {
    for (const c of list.slice(0, Math.min(caps.evidence, caps.groups))) {
      const own = c.examples.filter((e) => !latest || e.runId === latest.id);
      const examples = (own.length ? own : c.examples).slice(0, MAX_EXAMPLES);
      if (!examples.length) continue;
      out.push(`<details><summary>Group ${c.rank}: evidence (${many(examples.length, "example")})</summary>`, "");
      for (const ex of examples) {
        const name = code(ex.testName, MAX_NAME);
        const file = ex.file ? code(ex.file, MAX_NAME) : "";
        out.push(`Test${name ? ` ${name}` : ""}${file ? ` in ${file}` : ""}`, "", codeBlock(block(ex.message, MAX_EXAMPLE)), "");
      }
      out.push("</details>", "");
    }
  };

  if (groups.length) {
    if (cmp.newUnknownReason === null) {
      const fresh = groups.filter((x) => x.g.status === "new").map((x) => x.c);
      const seen = groups.filter((x) => x.g.status !== "new");
      if (fresh.length) {
        out.push(options.event === "push" ? "### New in this run" : "### New in this pull request", "");
        table(fresh, null);
        evidence(fresh);
      }
      if (seen.length) {
        const facts = new Map(seen.map((x) => [x.c.id, x.g]));
        out.push(`### Seen before on ${branch}`, "");
        table(
          seen.map((x) => x.c),
          (c) => {
            const g = facts.get(c.id)!;
            const since = g.firstSeenRunsAgo === 1 ? "since the last run" : `since ${many(g.firstSeenRunsAgo ?? 0, "run")} ago`;
            return `${num(g.failedRuns)} of ${many(cmp.comparedRuns, "run")}, ${since}`;
          },
        );
      }
    } else {
      const list = groups.map((x) => x.c);
      out.push("### Failure groups", "");
      table(list, null);
      evidence(list);
    }
  }

  // Flaky tests with their strips.
  if (cmp.flaky.length && caps.flaky > 0) {
    const width = cmp.comparedRuns + 1;
    out.push("### Flaky tests", "", `| Test | Why | Flaky | Last ${many(width, "run")} |`, "|---|---|---|---|");
    for (const f of cmp.flaky.slice(0, caps.flaky)) {
      const strip = f.strip.map((s) => (s ? SHAPE[s] : "·")).join("");
      out.push(`| ${cellCode(f.name, MAX_NAME)} | ${f.labels.map((l) => FLAKY_WHY[l]).join("; ")} | ${num(f.flakyRuns)} of ${many(f.ranRuns, "run")} | ${codeSpan(strip)} |`);
    }
    out.push("");
    if (cmp.flaky.length > caps.flaky) out.push(`…and ${many(cmp.flaky.length - caps.flaky, "more flaky test")} ${inSummary}.`, "");
    out.push("□ passed, ⬒ passed on a retry, ■ failed, · not run; oldest first, this run last.", "");
  } else if (cmp.flaky.length) out.push(`${many(cmp.flaky.length, "flaky test")} ${inSummary}.`, "");

  // Notes: the engine's own words, and files that were not read (their names in code).
  const notes = [...new Set(latest?.notices.map((n) => n.message) ?? [])].map((n) => `- ${escapeMarkdown(n)}`);
  for (const i of result.issues.slice(0, MAX_LISTED)) notes.push(`- ${code(i.file, MAX_NAME) || "A file"}: ${escapeMarkdown(i.message)}`);
  if (result.issues.length > MAX_LISTED) notes.push(`- …and ${many(result.issues.length - MAX_LISTED, "more file")} ${inSummary}`);
  if (notes.length) out.push("### Notes", "", ...notes, "");

  // Footer.
  const sent = options.portalPost
    ? "the run's counts and test results were sent to your TestStaff portal"
    : "nothing was sent to TestStaff";
  const lines = [`Fixed rules, no AI. The reports were read on this runner; ${sent}.`];
  if (options.attribution !== false) lines.push(ATTRIBUTION);
  out.push("---", "", `<sub>${lines.join("<br>")}</sub>`, "");
  return out.join("\n");
}
