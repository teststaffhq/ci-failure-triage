import * as cache from "@actions/cache";
import * as core from "@actions/core";

import { toolkitCache } from "./cache";
import { run } from "./main";

/**
 * The Action's entry (bundled to dist/index.js): GitHub's toolkit for inputs, outputs, the job summary and the
 * Actions cache (which has no stable public HTTP API), `fetch` for the comment. Nothing else is contacted.
 */

run({
  getInput: (name) => core.getInput(name),
  env: process.env,
  info: (m) => core.info(m),
  warning: (m) => core.warning(m),
  setOutput: (name, value) => core.setOutput(name, value),
  setFailed: (m) => core.setFailed(m),
  setSecret: (v) => core.setSecret(v),
  writeSummary: async (md) => {
    await core.summary.addRaw(md, true).write();
  },
  cache: toolkitCache(cache, process.env, process.stdout as unknown as Parameters<typeof toolkitCache>[2]),
  fetch: (input, init) => fetch(input, init),
}).catch((e: unknown) => {
  // An unexpected error is the tool's own failure: say so without quoting report text, and do not fail the build.
  const message = `CI Failure Triage stopped on an unexpected error (${e instanceof Error ? e.name : "unknown"}). Please report it at https://github.com/teststaffhq/ci-failure-triage/issues.`;
  if (e instanceof Error && e.stack) core.debug(e.stack);
  // A gate the user asked for must not pass because the tool broke.
  const failOn = core.getInput("fail-on").trim().toLowerCase();
  if (failOn === "failures" || failOn === "new-groups") core.setFailed(message);
  else core.warning(message);
});
