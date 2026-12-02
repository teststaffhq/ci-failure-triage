import type { Category, Cluster, HistoryComparison, HistoryStatus, Result } from "@teststaff/ci-failure-triage-core";
import { LABEL_NAMES } from "@teststaff/ci-failure-triage-core";

/**
 * The terminal report: a summary line, the failure groups (category, tests, pattern, helper frame, an example), the
 * flaky tests with their counts, the notes. Every string from a report has its control characters replaced first,
 * so a report cannot move the cursor, change colours or rewrite the terminal's title.
 */

const CATEGORY_SHORT: Record<Category, string> = {
  timeout: "Timeout",
  "element-not-found": "Element",
  assertion: "Assertion",
  network: "Network",
  snapshot: "Snapshot",
  auth: "Auth",
  crash: "Crash",
  hook: "Hook",
  "code-error": "Code error",
  other: "Other",
};

/** □ passed · ⬒ passed on a retry · ■ failed · · not run (skipped or absent): the portal's shapes. */
const SHAPE: Record<HistoryStatus, string> = { P: "□", R: "⬒", F: "■", S: "·" };

const MAX_LINE = 160;
const MAX_GROUPS = 15;
const MAX_FLAKY = 20;

/** Control characters (C0, DEL, C1) become spaces; long text is cut. */
export function safe(text: string, max = MAX_LINE): string {
  // eslint-disable-next-line no-control-regex
  const t = text.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, " ").trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

function pad(text: string, width: number): string {
  return text.length >= width ? `${text} ` : text + " ".repeat(width - text.length);
}

/** `fn@file.ts` → `at fn (file.ts)`. */
function frameText(frame: string): string {
  const at = frame.lastIndexOf("@");
  return at > 0 ? `at ${frame.slice(0, at)} (${frame.slice(at + 1)})` : `at ${frame}`;
}

function helperOf(result: Result, c: Cluster): string | null {
  const ex = c.examples[0];
  if (!ex) return null;
  const test = result.tests.find((t) => t.key === ex.testKey && t.runId === ex.runId);
  return test?.attempts.find((a) => a.clusterId === c.id && a.helperFrame)?.helperFrame ?? null;
}

export interface TextOptions {
  suite: string | null;
  comparison: HistoryComparison | null;
  /** The run was sent to the TestStaff portal: the footer says what went. */
  posted?: boolean;
  /** "action": the GitHub Action's log, where the comment and the cache also leave the runner. */
  footer?: "cli" | "action";
  /** Where the optional model summary sends the redacted prompt (the footer says so); null when nothing is sent. */
  summaryHost?: string | null;
}

