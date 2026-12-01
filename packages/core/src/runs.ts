import { LIMITS, THRESHOLDS } from "./limits";
import { issueMessage, noticeMessage } from "./messages";
import type { Attempt, FileIssue, Format, Notice, NoticeCode, Run, Status, TestResult } from "./model";
import { normalizeAttempt, type RawAttempt } from "./normalize";
import type { ParsedReport, ParsedTest } from "./parse/types";
import { compareStrings, hash, testKey } from "./util";

/**
 * Runs: Playwright shards of one run are merged, duplicate tests within a run become attempts of
 * one test, and runs are ordered by the report's timestamp, else the file's lastModified, else the drop order.
 */

export interface LoadedReport {
  file: string;
  fileTime: number | null;
  dropIndex: number;
  contentHash: string;
  report: ParsedReport;
}

interface Group {
  members: LoadedReport[];
}

function shardGroups(loaded: LoadedReport[], mode: "auto" | "single"): Group[] {
  // One CI job is one run: every report it wrote (one XML per class or project, one JSON per shard) in one group.
  if (mode === "single") return loaded.length ? [{ members: [...loaded] }] : [];
  const groups: Group[] = [];
  const sharded = loaded
    .filter((l) => l.report.format === "playwright-json" && l.report.shard && l.report.startedAt !== null)
    .sort((a, b) => a.report.startedAt! - b.report.startedAt! || compareStrings(a.contentHash, b.contentHash));
  const inGroup = new Set<LoadedReport>();
  const open: { group: Group; total: number; currents: Set<number>; start: number; commit: string | null }[] = [];
  for (const l of sharded) {
    const { shard, startedAt, commit } = l.report;
    const g = open.find(
      (o) =>
        o.total === shard!.total &&
        !o.currents.has(shard!.current) &&
        startedAt! - o.start <= THRESHOLDS.shardWindowMs &&
        (o.commit === null || commit === null || o.commit === commit),
    );
    if (g) {
      g.group.members.push(l);
      g.currents.add(shard!.current);
      g.commit ??= commit;
    } else {
      const group = { members: [l] };
      groups.push(group);
      open.push({ group, total: shard!.total, currents: new Set([shard!.current]), start: startedAt!, commit });
    }
    inGroup.add(l);
  }
  for (const l of loaded) if (!inGroup.has(l)) groups.push({ members: [l] });
  return groups;
}

/** Merges duplicate entries of one test in one run (runners that write a testcase per attempt, merged reports). */
function combine(entries: ParsedTest[]): { test: ParsedTest; duplicate: boolean } {
  if (entries.length === 1) return { test: entries[0]!, duplicate: false };
  const ran = entries.filter((e) => e.status !== "skipped");
  const attempts: RawAttempt[] = [];
  for (const e of entries) for (const a of e.attempts) attempts.push({ ...a, index: attempts.length });
  let status: Status;
  if (!ran.length) status = "skipped";
  else {
    const last = ran[ran.length - 1]!;
    status = last.status === "failed" ? "failed" : attempts.length ? "flaky" : "passed";
  }
  let duration = 0;
  let haveDuration = false;
  for (const e of entries) {
    if (e.durationMs !== null) {
      duration += e.durationMs;
      haveDuration = true;
    }
  }
  const totalRuns = ran.reduce((n, e) => n + e.retries + 1, 0);
  const first = entries[0]!;
  return {
    test: {
      suite: first.suite,
      file: first.file,
      name: first.name,
      status,
      retries: status === "passed" || status === "skipped" ? 0 : Math.max(0, totalRuns - 1),
      durationMs: haveDuration ? duration : null,
      attempts,
    },
    duplicate: true,
  };
}

function notice(code: NoticeCode, detail?: string): Notice {
  return { code, message: noticeMessage(code, detail) };
}

