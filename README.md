# CI Failure Triage

Groups CI test failures by cause and finds flaky tests, with fixed rules you can read in this repository. It reads
the test reports your runner already writes (Playwright JSON, JUnit XML, Mochawesome JSON, CTRF JSON, or a `.zip`
of them), and tells you which failures share a cause, which group is new in the latest run, and which tests passed on
a retry or flip between runs. No AI model is involved in the analysis, nothing is sent anywhere, and the same input
always gives the same result. (An optional summary by your own model can be turned on; it is off by default.)

The same engine runs the free in-browser tool at
[teststaff.com/tools/ci-failure-triage](https://teststaff.com/tools/ci-failure-triage).

| Package | What | Status |
|---|---|---|
| [`@teststaff/ci-failure-triage-core`](packages/core) | The engine: a library with zero dependencies | Released |
| [`@teststaff/ci-failure-triage`](packages/cli) | A command-line tool for local runs and any CI | Released |
| [`teststaffhq/ci-failure-triage@v1`](#use-the-github-action) | A GitHub Action that comments on pull requests | Released |

## Use the GitHub Action

Add a step after your tests. It reads the reports where the tests wrote them, compares this run with the last runs
on your default branch, writes the full report to the job summary and keeps **one comment per suite** on the pull
request, updated on every push.

```yaml
permissions:
  contents: read
  pull-requests: write # the comment; nothing else is needed

jobs:
  e2e:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v5
      # … install and run your tests, writing a report (Playwright: --reporter=json, Jest: jest-junit, pytest: --junitxml)
      - name: Triage test failures
        if: ${{ !cancelled() }} # also when the tests failed
        uses: teststaffhq/ci-failure-triage@v1 # or pin a commit: teststaffhq/ci-failure-triage@<full commit SHA> # v1.0.0
        with:
          suite: e2e
          reports: |
            test-results/report.json
```

Pinning by full commit SHA is the safer form (a tag can be moved); Dependabot keeps such pins up to date.

The comment, for a run with failures (synthetic sample):

> **CI Failure Triage · `e2e`**
> 7 tests failed in 3 groups · 2 flaky tests · compared with the last 20 runs on `main`
>
> **New in this pull request**: the failure groups none of whose causes failed in those runs: the pattern (numbers,
> URLs, paths and ids masked), the helper frame, the category, the tests, and the raw lines in a collapsed section.
> **Seen before on `main`**: the other groups, with "6 of 20 runs, since 9 runs ago". **Flaky tests**: tests that
> passed on a retry, or failed and passed on one commit, with "4 of 21 runs" and a strip of the runs (□ passed,
> ⬒ passed on a retry, ■ failed, · not run).

It comments only when **this run** has failures or tests that passed on a retry, and turns its comment into "All 418
tests passed" when a later push is clean. Every string from a report sits in code, so a test name or an error
message cannot render as a link, an image or an @mention.

| Input | Default | |
|---|---|---|
| `reports` | (required) | Paths, folders or patterns, one per line. Folders are searched for `.json`, `.xml` and `.zip`; `node_modules`, `.git` and dot folders are skipped. The files of one job are one run |
| `suite` | `tests` | A name per set of tests (`[A-Za-z0-9._-]`, up to 64): its own history and its own comment. Use one per job when a workflow runs several |
| `comment` | `auto` | `auto`, `always` or `never` (job summary only) |
| `history-runs` | `20` | Runs of history to compare with, 5 to 50 |
| `save-history` | `auto` | `auto` saves on pushes to the default branch; `true` saves on every event (a pull request's own saved runs are then read before the default branch's in its later runs); `false` |
| `fail-on` | `never` | `failures` (a test failed or the run did not start) or `new-groups`. By default the step never fails your build |
| `attribution` | `true` | `false` drops the "Triaged with TestStaff CI Failure Triage" line |
| `github-token` | `${{ github.token }}` | A token that may comment on pull requests: the job's token, a GitHub App's or a personal one. The Action edits only its own comment (the bot's, or the personal token's user's) |
| `teststaff-api-key` | (empty) | TestStaff clients only: `${{ secrets.TESTSTAFF_API_KEY }}`, the key from your portal. Sends the run to your portal's Test Runs page (below). Empty: nothing is sent |
| `teststaff-url` | `https://teststaff.com` | Where that post goes (https; checked only when a key is set) |
| `summary-provider` | (off) | `openai-compatible` or `anthropic`: adds a summary by your own model, below ([Optional: a summary by your own model](#optional-a-summary-by-your-own-model)) |
| `summary-model` | | The model id. Required for `openai-compatible`; `claude-opus-5-5` for `anthropic` |
| `summary-api-key` | | The provider's key, from a secret. Optional for `openai-compatible` (a model server in your network needs none) |
| `summary-base-url` | | `openai-compatible`: the API's base URL, such as `http://localhost:11434/v1` (required). `anthropic`: a gateway (optional) |
| `summary-test-names` | `false` | Also send the failing tests' names |
| `summary-dry-run` | `false` | Log exactly what would be sent, and send nothing |

Outputs: `failed-tests`, `groups`, `new-groups` (empty without comparable history), `flaky-tests`, and `report-json`,
the path of a file with the full analysis as JSON.

**Where the history lives.** In your repository's Actions cache: one small file of hashes per suite (each test's key
and status, each failed cause's fingerprint, the commit and the time; **no test names, messages or paths**). It is
saved on pushes to the default branch, as a new cache entry each time (keys `ci-failure-triage-v1-<suite>-<run id>-<attempt>`),
and pull requests read the newest one; they save none. Each entry is at most 5 MB (about 2 MB for 2,000 tests over 50
runs) and counts against the repository's cache quota, shared with your dependency caches; GitHub evicts the oldest
entries when it is full and any entry unused for 7 days, after which the comment says "No history on `main` yet" until
the next push to main. Two pushes to main at the same moment can both start from the same history, and one of the two
runs is then missing from it. After an engine release that changes how causes are fingerprinted, new groups are not
marked for one run. If restoring the history fails (the cache service logs a warning), the run is not compared and
not saved, so a failure cannot replace the history with one run; `ACTIONS_CACHE_MODE` is respected the same way. Jobs
on Windows runners keep a history of their own (GitHub's cache keeps Windows entries apart).

**Two runs at once.** Give the workflow a `concurrency` group per pull request (as most do, with
`cancel-in-progress`): two runs of the same suite on one pull request at the same moment can each post a comment, and
only the older one is kept up to date afterwards.

**What it sends, and where.** The reports are read on the runner. Without `teststaff-api-key`, the Action's only
requests go to GitHub: the comment (with the job's token, to `GITHUB_API_URL`) and the Actions cache (through GitHub's
toolkit, `@actions/cache`). No telemetry, no TestStaff server, no AI model (unless you turn on the summary below, which sends the
redacted prompt to the model provider you name). [`action/src`](action/src) is the Action's own code (bundled with the
engine and the CLI's input, text and [`post.ts`](packages/cli/src/post.ts) modules); `github.ts` (the comment), `post.ts` (the portal post)
and the CLI's [`summary`](packages/cli/src/summary) modules (the optional model summary) are the only modules that
send requests, through the `fetch` that `index.ts` hands them (the summary's `anthropic` provider through Anthropic's
SDK), and tests fail if another one names a network API.

**Posting to your TestStaff portal (TestStaff clients, optional).** With `teststaff-api-key` set, the Action also sends
the run to `<teststaff-url>/api/ingest/test-runs`: the counts, duration, commit (the pull request's head), the link to
the workflow run, and each test's name, file, status, retries and duration. **Never failure messages, stacks, groups
or the report.** Over 2,000 tests or 250 KB, the counts go alone (use one suite per shard to keep each test's result).
Pass the key as a secret: it goes in the Authorization header to that address only (https; http only for
`localhost`; no redirects followed), the Action masks it in the log, and never prints it.
A failed post (a refused key, TestStaff down) is a warning in the log: it never fails the step, and the comment's
footer then says nothing was sent.

### Optional: a summary by your own model

Off unless you set `summary-provider`. The groups and labels always come from the fixed rules; the summary is a short
text from **your** model, added at the end of the comment and of the job summary. What is sent is the redacted
prompt that the tool page's "Copy prompt" gives you: the failure patterns (numbers, URLs, hosts, paths and ids
masked) and the counts, plus the failing tests' names only with `summary-test-names: true`, with a short instruction.
It goes from the runner **straight to the provider you name**: TestStaff never sees the key, the prompt or the answer.
Run once with `summary-dry-run: true` to see in the log exactly what would be sent. A run with no failed or flaky
test asks nothing.

A model server inside your network, such as one on a self-hosted runner (any server with OpenAI's chat completions
API: vLLM, Ollama, LM Studio, llama.cpp; also OpenAI's own API), keeps the prompt in your network:

```yaml
      - name: Triage test failures
        if: ${{ !cancelled() }}
        uses: teststaffhq/ci-failure-triage@v1
        with:
          suite: e2e
          reports: test-results/report.json
          summary-provider: openai-compatible
          summary-base-url: http://models.internal:8000/v1
          summary-model: qwen2.5-coder-32b-instruct
          summary-api-key: ${{ secrets.MODEL_API_KEY }} # optional
```

Anthropic's API (the request goes through Anthropic's official SDK, bundled in the Action):

```yaml
          summary-provider: anthropic
          summary-api-key: ${{ secrets.ANTHROPIC_API_KEY }}
          # summary-model: claude-opus-5-5 (the default)
```

The answer is treated as data: control characters removed, cut to 4,000 characters and shown as plain text in a code
block, under "Summary by your model (provider · model)", so an instruction hidden in a test's error message cannot make
the comment show a link, an image or an @mention. One try with a 60-second limit; a refusal, a wrong key or an
unreachable server is one warning in the log, and the comment is posted without a summary. Pull requests from forks
get no secrets, so no summary that needs a key. The provider's own terms and prices apply to what you send.

**Pull requests from forks.** GitHub gives a fork's pull request a read-only token, so the Action cannot comment: the
report is in the job summary and the log says why. Do **not** switch the workflow to `pull_request_target` to get a
write token: that event runs with your repository's secrets and a write token, and the job would run tests from the
fork's code.

## Use the command line

```sh
npx @teststaff/ci-failure-triage test-results/
npx @teststaff/ci-failure-triage --format markdown --out triage.md "reports/**/*.xml"
npx @teststaff/ci-failure-triage --history .triage/e2e.json --suite e2e --fail-on new-groups test-results/
```

Files, directories and quoted patterns; text, Markdown, JSON or a redacted prompt; a history file of hashes that
marks new failure groups and flaky tests across runs; `--fail-on`; the optional summary by your own model
(`--summary-provider`, `--summary-dry-run`); no network requests unless you add `--post-to-teststaff` (TestStaff
clients: the run's counts and per-test results to their portal) or ask for that summary. Options and exit codes:
[`packages/cli`](packages/cli).

## Use the engine

```sh
npm install @teststaff/ci-failure-triage-core
```

```js
import { readFile } from "node:fs/promises";
import { analyze, exportMarkdown } from "@teststaff/ci-failure-triage-core";

const data = await readFile("playwright-report.json");
const result = await analyze([{ name: "playwright-report.json", data }]);

console.log(result.headline); // e.g. "The top 3 groups cover 100% of failed attempts"
console.log(exportMarkdown(result)); // an issue-ready report
```

`analyze(files, options?, onProgress?)` takes any number of reports, each `{ name, lastModified?, data }` with `data` a
`Uint8Array` or a string. Several files become several runs (shards of one Playwright run are merged), ordered by the
time the reports carry. The result holds the runs, the tests with their attempts, the failure groups (`clusters`), the
flaky and intermittent tests, the failures by file, and a summary. `exportMarkdown`, `exportJson` and `exportPrompt`
(a redacted prompt with templates and counts, no test names unless you ask) turn it into text. It runs in Node 22 or
later and in browsers, including a Web Worker.

For CI, `analyze(files, { runs: "single", commit })` reads every report of a job as one run and records the job's
commit. `historyEntry(result, { id })` turns that run into a history entry with hashes only (test keys, status
letters, cause fingerprints, commit and time; no names, messages or paths), `appendHistory` and `serializeHistory`
keep the last 50 runs in a small JSON file, and `compareWithHistory(result, history)` says which failure groups are
new and which tests flaked (passed on a retry, or failed and passed on one commit) over the last runs.
`ingestBody(result, { suite, commit, runUrl })` is the body the CLI and the Action send to a TestStaff portal when
the customer turns that on: the run's counts, duration, commit and link, and each test's name, file, status, retries
and duration, cleaned to the endpoint's rules. Never failure messages, stacks or groups.

## How it decides

- **Normalize.** Each failure's message is cleaned (ANSI codes, runner noise) and masked into a template: URLs,
  emails, UUIDs, dates and times, paths, IP addresses, host names, hex ids, long quoted text and numbers become
  placeholders such as `<n>`. Its error type,
  category (timeout, element not found, assertion, network, code error…) and stack frames are read with fixed rules.
- **Group.** Failures with the same error type and template are one group. Then similar templates (positional and
  word overlap thresholds) and failures that pass through the same helper frame are merged, never across categories.
  Groups are ranked by tests, then runs, then failed attempts.
- **Flaky.** A test that failed and then passed on a retry in one run, or failed and passed on the same commit, is
  flaky; one that flips between runs without a commit to compare is intermittent.

Every mask, threshold, category rule and limit is exported (`MASKS`, `THRESHOLDS`, `CATEGORY_RULES`, `LIMITS`), and
the tests in [`packages/core/test`](packages/core/test) pin the output for each fixture report in
[`fixtures/`](fixtures) (all synthetic).

## What you can check

| Claim | Where |
|---|---|
| No network code in the command line tool outside the optional portal post (`post.ts`), and zero requests on every fixture without it | [`packages/cli/test/no-network.test.ts`](packages/cli/test/no-network.test.ts): a source grep, and every fixture run with Node's network functions replaced by traps |
| The CLI's Markdown and JSON equal the tool page's exports | [`cli.test.ts`](packages/cli/test/cli.test.ts), [`packages/cli/test/dist.test.ts`](packages/cli/test/dist.test.ts) |
| No network, storage or DOM API in the engine | [`no-network.test.ts`](packages/core/test/no-network.test.ts) on the source, [`dist.test.ts`](packages/core/test/dist.test.ts) on the files npm ships |
| Zero dependencies (the CLI: the engine only, pinned exactly), no install scripts | [`package.test.ts`](packages/core/test/package.test.ts), [`packages/cli/test/package.test.ts`](packages/cli/test/package.test.ts), and CI installs the packed tarballs into empty projects ([`pack-smoke.mjs`](scripts/pack-smoke.mjs)) |
| The package on npm was built from this repository | npm provenance: the package page links the workflow run and commit that published it ([`release.yml`](.github/workflows/release.yml)) |
| Deterministic results | [`golden.test.ts`](packages/core/test/golden.test.ts) |
| A 10,000-test report in under 2 seconds; its comparison with 50 runs of history in under 1 second | [`perf.test.ts`](packages/core/test/perf.test.ts), its own CI step |
| History files hold hashes only, no names, messages or paths | [`history.test.ts`](packages/core/test/history.test.ts) |
| The optional model summary: off unless set; the dry run prints the bytes that are sent; an injection in a report cannot add a link, image or mention to the comment, which stays under GitHub's limit with it | [`packages/cli/test/summary.test.ts`](packages/cli/test/summary.test.ts) (a local OpenAI-compatible server, the real Anthropic SDK against a local server, a prompt-injection fixture), [`action/test/summary.test.ts`](action/test/summary.test.ts) |
| No report text in the pull-request comment renders as a link, image, mention or HTML; the comment stays under GitHub's size limit | [`comment.test.ts`](packages/core/test/comment.test.ts) (rendered with a CommonMark + GFM renderer, and a 10,000-test report) |
| The Action contacts GitHub only, edits only its own comment, saves history on the default branch only, and never fails the build unless asked | [`action/test`](action/test): the whole run against a stubbed GitHub API and cache; [`self-test.yml`](.github/workflows/self-test.yml) runs it on this repository |
| The Action's `dist/index.js` is built from this source | CI rebuilds it and fails on any difference ([`ci.yml`](.github/workflows/ci.yml)) |

## Develop

Node 22 or later and pnpm (the version in `package.json`).

```sh
pnpm install
pnpm lint && pnpm typecheck && pnpm test
pnpm test:perf      # the timing test, alone
pnpm build && pnpm test:dist && pnpm check:types
node scripts/pack-smoke.mjs
```

A fixture report must be synthetic: no real paths, names or hosts. A change that moves a group shows up as a diff
of `packages/core/test/__golden__/`; review it, then update with `pnpm --filter @teststaff/ci-failure-triage-core test -u`.

**Releases.** Bump `version` in `packages/core/package.json` and `ENGINE_VERSION` in `packages/core/src/index.ts`
(a test keeps them equal), add a line to [`packages/core/CHANGELOG.md`](packages/core/CHANGELOG.md), then push a tag
`core-vX.Y.Z` on the merged commit of `main`. The release workflow refuses a tag on any other commit, runs every check
again and packs the tarball in one job; a second job, the only one allowed to request npm's publish credential,
publishes that tarball with npm trusted publishing: no npm token is stored, and npm records provenance.

**The Action** is not on npm: GitHub runs `dist/index.js` from this repository. `pnpm build` rebuilds it from
[`action/`](action) (one esbuild bundle of the Action, the engine and GitHub's toolkit); commit it with the change. To
release, set `version` in `action/package.json` and `ACTION_VERSION` in `action/src/main.ts`, merge, tag the merged
commit `vX.Y.Z` and move `v1` to it; the Marketplace listing is updated from a GitHub release of that tag.

## Security

See [SECURITY.md](SECURITY.md).

## License

Apache License 2.0: see [LICENSE](LICENSE) and [NOTICE](NOTICE). "TestStaff" is a trademark of Pixel Market LLC and
is not licensed for use beyond describing where this work comes from.
