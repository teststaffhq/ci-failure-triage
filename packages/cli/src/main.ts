import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";

import {
  analyze,
  appendHistory,
  cleanSuite,
  compareWithHistory,
  emptyHistory,
  ENGINE_VERSION,
  exportJson,
  exportMarkdown,
  exportPrompt,
  historyEntry,
  parseHistory,
  serializeHistory,
  type History,
  type HistoryComparison,
  type Result,
} from "@teststaff/ci-failure-triage-core";

import { readArgs, UsageError, USAGE, type Options } from "./args";
import { ciCommit, ciRunId, ciRunUrl, type Env } from "./ci-env";
import { MAX_FOUND_FILES, readInputs, resolveInputs } from "./inputs";
import { postRun, type Fetch } from "./post";
import { buildSummaryRequest, dryRunText, hasSomethingToSummarize, requestSummary, summaryMarkdown, summaryText, type SummaryDeps } from "./summary/index";
import { renderText, safe } from "./text";

/**
 * The command. No network, except `post.ts` when --post-to-teststaff is given and `summary/` when a --summary-provider
 * is set: everything else reads files, calls the engine and writes files or standard output. Report text goes only to
 * the user's own terminal or file (or, as the redacted prompt, to the model the user names); messages about the
 * tool's own errors are its own words (a parser's message is never quoted).
 */

export const CLI_VERSION = "1.2.0";

export interface Io {
  stdout: (text: string) => void;
  stderr: (text: string) => void;
  env: Env;
  cwd: string;
  /** Tests only: the post's fetch and sleep. */
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  /** Tests replace the summary's network calls. */
  summaryDeps?: SummaryDeps;
}

export const EXIT = { ok: 0, failOn: 1, usage: 2 } as const;

const HISTORY_PROBLEM: Record<string, string> = {
  "too-large": "is too large to be a history file",
  malformed: "is not a CI Failure Triage history file",
  "unsupported-schema": "was written in a format this version does not read; delete it or use another file",
};

async function readHistory(path: string, suite: string | null, io: Io): Promise<History | UsageError> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return emptyHistory(cleanSuite(suite));
    return new UsageError(`The history file ${path} could not be read.`);
  }
  const parsed = parseHistory(text);
  if (!parsed.history) return new UsageError(`The history file ${path} ${HISTORY_PROBLEM[parsed.problem]}.`);
  if (parsed.droppedRuns) io.stderr(`warning: ${parsed.droppedRuns} run(s) in the history file failed its check and were left out.\n`);
  if (suite !== null && cleanSuite(suite) !== parsed.history.suite) {
    return new UsageError(`The history file ${path} belongs to the suite "${parsed.history.suite}", not "${cleanSuite(suite)}".`);
  }
  return parsed.history;
}

