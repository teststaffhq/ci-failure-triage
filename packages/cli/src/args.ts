import { parseArgs } from "node:util";

import { TESTSTAFF_URL, teststaffBase } from "./post";
import { DEFAULT_ANTHROPIC_MODEL, readSummaryConfig, type SummaryConfig } from "./summary/index";

/** Command-line arguments, read with `node:util` parseArgs (no library). */

export type Format = "text" | "markdown" | "json";
export type FailOn = "never" | "new-groups" | "failures";

export interface Options {
  paths: string[];
  format: Format;
  /** True when --format was given (it conflicts with --prompt). */
  formatGiven: boolean;
  out: string | null;
  runs: "single" | "auto" | null;
  suite: string | null;
  runId: string | null;
  commit: string | null;
  history: string | null;
  historyRuns: number;
  historyWrite: boolean;
  failOn: FailOn;
  attribution: boolean;
  prompt: boolean;
  promptTestNames: boolean;
  postToTestStaff: boolean;
  /** --teststaff-url, checked (https, or http on this machine). */
  teststaffUrl: URL;
  /** The optional summary by the user's model; null when no provider is set. Its key comes from the environment. */
  summary: SummaryConfig | null;
  help: boolean;
  version: boolean;
}

/** A usage error: exit code 2, the message is the tool's own words. */
export class UsageError extends Error {}

export const HISTORY_RUNS = { min: 5, max: 50, default: 20 } as const;

export const USAGE = `Usage: ci-failure-triage [options] <path…>

Groups the failures in test reports by cause and finds flaky tests, with fixed rules.
Reads Playwright JSON, JUnit XML, Mochawesome JSON and CTRF JSON reports, and .zip archives of them.

Paths are files, directories (searched for .json, .xml and .zip; node_modules, .git and dot folders skipped)
and quoted patterns with * ** ? ("reports/**/*.xml").

Options:
  --format text|markdown|json   Output format (default text). Markdown and JSON are the tool page's exports.
  --out <file>                  Write the output to a file instead of standard output.
  --runs single|auto            single: every report is one run (default for a directory, a pattern or --history).
                                auto: each report is a run, shards merged (default for files named one by one).
  --suite <name>                The suite's name in the history file (default: the file's, else "tests").
  --run-id <id>                 The CI run's id in the history (default from CI variables).
  --commit <sha>                The commit of the run; overrides the reports' own.
  --history <file>              Compare the run with this history file, then add the run to it.
  --history-runs <n>            Runs of history to compare with, ${HISTORY_RUNS.min}–${HISTORY_RUNS.max} (default ${HISTORY_RUNS.default}).
  --no-history-write            Compare with the history file but do not change it.
  --fail-on never|new-groups|failures
                                Exit 1 when new failure groups appear (needs --history) or any test failed
                                (default never).
  --no-attribution              Leave the attribution line out of Markdown and JSON.
  --prompt                      Print a redacted prompt (patterns and counts) to paste into your own assistant.
  --prompt-test-names           Include test names in the prompt.
  --post-to-teststaff           Send the run's counts and each test's result (name, file, status, retries,
                                duration; never messages or stacks) to your TestStaff portal. The key is read
                                from TESTSTAFF_API_KEY only. A failed post warns and keeps the exit code.
  --teststaff-url <url>         The TestStaff site (default ${TESTSTAFF_URL}).

Optional summary by your own model (off unless a provider is set; it sends the redacted prompt, patterns and
counts, from this machine to the provider you name, and nothing to TestStaff):
  --summary-provider openai-compatible|anthropic
                                openai-compatible: POST <base-url>/chat/completions, key from SUMMARY_API_KEY
                                (optional: a model server in your network needs none). anthropic: Anthropic's API
                                through its SDK (npm install @anthropic-ai/sdk), key from ANTHROPIC_API_KEY.
  --summary-model <id>          The model (required for openai-compatible; anthropic default ${DEFAULT_ANTHROPIC_MODEL}).
  --summary-base-url <url>      openai-compatible: the API's base URL, such as http://localhost:11434/v1.
                                anthropic: a gateway (default ANTHROPIC_BASE_URL, else Anthropic's API).
  --summary-test-names          Include test names in what is sent.
  --summary-dry-run             Print exactly what would be sent, and send nothing.
  -h, --help                    Show this help.
  -v, --version                 Show the version.

Exit codes: 0 the analysis ran (whatever the tests did), 1 the --fail-on condition, 2 a usage error or
nothing readable. No network requests unless --post-to-teststaff or a --summary-provider is set. The analysis
is fixed rules, no AI.
`;

function oneOf<T extends string>(name: string, value: string | undefined, allowed: readonly T[]): T | undefined {
  if (value === undefined) return undefined;
  if ((allowed as readonly string[]).includes(value)) return value as T;
  throw new UsageError(`--${name} must be one of ${allowed.join(", ")}.`);
}

const SUMMARY_FLAGS = { provider: "--summary-provider", model: "--summary-model", "base-url": "--summary-base-url" } as const;

