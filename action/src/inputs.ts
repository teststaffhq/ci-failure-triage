import { cleanSuite } from "@teststaff/ci-failure-triage-core";

import { TESTSTAFF_URL, teststaffBase } from "../../packages/cli/src/post";
import { readSummaryConfig, type SummaryConfig } from "../../packages/cli/src/summary/index";

/** The Action's inputs (action.yml), checked. A bad value is a setup error: the step fails and says which input. */

export type CommentMode = "auto" | "always" | "never";
export type SaveHistory = "auto" | "true" | "false";
export type FailOn = "never" | "new-groups" | "failures";

export interface ActionInputs {
  /** Paths, directories or patterns, one per line. */
  reports: string[];
  /** Reduced to `[A-Za-z0-9._-]`, 1–64 characters. */
  suite: string;
  token: string;
  comment: CommentMode;
  /** Runs of history compared, 5–50. */
  historyRuns: number;
  saveHistory: SaveHistory;
  attribution: boolean;
  failOn: FailOn;
  /** The TestStaff portal key (a repository secret); "" leaves the portal post off. */
  teststaffKey: string;
  /** The TestStaff site: https (http on localhost only); checked only when a key is set. */
  teststaffUrl: URL;
  /** The optional summary by the user's model; null unless `summary-provider` is set. */
  summary: SummaryConfig | null;
}

export class InputError extends Error {}

function oneOf<T extends string>(name: string, value: string, allowed: readonly T[], fallback: T): T {
  const v = value.trim().toLowerCase();
  if (!v) return fallback;
  if ((allowed as readonly string[]).includes(v)) return v as T;
  throw new InputError(`The input "${name}" must be one of ${allowed.join(", ")}.`);
}

function bool(name: string, value: string, fallback: boolean): boolean {
  const v = value.trim().toLowerCase();
  if (!v) return fallback;
  if (v === "true") return true;
  if (v === "false") return false;
  throw new InputError(`The input "${name}" must be true or false.`);
}

/** `get` returns an input's value, "" when not set (as `@actions/core`'s `getInput`). */
export function readActionInputs(get: (name: string) => string): ActionInputs {
  const reports = get("reports")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (!reports.length) throw new InputError('The input "reports" is required: the paths or patterns of the test reports, one per line.');
  const runsText = get("history-runs").trim() || "20";
  const historyRuns = /^\d+$/.test(runsText) ? Number(runsText) : NaN;
  if (!(historyRuns >= 5 && historyRuns <= 50)) throw new InputError('The input "history-runs" must be a whole number from 5 to 50.');
  const teststaffKey = get("teststaff-api-key").trim();
  const teststaffUrl = teststaffKey ? teststaffBase(get("teststaff-url").trim() || TESTSTAFF_URL) : new URL(TESTSTAFF_URL);
  if (!teststaffUrl) throw new InputError('The input "teststaff-url" must be an https address.');
  let summary: SummaryConfig | null;
  try {
    summary = readSummaryConfig(
      {
        provider: get("summary-provider"),
        model: get("summary-model"),
        baseUrl: get("summary-base-url"),
        apiKey: get("summary-api-key"),
        testNames: bool("summary-test-names", get("summary-test-names"), false),
        dryRun: bool("summary-dry-run", get("summary-dry-run"), false),
      },
      (field) => `the input "summary-${field}"`,
    );
  } catch (e) {
    if (e instanceof InputError) throw e;
    const m = e instanceof Error ? e.message : "The summary inputs are not valid.";
    throw new InputError(m.charAt(0).toUpperCase() + m.slice(1));
  }
  return {
    reports,
    suite: cleanSuite(get("suite").trim() || "tests"),
    token: get("github-token").trim(),
    comment: oneOf("comment", get("comment"), ["auto", "always", "never"] as const, "auto"),
    historyRuns,
    saveHistory: oneOf("save-history", get("save-history"), ["auto", "true", "false"] as const, "auto"),
    attribution: bool("attribution", get("attribution"), true),
    failOn: oneOf("fail-on", get("fail-on"), ["never", "new-groups", "failures"] as const, "never"),
    teststaffKey,
    teststaffUrl,
    summary,
  };
}
