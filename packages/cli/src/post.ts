import { createHash } from "node:crypto";

import { ingestBody, type IngestBody, type Result } from "@teststaff/ci-failure-triage-core";

/**
 * The optional post of a run to the customer's TestStaff portal (`--post-to-teststaff`, the Action's
 * `teststaff-api-key`). The only module of the command line tool that opens a connection, and only when asked.
 *
 * It sends `ingestBody`: the run's counts, duration, commit, link and each test's name, file, status, retries and
 * duration. Never failure messages, stacks, groups or the report. The key is read from the environment by the caller,
 * goes in the Authorization header only, and is never printed. A failed post is a warning: it never changes the exit
 * code (CI must not break because TestStaff is down).
 */

export const TESTSTAFF_URL = "https://teststaff.com";
export const INGEST_PATH = "/api/ingest/test-runs";
/** The key's shape (TestStaff's `tsk_<8>_<secret>`); anything else is not sent anywhere. */
export const TESTSTAFF_KEY = /^tsk_[a-z0-9]{8}_[A-Za-z0-9_-]{32,}$/;

const TIMEOUT_MS = 30_000;
/** One retry, after a 5xx, a 429 or a lost connection; a longer Retry-After than this is not waited for. */
const MAX_RETRY_WAIT_MS = 30_000;
const DEFAULT_RETRY_WAIT_MS = 2_000;

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** The base URL of the TestStaff site: https, or http on this machine only (tests, a local portal). Null if not. */
export function teststaffBase(value: string): URL | null {
  let url: URL;
  try {
    url = new URL(value.trim());
  } catch {
    return null;
  }
  if (url.username || url.password) return null;
  const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  return url;
}

export interface PostRequest {
  result: Result;
  /** The suite's name in the portal. */
  suite: string;
  /** The CI's commit, when known (wins over the reports'). */
  commit: string | null;
  /** A link to the CI run (https only). */
  runUrl: string | null;
  /** The CI run's id and attempt (`GITHUB_RUN_ID-GITHUB_RUN_ATTEMPT`), else the engine's run id. */
  runId: string;
  /** From the environment only (`TESTSTAFF_API_KEY`). */
  key: string;
  /** How the warnings name where the key came from (default "TESTSTAFF_API_KEY"). */
  keyName?: string;
  /** `teststaffBase(…)` of `--teststaff-url` / `teststaff-url`. */
  base: URL;
  warn: (message: string) => void;
  info: (message: string) => void;
  fetch?: Fetch;
  sleep?: (ms: number) => Promise<void>;
}

export type PostOutcome = { ok: true; duplicate: boolean } | { ok: false };

/**
 * The Idempotency-Key: the CI run and attempt plus a digest of the suite and the body. A retry of this post is the
 * same request (the portal stores it once), while two suites or two matrix jobs of one workflow run, which share the
 * run id, stay apart.
 */
export function idempotencyKey(runId: string, suite: string, body: IngestBody): string {
  const digest = createHash("sha256").update(`${suite}\n${JSON.stringify(body)}`, "utf8").digest("hex").slice(0, 16);
  const id = runId.replace(/[^\x21-\x7e]/g, "").slice(0, 150);
  return `${id ? `${id}-` : ""}${digest}`;
}

/** Field names from a 400 answer (the portal's own keys, e.g. "tests.3.name"), printable and short. */
function fieldNames(body: unknown): string {
  const fields = body && typeof body === "object" ? (body as { fields?: unknown }).fields : null;
  if (!fields || typeof fields !== "object") return "";
  const names = Object.keys(fields)
    .map((k) => k.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 40))
    .filter(Boolean)
    .slice(0, 5);
  return names.length ? ` (${names.join(", ")})` : "";
}

function retryWait(response: Response): number | null {
  const header = response.headers.get("retry-after");
  if (header === null) return DEFAULT_RETRY_WAIT_MS;
  const text = header.trim();
  if (/^-?\d+(\.\d+)?$/.test(text)) {
    const seconds = Number(text);
    if (seconds < 0) return DEFAULT_RETRY_WAIT_MS;
    return seconds * 1000 <= MAX_RETRY_WAIT_MS ? seconds * 1000 : null;
  }
  const at = Date.parse(text);
  if (Number.isNaN(at)) return DEFAULT_RETRY_WAIT_MS;
  const ms = Math.max(0, at - Date.now());
  return ms <= MAX_RETRY_WAIT_MS ? ms : null;
}

