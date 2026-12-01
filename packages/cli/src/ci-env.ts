import { readFileSync } from "node:fs";

/**
 * The CI run's commit and id from the variables CI systems set. Read only from the environment and, on GitHub
 * Actions pull requests, the event file the runner wrote (the pull request's head commit: GITHUB_SHA is the merge
 * commit there). Nothing is sent anywhere.
 */

export type Env = Record<string, string | undefined>;

const HEX = /^[0-9a-f]{7,64}$/i;
const ID = /^[A-Za-z0-9._:-]{1,128}$/;

function hex(v: string | undefined): string | null {
  const s = v?.trim();
  return s && HEX.test(s) ? s.toLowerCase() : null;
}

function githubHead(env: Env): string | null {
  if (!env["GITHUB_EVENT_NAME"]?.startsWith("pull_request") || !env["GITHUB_EVENT_PATH"]) return null;
  try {
    const event = JSON.parse(readFileSync(env["GITHUB_EVENT_PATH"], "utf8")) as { pull_request?: { head?: { sha?: unknown } } };
    const sha = event.pull_request?.head?.sha;
    return typeof sha === "string" ? hex(sha) : null;
  } catch {
    return null;
  }
}

export function ciCommit(env: Env): string | null {
  return (
    githubHead(env) ??
    hex(env["GITHUB_SHA"]) ??
    hex(env["CI_COMMIT_SHA"]) ?? // GitLab
    hex(env["BUILD_SOURCEVERSION"]) ?? // Azure Pipelines
    hex(env["CIRCLE_SHA1"]) ??
    hex(env["BUILDKITE_COMMIT"]) ??
    hex(env["BITBUCKET_COMMIT"]) ??
    hex(env["TRAVIS_COMMIT"]) ??
    hex(env["GIT_COMMIT"]) // Jenkins
  );
}

export function ciRunId(env: Env): string | null {
  const pick = (...vals: (string | undefined)[]) => {
    const parts = vals.map((v) => v?.trim()).filter((v): v is string => !!v);
    if (!parts.length || parts.length !== vals.length) return null;
    const id = parts.join("-");
    return ID.test(id) ? id : null;
  };
  return (
    pick(env["GITHUB_RUN_ID"], env["GITHUB_RUN_ATTEMPT"]) ??
    pick(env["GITHUB_RUN_ID"]) ??
    pick(env["CI_JOB_ID"]) ?? // GitLab
    pick(env["BUILD_BUILDID"], env["SYSTEM_JOBATTEMPT"]) ?? // Azure Pipelines
    pick(env["BUILD_BUILDID"]) ??
    pick(env["CIRCLE_WORKFLOW_JOB_ID"]) ??
    pick(env["BUILDKITE_JOB_ID"]) ??
    pick(env["BITBUCKET_BUILD_NUMBER"]) ??
    pick(env["TRAVIS_JOB_ID"]) ??
    pick(env["BUILD_TAG"]) // Jenkins
  );
}