/** Writes next to the target, then renames, so an interrupted run never leaves half a file. */
async function writeAtomic(path: string, text: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  try {
    await writeFile(tmp, text, "utf8");
    await rename(tmp, path);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

function render(result: Result, opts: Options, suite: string | null, comparison: HistoryComparison | null, posted: boolean, summaryHost: string | null): string {
  if (opts.prompt) return exportPrompt(result, { includeTestNames: opts.promptTestNames });
  if (opts.format === "markdown") return exportMarkdown(result, { attribution: opts.attribution });
  if (opts.format === "json") return exportJson(result, { attribution: opts.attribution }) + "\n";
  return renderText(result, { suite, comparison, posted, summaryHost });
}

export async function main(argv: string[], io: Io): Promise<number> {
  let opts: Options;
  try {
    opts = readArgs(argv, io.env);
  } catch (e) {
    if (!(e instanceof UsageError)) throw e;
    io.stderr(`ci-failure-triage: ${e.message}\nRun ci-failure-triage --help for the options.\n`);
    return EXIT.usage;
  }
  if (opts.help) {
    io.stdout(USAGE);
    return EXIT.ok;
  }
  if (opts.version) {
    io.stdout(`${CLI_VERSION} (engine ${ENGINE_VERSION})\n`);
    return EXIT.ok;
  }
  const usage = (message: string) => {
    io.stderr(`ci-failure-triage: ${message}\n`);
    return EXIT.usage;
  };

  const historyPath = opts.history ? resolve(io.cwd, opts.history) : null;
  const outPath = opts.out ? resolve(io.cwd, opts.out) : null;
  if (historyPath && outPath && (process.platform === "win32" ? historyPath.toLowerCase() === outPath.toLowerCase() : historyPath === outPath)) {
    return usage("--out and --history must be different files.");
  }

  // Inputs.
  // The history and output files are never read as reports, even inside a folder or pattern given.
  const { files, missing, truncated } = await resolveInputs(opts.paths, io.cwd, [historyPath, outPath].filter((p): p is string => p !== null));
  for (const m of missing) io.stderr(`warning: no report found at ${safe(m, 400)}\n`);
  for (const t of truncated) io.stderr(`warning: ${safe(t, 400)} holds more than ${MAX_FOUND_FILES} reports; the rest were not read.\n`);
  const { inputs, skipped } = await readInputs(files);
  for (const s of skipped) {
    const why = s.reason === "unreadable" ? "could not be read" : s.reason === "too-large" ? "is larger than the engine reads" : "is past the engine's total size limit";
    io.stderr(`warning: ${safe(s.path, 400)} ${why}; skipped.\n`);
  }
  if (!inputs.length) return usage("No report file could be read.");

  // Runs: a directory, a pattern or a history means one CI job, so one run; files named one by one follow the page.
  const runs = opts.runs ?? (opts.history || files.some((f) => f.via !== "file") ? "single" : "auto");
  const result = await analyze(inputs, { runs, ...(opts.commit ? { commit: opts.commit } : {}) });
  for (const i of result.issues) io.stderr(`warning: ${safe(i.file, 400)}: ${i.message}\n`);
  if (!result.runs.length) return usage("None of the files is a report this tool reads.");

  // History: compare, then add this run.
  let comparison: HistoryComparison | null = null;
  let suite = opts.suite;
  if (historyPath) {
    const history = await readHistory(historyPath, opts.suite, io);
    if (history instanceof UsageError) return usage(history.message);
    suite = history.suite;
    const latest = result.runs[result.runs.length - 1]!;
    // --commit, else the CI's (on a GitHub pull request, its head), else the reports' own: a reporter in a pull
    // request job may record the merge commit.
    const commit = opts.commit ?? ciCommit(io.env) ?? latest.commit;
    const id = opts.runId ?? ciRunId(io.env) ?? latest.id;
    if (result.runs.length > 1) io.stderr(`warning: ${result.runs.length} runs read; the history compares and records the latest one (--runs single reads all as one).\n`);
    comparison = compareWithHistory(result, history, { window: opts.historyRuns, excludeId: id, commit });
    if (opts.historyWrite) {
      const next = appendHistory(history, historyEntry(result, { id, commit, at: Date.now() }));
      try {
        await writeAtomic(historyPath, serializeHistory(next));
      } catch {
        io.stderr(`warning: the history file ${opts.history} could not be written.\n`);
      }
    }
  }

  // The portal post (only when asked), before the output so its footer says whether the run was sent. A failure is
  // a warning, never an exit code.
  let posted = false;
  if (opts.postToTestStaff) {
    const key = io.env["TESTSTAFF_API_KEY"]?.trim() ?? "";
    if (!key) io.stderr("warning: --post-to-teststaff: TESTSTAFF_API_KEY is not set; nothing was sent.\n");
    else {
      try {
        const latest = result.runs[result.runs.length - 1]!;
        const outcome = await postRun({
          result,
          suite: suite ?? "tests",
          commit: opts.commit ?? ciCommit(io.env),
          runUrl: ciRunUrl(io.env),
          runId: opts.runId ?? ciRunId(io.env) ?? latest.id,
          key,
          base: opts.teststaffUrl,
          warn: (m) => io.stderr(`warning: ${m}\n`),
          info: (m) => io.stderr(`${m}\n`),
          ...(io.fetch ? { fetch: io.fetch } : {}),
          ...(io.sleep ? { sleep: io.sleep } : {}),
        });
        posted = outcome.ok;
      } catch {
        io.stderr("warning: the post to TestStaff stopped on an unexpected error; the exit code is unchanged.\n");
      }
    }
  }

  // Output.
  // The optional summary by the user's model: added after the report, or (dry run) the request printed after it.
  const built = opts.summary && hasSomethingToSummarize(result) ? buildSummaryRequest(result, opts.summary, "SUMMARY_API_KEY", io.env) : null;
  if (opts.summary && !built) io.stderr("note: no test failed or flaked, so no summary was requested.\n");
  if (built && !built.ok) io.stderr(`warning: summary: ${built.warning} No summary was requested.\n`);
  const summaryReq = built?.ok ? built.request : null;
  const sending = opts.summary !== null && summaryReq !== null && !opts.summary.dryRun;
  let text = render(result, opts, suite, comparison, posted, sending ? summaryReq.host : null);
  let dryRun: string | null = null;
  if (opts.summary && summaryReq) {
    if (opts.summary.dryRun) dryRun = dryRunText(summaryReq, opts.summary);
    else {
      io.stderr(`Sending ${summaryReq.body.length} characters to ${summaryReq.host} for the summary.\n`);
      const out = await requestSummary(summaryReq, opts.summary, io.summaryDeps);
      if (out.ok) text += "\n" + (opts.format === "markdown" ? summaryMarkdown(out.text, opts.summary) : summaryText(out.text, opts.summary));
      else io.stderr(`warning: summary: ${out.warning}\n`);
    }
  }
  if (outPath) {
    try {
      await writeAtomic(outPath, text);
    } catch {
      return usage(`The output file ${opts.out} could not be written.`);
    }
  } else io.stdout(text);
  if (dryRun) io.stdout(`\n${dryRun}`);

  // Exit code.
  if (opts.failOn === "failures" && (result.summary.failed_tests > 0 || result.runs.some((r) => r.didNotStart))) return EXIT.failOn;
  if (opts.failOn === "new-groups") {
    if (comparison?.newUnknownReason) io.stderr("note: --fail-on new-groups: new groups cannot be told without comparable history; not failing.\n");
    else if (comparison && comparison.newGroups > 0) return EXIT.failOn;
  }
  return EXIT.ok;
}