export function buildRuns(loaded: LoadedReport[], mode: "auto" | "single" = "auto"): { runs: Run[]; tests: TestResult[]; issues: FileIssue[] } {
  const issues: FileIssue[] = [];
  const drafts: { run: Run; tests: TestResult[]; dropIndex: number }[] = [];

  for (const group of shardGroups(loaded, mode)) {
    const byShard = (a: LoadedReport, b: LoadedReport) => (a.report.shard?.current ?? 0) - (b.report.shard?.current ?? 0) || compareStrings(a.file, b.file);
    // One CI job's reports in the order they were written, so a re-run's later pass is a test's last word.
    const time = (l: LoadedReport) => l.report.startedAt ?? l.fileTime ?? Number.MAX_SAFE_INTEGER;
    const members = [...group.members].sort(mode === "single" ? (a, b) => time(a) - time(b) || byShard(a, b) : byShard);
    const id = "r" + hash(members.map((m) => m.contentHash).sort().join("|"));
    const format: Format = members[0]!.report.format;
    const starts = members.map((m) => m.report.startedAt).filter((t): t is number => t !== null);
    const startedAt = starts.length ? Math.min(...starts) : null;
    const fileTimes = members.map((m) => m.fileTime).filter((t): t is number => t !== null);
    const ends = members.map((m) => (m.report.startedAt !== null && m.report.durationMs !== null ? m.report.startedAt + m.report.durationMs : null));
    const durationMs =
      startedAt !== null && ends.every((e) => e !== null)
        ? Math.max(...(ends as number[])) - startedAt
        : members.length === 1
          ? members[0]!.report.durationMs
          : null;

    const byKey = new Map<string, ParsedTest[]>();
    for (const m of members) {
      for (const t of m.report.tests) {
        const key = testKey(t.suite, t.file, t.name);
        const list = byKey.get(key);
        if (list) list.push(t);
        else byKey.set(key, [t]);
      }
    }
    let duplicates = 0;
    const tests: TestResult[] = [];
    for (const [key, entries] of byKey) {
      const { test, duplicate } = combine(entries);
      if (duplicate) duplicates++;
      tests.push({
        runId: id,
        key,
        suite: test.suite,
        file: test.file,
        name: test.name,
        status: test.status,
        retries: test.retries,
        durationMs: test.durationMs,
        attempts: test.attempts.map((a) => normalizeAttempt(a, test.name)),
      });
    }
    tests.sort((a, b) => compareStrings(a.file, b.file) || compareStrings(a.name, b.name) || compareStrings(a.key, b.key));

    const runErrors: Attempt[] = members.flatMap((m) => m.report.runErrors).map((a, i) => normalizeAttempt({ ...a, index: i }, ""));
    const codes = new Set<NoticeCode>();
    for (const m of members) for (const c of m.report.notices) codes.add(c);
    if (tests.length) {
      codes.delete("empty-report");
      codes.delete("did-not-start");
    }
    if (!tests.length && runErrors.length) {
      codes.delete("empty-report");
      codes.add("did-not-start");
    }
    const notices = [...codes].sort().map((c) => notice(c));
    if (duplicates) notices.push(notice("duplicate-tests", `${duplicates} ${duplicates === 1 ? "test" : "tests"}`));

    const shards = members.length > 1 || members[0]!.report.shard ? members.map((m) => m.report.shard).filter((s) => s !== null) : [];
    let shardInfo: Run["shards"] = null;
    let single: Run["shard"] = null;
    if (shards.length === 1 && members.length === 1) single = shards[0]!;
    if (shards.length) {
      const total = shards[0]!.total;
      const present = [...new Set(shards.map((s) => s.current))].sort((a, b) => a - b);
      if (members.length > 1) shardInfo = { present, total };
      if (present.length < total) notices.push(notice("shards-missing", `shard${present.length === 1 ? "" : "s"} ${present.join(", ")} of ${total}`));
    }

    const count = (s: Status) => tests.filter((t) => t.status === s).length;
    const files = members.map((m) => m.file);
    drafts.push({
      dropIndex: Math.min(...members.map((m) => m.dropIndex)),
      tests,
      run: {
        id,
        label: [...files].sort(compareStrings).join(" + "),
        files,
        format,
        startedAt,
        fileTime: fileTimes.length ? Math.min(...fileTimes) : null,
        order: 0,
        orderSource: startedAt !== null ? "report" : fileTimes.length ? "file" : "drop",
        commit: members.map((m) => m.report.commit).find((c) => c !== null) ?? null,
        shard: single,
        shards: shardInfo,
        tests: tests.length,
        passed: count("passed"),
        failed: count("failed"),
        flaky: count("flaky"),
        skipped: count("skipped"),
        durationMs,
        runErrors,
        didNotStart: tests.length === 0 && runErrors.length > 0,
        notices,
      },
    });
  }

  // Default order: a time (report, else file) ascending, then the id; runs with no time after, in drop order.
  drafts.sort((a, b) => {
    const ta = a.run.startedAt ?? a.run.fileTime;
    const tb = b.run.startedAt ?? b.run.fileTime;
    if (ta !== null && tb !== null) return ta - tb || compareStrings(a.run.id, b.run.id);
    if (ta !== null) return -1;
    if (tb !== null) return 1;
    return a.dropIndex - b.dropIndex;
  });

  let kept = drafts;
  if (drafts.length > LIMITS.maxRuns) {
    const dropped = drafts.slice(0, drafts.length - LIMITS.maxRuns);
    kept = drafts.slice(drafts.length - LIMITS.maxRuns);
    for (const d of dropped) for (const f of d.run.files) issues.push({ file: f, code: "too-many-runs", message: issueMessage("too-many-runs") });
  }
  return { runs: kept.map((d) => d.run), tests: kept.flatMap((d) => d.tests), issues };
}

/** Applies an order: the visitor's run ids first (in their order), the rest after in the default order. */
export function orderRuns(runs: Run[], runOrder?: string[]): Run[] {
  let ordered = runs;
  if (runOrder?.length) {
    const pos = new Map(runOrder.map((id, i) => [id, i]));
    const listed = runs.filter((r) => pos.has(r.id)).sort((a, b) => pos.get(a.id)! - pos.get(b.id)!);
    const rest = runs.filter((r) => !pos.has(r.id));
    ordered = [...listed, ...rest].map((r) => (pos.has(r.id) ? { ...r, orderSource: "visitor" as const } : r));
  }
  return ordered.map((r, i) => ({ ...r, order: i }));
}