/** `env` gives the openai-compatible provider's key (SUMMARY_API_KEY); the anthropic SDK reads its own. */
export function readArgs(argv: string[], env: Record<string, string | undefined> = {}): Options {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        format: { type: "string" },
        out: { type: "string" },
        runs: { type: "string" },
        suite: { type: "string" },
        "run-id": { type: "string" },
        commit: { type: "string" },
        history: { type: "string" },
        "history-runs": { type: "string" },
        // Declared as their own flags: parseArgs reads --no-<flag> only from Node 22.4 on.
        "no-history-write": { type: "boolean", default: false },
        "fail-on": { type: "string" },
        "no-attribution": { type: "boolean", default: false },
        prompt: { type: "boolean", default: false },
        "prompt-test-names": { type: "boolean", default: false },
        "post-to-teststaff": { type: "boolean", default: false },
        "teststaff-url": { type: "string" },
        "summary-provider": { type: "string" },
        "summary-model": { type: "string" },
        "summary-base-url": { type: "string" },
        "summary-test-names": { type: "boolean", default: false },
        "summary-dry-run": { type: "boolean", default: false },
        help: { type: "boolean", short: "h", default: false },
        version: { type: "boolean", short: "v", default: false },
      },
    });
  } catch (e) {
    // parseArgs names the option it did not know; its message is about the arguments, not about any report.
    throw new UsageError(e instanceof Error ? e.message.split("\n")[0]! : "Invalid arguments.");
  }
  const v = parsed.values;
  const format = oneOf("format", v.format, ["text", "markdown", "json"] as const);
  const runs = oneOf("runs", v.runs, ["single", "auto"] as const);
  const failOn = oneOf("fail-on", v["fail-on"], ["never", "new-groups", "failures"] as const) ?? "never";

  let historyRuns: number = HISTORY_RUNS.default;
  if (v["history-runs"] !== undefined) {
    const n = Number(v["history-runs"]);
    if (!Number.isInteger(n) || n < HISTORY_RUNS.min || n > HISTORY_RUNS.max) {
      throw new UsageError(`--history-runs must be a whole number from ${HISTORY_RUNS.min} to ${HISTORY_RUNS.max}.`);
    }
    historyRuns = n;
  }
  const commit = v.commit ?? null;
  if (commit !== null && !/^[0-9a-f]{7,64}$/i.test(commit.trim())) throw new UsageError("--commit must be a commit id: 7 to 64 hexadecimal characters.");
  const runId = v["run-id"] ?? null;
  if (runId !== null && !/^[A-Za-z0-9._:-]{1,128}$/.test(runId)) throw new UsageError("--run-id may hold letters, digits and . _ : - (1 to 128 characters).");
  const suite = v.suite ?? null;
  if (suite !== null && !suite.trim()) throw new UsageError("--suite must not be empty.");

  const teststaffUrl = teststaffBase(v["teststaff-url"] ?? TESTSTAFF_URL);
  if (!teststaffUrl) throw new UsageError("--teststaff-url must be an https address (http only for localhost).");
  let summary: SummaryConfig | null;
  try {
    summary = readSummaryConfig(
      {
        provider: v["summary-provider"],
        model: v["summary-model"],
        baseUrl: v["summary-base-url"],
        testNames: v["summary-test-names"] === true,
        dryRun: v["summary-dry-run"] === true,
      },
      (field) => SUMMARY_FLAGS[field],
    );
  } catch (e) {
    throw new UsageError(e instanceof Error ? e.message.replace(/^The summary settings need/, "--summary-test-names, --summary-dry-run, --summary-model and --summary-base-url need") : "Invalid summary settings.");
  }
  if (summary?.provider === "openai-compatible") summary.apiKey = env["SUMMARY_API_KEY"]?.trim() || null;

  const opts: Options = {
    paths: parsed.positionals,
    format: format ?? "text",
    formatGiven: format !== undefined,
    out: v.out ?? null,
    runs: runs ?? null,
    suite,
    runId,
    commit: commit?.trim().toLowerCase() ?? null,
    history: v.history ?? null,
    historyRuns,
    historyWrite: v["no-history-write"] !== true,
    failOn,
    attribution: v["no-attribution"] !== true,
    prompt: v.prompt === true,
    promptTestNames: v["prompt-test-names"] === true,
    postToTestStaff: v["post-to-teststaff"] === true,
    teststaffUrl,
    summary,
    help: v.help === true,
    version: v.version === true,
  };
  if (opts.help || opts.version) return opts;
  if (!opts.paths.length) throw new UsageError("Name at least one report file, directory or pattern.");
  if (opts.prompt && opts.formatGiven) throw new UsageError("--prompt prints the prompt; leave --format out.");
  if (opts.promptTestNames && !opts.prompt) throw new UsageError("--prompt-test-names needs --prompt.");
  if (v["teststaff-url"] !== undefined && !opts.postToTestStaff) throw new UsageError("--teststaff-url needs --post-to-teststaff.");
  if (opts.summary && (opts.prompt || opts.format === "json")) throw new UsageError("--summary-provider adds the summary to text or Markdown output; leave out --prompt and --format json.");
  if (opts.failOn === "new-groups" && !opts.history) throw new UsageError("--fail-on new-groups needs --history <file>.");
  if (!opts.history && (v["history-runs"] !== undefined || v["no-history-write"] === true)) {
    throw new UsageError("--history-runs and --no-history-write need --history <file>.");
  }
  return opts;
}