/** Posts the run. Never throws; every failure is one warning in the tool's own words. */
export async function postRun(req: PostRequest): Promise<PostOutcome> {
  try {
    return await post(req);
  } catch {
    try {
      req.warn("The post to TestStaff stopped on an unexpected error. The run was not sent to TestStaff; the exit code is unchanged.");
    } catch {
      // The warning itself failed: nothing more to say.
    }
    return { ok: false };
  }
}

async function post(req: PostRequest): Promise<PostOutcome> {
  const fail = (message: string): PostOutcome => {
    req.warn(`${message} The run was not sent to TestStaff; the exit code is unchanged.`);
    return { ok: false };
  };
  if (req.key.length > 200 || !TESTSTAFF_KEY.test(req.key)) return fail(`${req.keyName ?? "TESTSTAFF_API_KEY"} does not look like a TestStaff key (tsk_…): check the secret.`);

  const payload = ingestBody(req.result, { suite: req.suite, commit: req.commit, runUrl: req.runUrl });
  if (payload.otherRuns) req.warn(`${payload.otherRuns + 1} runs were read; TestStaff gets the latest one (--runs single reads all as one).`);
  if (payload.merged) {
    req.warn(`${payload.merged} ${payload.merged === 1 ? "test has" : "tests have"} the same name and file as another (two suites in one job?): sent once each, with the worse status.`);
  }
  if (payload.testsLeftOut) {
    req.warn(
      payload.testsLeftOut === "too-many-tests"
        ? "Over 2,000 tests in one run: TestStaff gets the counts only. Report each shard on its own to keep each test's result."
        : "The test results are over 250 KB: TestStaff gets the counts only. Report each shard on its own to keep each test's result.",
    );
  }

  const url = new URL(INGEST_PATH, req.base).toString();
  const text = JSON.stringify(payload.body);
  const headers = {
    authorization: `Bearer ${req.key}`,
    "content-type": "application/json",
    "idempotency-key": idempotencyKey(req.runId, req.suite, payload.body),
    "user-agent": "ci-failure-triage",
  };
  const doFetch: Fetch = req.fetch ?? ((u, init) => fetch(u, init));
  const sleep = req.sleep ?? ((ms: number) => new Promise<void>((done) => setTimeout(done, ms)));
  const host = req.base.host;

  for (let attempt = 1; attempt <= 2; attempt++) {
    let response: Response;
    try {
      // No redirects: the key must not follow one to another address.
      response = await doFetch(url, { method: "POST", headers, body: text, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch {
      if (attempt === 1) {
        await sleep(DEFAULT_RETRY_WAIT_MS);
        continue;
      }
      return fail(`TestStaff (${host}) could not be reached.`);
    }
    const status = response.status;
    if (status >= 200 && status < 300) {
      await response.body?.cancel().catch(() => undefined);
      req.info(status === 200 ? `TestStaff already had this run (${host}).` : `Sent the run to TestStaff (${host}).`);
      return { ok: true, duplicate: status === 200 };
    }
    if ((status >= 500 || status === 429) && attempt === 1) {
      const wait = retryWait(response);
      await response.body?.cancel().catch(() => undefined);
      if (wait !== null) {
        await sleep(wait);
        continue;
      }
      return fail(status === 429 ? "TestStaff is limiting this key's requests (429): try a later run." : `TestStaff answered ${status}.`);
    }
    let answer: unknown = null;
    try {
      answer = status === 400 ? await response.json() : (await response.body?.cancel(), null);
    } catch {
      answer = null;
    }
    if (status === 401) return fail("The TestStaff key was refused: check the repository secret.");
    if (status === 400) return fail(`TestStaff refused the run's data (400)${fieldNames(answer)}.`);
    if (status === 413) return fail("The run is too large for TestStaff (413).");
    if (status === 429) return fail("TestStaff is limiting this key's requests (429): try a later run.");
    if (status >= 300 && status < 400) return fail(`TestStaff (${host}) answered with a redirect (${status}): set the TestStaff URL to the final address.`);
    return fail(`TestStaff answered ${status}.`);
  }
  return fail(`TestStaff (${host}) could not be reached.`);
}