export function renderText(result: Result, options: TextOptions): string {
  const s = result.summary;
  const out: string[] = [];
  const head = [`CI Failure Triage`];
  if (options.suite) head.push(safe(options.suite, 64));
  head.push(plural(s.runs, "run"), plural(s.tests, "test"));
  if (s.failed_tests) head.push(`${s.failed_tests} failed in ${plural(s.groups, "group")}`);
  else head.push("none failed");
  const flakyCount = options.comparison ? options.comparison.flaky.length : s.flaky_tests;
  if (flakyCount) head.push(`${flakyCount} flaky`);
  if (!options.comparison && s.intermittent_tests) head.push(`${s.intermittent_tests} intermittent`);
  out.push(head.join(" · "));

  const cmp = options.comparison;
  if (cmp) {
    if (cmp.newUnknownReason === "empty") out.push("No history yet: this run starts it");
    else if (cmp.newUnknownReason === "fingerprint-version")
      out.push(`Compared with the last ${plural(cmp.comparedRuns, "run")}; new groups not marked (the history was written by another engine version)`);
    else out.push(`Compared with the last ${plural(cmp.comparedRuns, "run")}${cmp.smallSample ? " (small sample)" : ""}: ${plural(cmp.newGroups, "new group")}`);
  }
  if (result.headline) out.push(result.headline);
  out.push("");

  const didNotStart = result.runs.filter((r) => r.runErrors.length);
  if (didNotStart.length) {
    out.push("Errors outside tests");
    for (const r of didNotStart) {
      out.push(`  ${safe(r.label)}${r.didNotStart ? " (did not start)" : ""}`);
      for (const e of r.runErrors.slice(0, 3)) out.push(`    ${safe(e.firstLine)}`);
    }
    out.push("");
  }

  if (result.clusters.length) {
    const cmpById = new Map(cmp?.clusters.map((c) => [c.clusterId, c]) ?? []);
    const indent = " ".repeat(2 + 3 + 15 + 9);
    for (const c of result.clusters.slice(0, MAX_GROUPS)) {
      const tests = plural(c.tests, "test");
      out.push(`  ${pad(String(c.rank), 3)}${pad(CATEGORY_SHORT[c.category], 15)}${pad(tests, 9)}${safe(c.display)}`);
      const helper = helperOf(result, c);
      if (helper) out.push(`${indent}${safe(frameText(helper))}`);
      const facts: string[] = [];
      if (result.runs.length > 1) facts.push(`in ${c.runs} of ${plural(result.runs.length, "run")}`);
      if (c.retryFlakeAttempts) facts.push(plural(c.retryFlakeAttempts, "retry flake"));
      const h = cmpById.get(c.id);
      if (h?.status === "new") facts.push("new: not in the compared runs");
      else if (h?.status === "seen") facts.push(`seen before: ${h.failedRuns} of ${plural(cmp!.comparedRuns, "run")}, since ${plural(h.firstSeenRunsAgo!, "run")} ago`);
      else if (!cmp && c.newInLatest) facts.push("new in the latest run");
      const ex = c.examples[0];
      if (ex) facts.push(`e.g. ${safe(ex.testName, 100)}`);
      if (facts.length) out.push(`${indent}${facts.join(" · ")}`);
    }
    if (result.clusters.length > MAX_GROUPS) out.push(`  …and ${plural(result.clusters.length - MAX_GROUPS, "more group")} (--format markdown or json lists them all)`);
    out.push("");
  }

  if (cmp) {
    if (cmp.flaky.length) {
      out.push("Flaky (passed on a retry, or failed and passed on one commit)");
      const width = Math.min(60, Math.max(...cmp.flaky.slice(0, MAX_FLAKY).map((f) => safe(f.name, 60).length)) + 2);
      for (const f of cmp.flaky.slice(0, MAX_FLAKY)) {
        const strip = f.strip.map((x) => (x ? SHAPE[x] : "·")).join("");
        out.push(`  ${pad(safe(f.name, 60), width)}${f.flakyRuns} of ${plural(f.ranRuns, "run")}  ${strip}`);
      }
      if (cmp.flaky.length > MAX_FLAKY) out.push(`  …and ${cmp.flaky.length - MAX_FLAKY} more`);
      out.push("  □ passed  ⬒ passed on a retry  ■ failed  · not run (oldest first, this run last)", "");
    }
  } else if (result.flaky.length) {
    out.push("Flaky and intermittent");
    const width = Math.min(60, Math.max(...result.flaky.slice(0, MAX_FLAKY).map((f) => safe(f.name, 60).length)) + 2);
    for (const f of result.flaky.slice(0, MAX_FLAKY)) out.push(`  ${pad(safe(f.name, 60), width)}${LABEL_NAMES[f.primary]}: ${safe(f.text)}`);
    if (result.flaky.length > MAX_FLAKY) out.push(`  …and ${result.flaky.length - MAX_FLAKY} more`);
    out.push("");
  }

  const notes = [...new Set(result.runs.flatMap((r) => r.notices.map((n) => n.message)))];
  if (notes.length) {
    out.push("Notes");
    for (const n of notes) out.push(`  ${safe(n, 400)}`);
    out.push("");
  }
  // What left the machine: the portal post and the summary's prompt, each only when the user asked for it.
  const posted = options.posted ? " The run's counts and test results were sent to your TestStaff portal." : "";
  const summary = options.summaryHost ? ` The redacted prompt (patterns and counts) goes to ${safe(options.summaryHost, 200)} for your model's summary.` : "";
  const rules = options.summaryHost ? "Fixed rules, no AI, for the groups." : "Fixed rules, no AI.";
  if (options.footer === "action") out.push(`${rules}${posted}${summary}`);
  else if (!posted && !summary) out.push("Fixed rules, no AI. Nothing left this machine.");
  else if (!summary) out.push("Fixed rules, no AI. The run's counts and test results were sent to your TestStaff portal; nothing else left this machine.");
  else out.push(`${rules}${posted}${summary}`);
  return out.join("\n") + "\n";
}
