import { randomUUID } from "node:crypto";
import { access, mkdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import {
  analyze,
  appendHistory,
  COMMENT_MAX_CHARS,
  commentMarker,
  compareWithHistory,
  emptyHistory,
  ENGINE_VERSION,
  exportComment,
  exportJson,
  exportMarkdown,
  historyEntry,
  parseHistory,
  serializeHistory,
  type History,
  type HistoryComparison,
  type Result,
} from "@teststaff/ci-failure-triage-core";

import { ciCommit, ciRunId, type Env } from "../../packages/cli/src/ci-env";
import { MAX_FOUND_FILES, readInputs, resolveInputs } from "../../packages/cli/src/inputs";
import { postRun } from "../../packages/cli/src/post";
import type { AnthropicLoader } from "../../packages/cli/src/summary/anthropic";
import { buildSummaryRequest, dryRunText, hasSomethingToSummarize, requestSummary, summaryMarkdown } from "../../packages/cli/src/summary/index";
import { renderText, safe } from "../../packages/cli/src/text";
import { GitHub, GitHubError, upsertComment, type CommentOutcome, type Fetch } from "./github";
import { InputError, readActionInputs, type ActionInputs } from "./inputs";

/**
 * The Action's run: read the inputs, restore the history from the Actions cache, analyse the job's reports as one
 * run, compare, ask the user's own model for a summary (only when `summary-provider` is set), write the job summary and
 * the report file, comment on the pull request, save the history (pushes to the default branch), set the outputs, and
 * fail only when `fail-on` says so. Everything GitHub-specific comes in
 * through `Deps`, so the tests run it with a stubbed API and cache.
 */

export const ACTION_VERSION = "1.2.1";

export interface Cache {
  /** False where the runner has no cache service (some GitHub Enterprise Server setups). */
  available(): boolean;
  /** What the runner's cache mode allows (`ACTIONS_CACHE_MODE`). */
  readable(): boolean;
  writable(): boolean;
  /** The key that matched, or undefined when there is none; throws when the restore failed. */
  restore(paths: string[], key: string, restoreKeys: string[]): Promise<string | undefined>;
  /** The cache id, -1 when it was not saved (the toolkit logs why). */
  save(paths: string[], key: string): Promise<number>;
}

export interface Deps {
  /** An input's value, "" when not set. */
  getInput(name: string): string;
  env: Env;
  info(message: string): void;
  warning(message: string): void;
  setOutput(name: string, value: string): void;
  setFailed(message: string): void;
  writeSummary(markdown: string): Promise<void>;
  cache: Cache;
  /** GitHub's API (the comment) and, with `teststaff-api-key`, TestStaff's ingest endpoint. */
  fetch: Fetch;
  /** Masks a value in the rest of the job's log (`core.setSecret`). */
  setSecret(value: string): void;
  /** Tests only: the portal post's wait before its one retry. */
  sleep?: (ms: number) => Promise<void>;
  /** Loads Anthropic's SDK for the summary (bundled); tests pass a stand-in. */
  loadAnthropic?: AnthropicLoader;
}

export interface RunReport {
  comment: CommentOutcome | "skipped" | "failed" | null;
  historySaved: boolean;
  /** The portal post: null when off (no `teststaff-api-key`). */
  posted: boolean | null;
  /** The model summary: added to the summary and comment, printed (dry run), not needed, skipped or failed. */
  summary: "added" | "dry-run" | "nothing-to-summarize" | "skipped" | "failed" | null;
}

/** History files live here, relative to the workspace (the cache's path; the same on every runner). */
const HISTORY_DIR = ".ci-failure-triage";
/** A step's job summary may hold 1 MiB; the full report is left out above this. */
const SUMMARY_MAX_BYTES = 1_000_000;
/** The summary's comparison part, in characters (up to 3 bytes each). */
const SUMMARY_TOP_CHARS = 300_000;
const KEY_PREFIX = "ci-failure-triage-v1";
/** GitHub's limit for a comment is 65,536 characters; this keeps a margin (lengths are counted in UTF-16 units). */
const GITHUB_COMMENT_MAX = 65_000;

const FORK_MESSAGE =
  "This job's token cannot comment on the pull request (a pull request from a fork gets a read-only token, or the workflow lacks `permissions: pull-requests: write`). The report is in the job summary.";

interface EventPayload {
  pull_request?: { number?: unknown } | null;
  repository?: { default_branch?: unknown } | null;
}

async function readEvent(env: Env): Promise<EventPayload> {
  const path = env["GITHUB_EVENT_PATH"];
  if (!path) return {};
  try {
    const v = JSON.parse(await readFile(path, "utf8")) as unknown;
    return v && typeof v === "object" ? (v as EventPayload) : {};
  } catch {
    return {};
  }
}

/** Report text in the log: inside a stop-commands block, so a line from a report can never act as a workflow command. */
function logReport(d: Deps, text: string): void {
  const token = randomUUID();
  d.info(`::stop-commands::${token}`);
  for (const line of text.trimEnd().split("\n")) d.info(line);
  d.info(`::${token}::`);
}

/**
 * The comment: the report, capped so that the summary section after it still fits GitHub's limit (a comment over
 * 65,536 characters is refused whole). `render` returns the report within `maxChars`.
 */
export function commentBody(render: (maxChars: number) => string, summarySection: string): string {
  return render(Math.min(COMMENT_MAX_CHARS, GITHUB_COMMENT_MAX - summarySection.length)) + summarySection;
}

function worthy(result: Result): boolean {
  const latest = result.runs[result.runs.length - 1];
  if (!latest) return false;
  return latest.didNotStart || result.tests.some((t) => t.runId === latest.id && (t.status === "failed" || t.status === "flaky"));
}

function failedInLatest(result: Result): number {
  const latest = result.runs[result.runs.length - 1];
  return latest ? result.tests.filter((t) => t.runId === latest.id && t.status === "failed").length : 0;
}

export async function run(d: Deps): Promise<RunReport> {
  const report: RunReport = { comment: null, historySaved: false, posted: null, summary: null };
  let inputs: ActionInputs;
  try {
    inputs = readActionInputs(d.getInput);
  } catch (e) {
    if (!(e instanceof InputError)) throw e;
    d.setFailed(e.message);
    return report;
  }
  // A key passed some other way than a secret is masked too.
  if (inputs.teststaffKey) d.setSecret(inputs.teststaffKey);
  if (inputs.summary?.apiKey) d.setSecret(inputs.summary.apiKey);
  const env = d.env;
  const workspace = env["GITHUB_WORKSPACE"] || process.cwd();
  const event = await readEvent(env);
  const eventName = env["GITHUB_EVENT_NAME"] ?? "";
  const prNumber = eventName.startsWith("pull_request") && typeof event.pull_request?.number === "number" ? event.pull_request.number : null;
  const defaultBranch = typeof event.repository?.default_branch === "string" && event.repository.default_branch ? event.repository.default_branch : null;
  const suite = inputs.suite;
  d.info(`CI Failure Triage ${ACTION_VERSION} (engine ${ENGINE_VERSION}) · suite ${suite}`);

  // The commit (a pull request's head, not its merge commit) and this run's id (a re-run is a second run).
  const commit = ciCommit(env);
  const runId = ciRunId(env);

  // History from the cache: the newest entry of this suite in the caches this run can read.
  const historyRel = `${HISTORY_DIR}/history-${suite}.json`;
  const historyAbs = join(workspace, historyRel);
  const prefix = `${KEY_PREFIX}-${suite}-`;
  const key = `${prefix}${runId ?? `local-${Date.now()}`}`;
  let history: History = emptyHistory(suite);
  // Saving is safe only when the history was read: else a save would replace it with this run alone.
  let historyRead = false;
  const cacheOk = d.cache.available();
  const historyExisted = await access(historyAbs).then(
    () => true,
    () => false,
  );
  if (!cacheOk) d.warning("The Actions cache is not available on this runner: the run is not compared with earlier runs.");
  else if (!d.cache.readable()) d.warning("This job may not read the Actions cache (ACTIONS_CACHE_MODE): the run is not compared with earlier runs, and the history is not saved.");
  else {
    try {
      const hit = await d.cache.restore([historyRel], key, [prefix]);
      if (hit) {
        const parsed = parseHistory(await readFile(historyAbs, "utf8"));
        if (!parsed.history) d.warning(`The history in the cache could not be read (${parsed.problem}); starting a new one.`);
        else if (parsed.history.suite !== suite) d.warning("The history in the cache belongs to another suite; starting a new one.");
        else {
          history = parsed.history;
          historyRead = true;
          if (parsed.droppedRuns) d.warning(`${parsed.droppedRuns} run(s) in the cached history failed its check and were left out.`);
          d.info(`History: ${history.runs.length} run(s) from the cache.`);
        }
      } else {
        historyRead = true;
        d.info("No history in the cache yet.");
      }
    } catch {
      d.warning("The history could not be restored from the Actions cache: the run is not compared with earlier runs, and it is not saved (that would replace the history with this run alone).");
    }
  }

  try {
    // The job's reports, as one run.
    const { files, missing, truncated } = await resolveInputs(inputs.reports, workspace, [historyAbs]);
    for (const m of missing) d.warning(`No report found at ${safe(m, 400)}.`);
    for (const t of truncated) d.warning(`${safe(t, 400)} holds more than ${MAX_FOUND_FILES} reports; the rest were not read.`);
    const { inputs: read, skipped } = await readInputs(files);
    for (const s of skipped) d.warning(`${safe(s.path, 400)} was skipped (${s.reason}).`);
    const result = read.length ? await analyze(read, { runs: "single", ...(commit ? { commit } : {}) }) : null;
    for (const i of result?.issues ?? []) d.warning(`${safe(i.file, 400)}: ${i.message}`);
    if (!result || !result.runs.length) {
      const msg = "No test report could be read, so there is nothing to triage. Check the `reports` input and that the tests wrote their report.";
      d.warning(msg);
      await d.writeSummary(`## CI Failure Triage · \`${suite}\`\n\n${msg}\n`).catch(() => undefined);
      for (const o of ["failed-tests", "groups", "new-groups", "flaky-tests", "report-json"]) d.setOutput(o, "");
      if (inputs.failOn === "failures") d.setFailed("No test report was read (fail-on: failures).");
      return report;
    }

    const cmp: HistoryComparison = compareWithHistory(result, history, { window: inputs.historyRuns, excludeId: runId, commit });

    const branch = defaultBranch ?? "main";
    const kind = prNumber !== null ? "pull_request" : "push";
    const server = env["GITHUB_SERVER_URL"];
    const repo = env["GITHUB_REPOSITORY"];
    const runUrl = server && repo && env["GITHUB_RUN_ID"] ? `${server}/${repo}/actions/runs/${env["GITHUB_RUN_ID"]}` : null;

    // The portal post (only with teststaff-api-key), before the log, the summary and the comment, whose footers say
    // whether the run was sent. A failure is a warning: never the step's result.
    if (inputs.teststaffKey !== "") {
      const outcome = await postRun({
        keyName: 'The input "teststaff-api-key"',
        result,
        suite,
        commit,
        runUrl,
        runId: runId ?? result.runs[result.runs.length - 1]!.id,
        key: inputs.teststaffKey,
        base: inputs.teststaffUrl,
        warn: (m) => d.warning(m),
        info: (m) => d.info(m),
        fetch: d.fetch,
        ...(d.sleep ? { sleep: d.sleep } : {}),
      });
      report.posted = outcome.ok;
    }
    const portalPost = report.posted === true;
    // The optional summary by the user's own model: the redacted prompt goes from this runner straight to the
    // provider the user named (nothing to TestStaff); the answer is added, fenced, after the rest.
    const s = inputs.summary;
    const built = s && hasSomethingToSummarize(result) ? buildSummaryRequest(result, s, "the summary-api-key input", env) : null;
    const summaryReq = built?.ok ? built.request : null;
    const noKey = s?.provider === "anthropic" && !s.apiKey && !env["ANTHROPIC_API_KEY"] && !env["ANTHROPIC_AUTH_TOKEN"];
    const sending = s !== null && summaryReq !== null && !s.dryRun && !noKey;
    logReport(d, renderText(result, { suite, comparison: cmp, posted: portalPost, summaryHost: sending ? summaryReq.host : null, footer: "action" }));

    let summarySection = "";
    if (s && !built) {
      d.info("No test failed or flaked: no summary was requested.");
      report.summary = "nothing-to-summarize";
    } else if (built && !built.ok) {
      d.warning(`Summary: ${built.warning} No summary was requested.`);
      report.summary = "failed";
    } else if (s && summaryReq) {
      if (s.dryRun) {
        logReport(d, dryRunText(summaryReq, s));
        report.summary = "dry-run";
      } else if (noKey) {
        d.warning("No key for the summary: the summary-api-key input is empty (a pull request from a fork gets no secrets). The report has no summary.");
        report.summary = "skipped";
      } else {
        d.info(`Sending ${summaryReq.body.length} characters to ${summaryReq.host} for the summary.`);
        const out = await requestSummary(summaryReq, s, { fetch: d.fetch, ...(d.loadAnthropic ? { loadAnthropic: d.loadAnthropic } : {}) });
        if (out.ok) {
          summarySection = `\n${summaryMarkdown(out.text, s)}`;
          report.summary = "added";
        } else {
          d.warning(`Summary: ${out.warning}`);
          report.summary = "failed";
        }
      }
    }

    // Job summary: the comparison with larger caps (and the model's summary), then the full Markdown export.
    const top = exportComment(result, cmp, { suite, attribution: inputs.attribution, branch, event: kind, runUrl: null, portalPost, maxGroups: 100, maxFlaky: 100, maxEvidence: 10, maxChars: SUMMARY_TOP_CHARS });
    const full = exportMarkdown(result, { attribution: false, maxGroups: result.clusters.length });
    const tooLarge = "The full report is too large for the job summary: it is in the file the `report-json` output names.";
    let summary = `${top}${summarySection}\n<details><summary>Full report</summary>\n\n${full}\n</details>\n`;
    if (Buffer.byteLength(summary) > SUMMARY_MAX_BYTES) summary = `${top}${summarySection}\n${tooLarge}\n`;
    if (Buffer.byteLength(summary) > SUMMARY_MAX_BYTES) {
      const small = exportComment(result, cmp, { suite, attribution: inputs.attribution, branch, event: kind, runUrl: null, portalPost });
      summary = `${small}${summarySection}\n${tooLarge}\n`;
    }
    try {
      await d.writeSummary(summary);
    } catch {
      d.warning("The job summary could not be written.");
    }

    // The engine's JSON, for later steps.
    const jsonPath = join(env["RUNNER_TEMP"] || tmpdir(), `ci-failure-triage-${suite}.json`);
    try {
      await writeFile(jsonPath, exportJson(result, { attribution: inputs.attribution }) + "\n", "utf8");
    } catch {
      d.warning("The report-json file could not be written.");
    }

    // The pull-request comment: one per suite, edited in place.
    if (prNumber !== null && inputs.comment !== "never") {
      if (!inputs.token) {
        d.warning("No github-token: the report is in the job summary only.");
        report.comment = "skipped";
      } else {
        const gh = new GitHub({ token: inputs.token, apiUrl: env["GITHUB_API_URL"] || "https://api.github.com", repository: repo ?? "", fetch: d.fetch });
        const body = commentBody((maxChars) => exportComment(result, cmp, { suite, attribution: inputs.attribution, branch, event: "pull_request", runUrl, portalPost, maxChars }), summarySection);
        try {
          report.comment = await upsertComment(gh, { issue: prNumber, marker: commentMarker(suite), body, onlyIfWorthy: inputs.comment === "auto", worthy: worthy(result) });
          d.info(
            report.comment === "created"
              ? "Commented on the pull request."
              : report.comment === "updated"
                ? "Updated this suite's comment on the pull request."
                : "No failures or retry flakes in this run: no comment needed.",
          );
        } catch (e) {
          report.comment = "failed";
          if (e instanceof GitHubError && (e.status === 403 || e.status === 404)) d.warning(FORK_MESSAGE);
          else d.warning(`The pull-request comment could not be written (${e instanceof GitHubError ? `GitHub answered ${e.status}` : "network error"}). The report is in the job summary.`);
        }
      }
    }

    // History: saved on pushes to the default branch (or when asked), as a new cache entry.
    const onDefault = eventName === "push" && defaultBranch !== null && env["GITHUB_REF"] === `refs/heads/${defaultBranch}`;
    const save = inputs.saveHistory === "true" || (inputs.saveHistory === "auto" && onDefault);
    if (save && cacheOk && !historyRead) d.warning("This run was not added to the history, because the history could not be read first.");
    else if (save && cacheOk && !d.cache.writable()) d.info("This job may not write to the Actions cache (ACTIONS_CACHE_MODE): the history is not saved.");
    else if (save && cacheOk) {
      try {
        const next = appendHistory(history, historyEntry(result, { id: runId, commit, at: Date.now() }));
        await mkdir(dirname(historyAbs), { recursive: true });
        await writeFile(historyAbs, serializeHistory(next), "utf8");
        const id = await d.cache.save([historyRel], key);
        report.historySaved = id !== -1;
        if (report.historySaved) d.info(`History saved: ${next.runs.length} run(s).`);
        else d.warning("The history could not be saved to the Actions cache.");
      } catch {
        d.warning("The history could not be saved to the Actions cache.");
      }
    } else if (inputs.saveHistory === "auto" && !onDefault) d.info(`History is saved on pushes to ${branch}; this run only reads it.`);

    // Outputs and the exit.
    d.setOutput("failed-tests", String(result.summary.failed_tests));
    d.setOutput("groups", String(cmp.clusters.length));
    d.setOutput("new-groups", cmp.newUnknownReason === null ? String(cmp.newGroups) : "");
    d.setOutput("flaky-tests", String(cmp.flaky.length));
    d.setOutput("report-json", jsonPath);
    const failed = failedInLatest(result);
    const didNotStart = result.runs[result.runs.length - 1]!.didNotStart;
    if (inputs.failOn === "failures" && (failed > 0 || didNotStart)) {
      d.setFailed(didNotStart && !failed ? "The test run did not start (fail-on: failures)." : `${failed} test(s) failed (fail-on: failures).`);
    } else if (inputs.failOn === "new-groups") {
      if (cmp.newUnknownReason !== null) d.info("fail-on: new-groups: new groups cannot be told without comparable history; not failing.");
      else if (cmp.newGroups > 0) d.setFailed(`${cmp.newGroups} new failure group(s) (fail-on: new-groups).`);
    }
    return report;
  } finally {
    // The history file is the cache's copy; leave the workspace as it was (a file that was there before stays).
    if (!historyExisted) {
      await rm(historyAbs, { force: true }).catch(() => undefined);
      await rmdir(join(workspace, HISTORY_DIR)).catch(() => undefined);
    }
  }
}
