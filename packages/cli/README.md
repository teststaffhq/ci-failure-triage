# @teststaff/ci-failure-triage

Groups the failures in your test reports by cause and finds flaky tests, from the command line, in any CI or on your
own machine. Fixed rules, no AI model. It reads the reports where they are and makes no network request (unless you
turn on the optional summary by your own model, below). Reads
Playwright JSON, JUnit XML, Mochawesome JSON and CTRF JSON reports, and `.zip` archives of them. Node 22 or later.

```sh
npx @teststaff/ci-failure-triage test-results/
```

```
CI Failure Triage · 1 run · 418 tests · 7 failed in 3 groups · 2 flaky
The top 3 groups cover 100% of failed attempts

  1  Code error     4 tests  TypeError: Cannot read properties of undefined (reading '<str>')
                             at cartTotal (cart.ts)
                             e.g. [chromium] checkout › applies a coupon
  2  Element        2 tests  locator.click: Timeout <n>ms exceeded
  3  Network        1 test   Error: connect ECONNREFUSED <ip>

Fixed rules, no AI. Nothing left this machine.
```

(A synthetic example.)

## Inputs

Files, directories and patterns, any mix: `ci-failure-triage report.json "reports/**/*.xml" artifacts.zip`.
Directories are searched for `.json`, `.xml` and `.zip` (`node_modules`, `.git` and dot folders skipped). Quote
patterns: `*`, `**` and `?` are expanded by the tool, so they work in every shell, Windows included; as in shells,
they match a name starting with a dot only when the pattern does (`"reports/.cache/*.xml"`). The history and
`--out` files are never read as reports.

A directory, a pattern or `--history` reads all reports as **one run**, the files of one CI job (Maven, Gradle and
jest-junit write one XML per class or project; Playwright one JSON per shard). Files named one by one are one run each,
as on the tool page. `--runs single|auto` chooses either way.

## Outputs

| Option | Prints |
|---|---|
| (none) | A summary for the terminal: groups with category, tests, pattern, helper frame and an example; flaky tests; notes |
| `--format markdown` | An issue-ready report, the same bytes as the tool page's Markdown export for the same files |
| `--format json` | The engine's result as JSON, the same bytes as the page's JSON export |
| `--prompt` | A redacted prompt (patterns and counts; test names only with `--prompt-test-names`) to paste into the assistant your team already uses |

`--out <file>` writes the output to a file. `--no-attribution` leaves the attribution line out of Markdown and JSON.

## Optional: a summary by your own model

Off unless you name a provider. The tool sends the redacted prompt (what `--prompt` prints: failure patterns with
numbers, URLs, hosts, paths and ids masked, and counts; test names only with `--summary-test-names`) with a short
instruction, from your machine straight to that provider, and adds the answer under "Summary by your model". Nothing
goes to TestStaff. A run with no failed or flaky test asks nothing.

```sh
# A model server in your network (any server with OpenAI's chat completions API: vLLM, Ollama, LM Studio, llama.cpp;
# also OpenAI's API). The key, if it needs one, comes from SUMMARY_API_KEY.
ci-failure-triage --summary-provider openai-compatible --summary-base-url http://localhost:11434/v1 --summary-model qwen2.5-coder:32b test-results/

# Anthropic's API, through its official SDK (an optional peer dependency: npm install @anthropic-ai/sdk).
# The key comes from ANTHROPIC_API_KEY; the model defaults to claude-opus-5-5 (--summary-model to change it).
ci-failure-triage --summary-provider anthropic test-results/

# Print exactly what would be sent (the system instruction, the prompt, the URL and the request body), send nothing.
ci-failure-triage --summary-provider anthropic --summary-dry-run test-results/
```

The answer is plain text: control characters removed, cut to 4,000 characters, and in Markdown output a fenced code
block, so an instruction hidden in a test's error message cannot make it render a link, an image or a mention. It
works with text and Markdown output. One try, 60 seconds; a refusal, a wrong key or an unreachable server is one
warning on standard error, and the report and the exit code are unchanged. The report's last line names the host the
prompt went to. The provider's own terms and prices apply.

## History

`--history <file>` compares the run with the runs recorded in that file, then adds the run to it:

```sh
ci-failure-triage --history .triage/e2e.json --suite e2e test-results/
```

Each failure group is marked **new** (none of its causes failed in the last runs) or **seen before** ("6 of 20 runs,
since 9 runs ago"). Flaky tests are those that passed on a retry, or failed and passed on the same commit, with the
counts and a strip of the runs (□ passed, ⬒ passed on a retry, ■ failed, · not run). `--history-runs N` (5–50, default
20) sets how many runs are compared; the file keeps the last 50 (at most 5 MB). `--no-history-write` compares without
changing the file.

The file holds **hashes only**: each test's key and status, each failed cause's fingerprint, the commit, the time and
the run id. No test names, messages, files or paths. The commit and run id come from `--commit` and `--run-id`, else
from the CI's variables (GitHub Actions, GitLab, Azure Pipelines, CircleCI, Buildkite, Bitbucket, Travis, Jenkins).

## Post to your TestStaff portal (optional)

TestStaff clients can send each run to their portal's Test Runs page:

```sh
TESTSTAFF_API_KEY=tsk_… ci-failure-triage --post-to-teststaff --suite e2e test-results/
```

It sends the run's counts, duration, commit and a link to the CI run, and each test's name, file, status, retries and
duration: **never failure messages, stacks or groups**. The key comes from `TESTSTAFF_API_KEY` only (never from an
argument) and is never printed; it goes only to `--teststaff-url` (default `https://teststaff.com`; https, or http on
`localhost`), never through a redirect. Over 2,000 tests or 250 KB, the counts go alone (report each shard on its own).
Give each job or matrix leg its own `--suite` (two posts with the same suite and identical results in one CI run
are stored once). A failed post prints a warning and **never changes the exit code**. Without `--post-to-teststaff` the tool makes no
network request.

## Exit codes

| Code | When |
|---|---|
| 0 | The analysis ran, whatever the tests did |
| 1 | `--fail-on failures` and a test failed (or a run did not start); `--fail-on new-groups` and a group is new |
| 2 | A usage error, or no file could be read |

`--fail-on` defaults to `never`: the tool does not fail your build unless you ask.

## What you can check

The source and the tests behind each claim are at
[github.com/teststaffhq/ci-failure-triage](https://github.com/teststaffhq/ci-failure-triage): no network code
outside the optional portal post and summary (`packages/cli/test/no-network.test.ts` greps the source and runs every
fixture with Node's network functions replaced by traps; `dist.test.ts` greps the file npm ships), the summary's dry
run, request and escaping (`summary.test.ts`), Markdown and JSON equal to the engine's exports (`cli.test.ts`,
`dist.test.ts`), history files
with hashes only (`packages/core/test/history.test.ts`). Every release is published from that repository's release
workflow with npm provenance. The engine is
[`@teststaff/ci-failure-triage-core`](https://www.npmjs.com/package/@teststaff/ci-failure-triage-core), pinned to an
exact version; it is the only dependency (Anthropic's SDK is an optional peer, installed only by those who choose
that provider).

Apache-2.0. "TestStaff" is a trademark of Pixel Market LLC and is not licensed by the Apache License.
