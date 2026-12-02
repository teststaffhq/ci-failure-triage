# Changelog: @teststaff/ci-failure-triage

## 1.2.2 (2026-12-02)

On engine 1.3.1 (pinned exactly). `--format markdown` no longer lets report text become a link on GitHub: group
titles, test names, run labels and files are in code spans, and the engine's sentences around report strings break
`://`, `www.` and `@` with a zero-width space (a job summary autolinked a URL from a failure message in a group
heading). Groups, labels and counts are unchanged; the CLI's own code is as in 1.2.1.

## 1.2.1 (2026-12-02)

`dist/cli.js` now imports the engine from its `@teststaff/ci-failure-triage-core` dependency (1.3.0, pinned exactly),
as the package said it did. Versions 1.0.0 to 1.2.0 carried a copy of the engine's source inside `cli.js` (the build
followed the repository's TypeScript path mapping); the release checks kept that copy equal to the pinned engine
version, so results do not change. `cli.js` is about 52 KB instead of 167 KB.

## 1.2.0 (2026-12-02)

The optional summary by your own model, off unless `--summary-provider` is set: `openai-compatible` (`fetch` to
`<base-url>/chat/completions`, key from `SUMMARY_API_KEY`, optional) or `anthropic` (Anthropic's official SDK, an
optional peer dependency loaded only for this provider; key from `ANTHROPIC_API_KEY`; default model
`claude-opus-5-5`, low effort, the server-side refusal fallback on). It sends the redacted prompt only (test names
with `--summary-test-names`); `--summary-dry-run` prints exactly what would be sent and sends nothing. The answer is
cleaned, cut to 4,000 characters and fenced. On engine 1.3.0, as 1.1.0.

## 1.1.0 (2026-12-02)

On `@teststaff/ci-failure-triage-core` 1.3.0.

- `--post-to-teststaff [--teststaff-url <url>]`: sends the run to a TestStaff client's portal (`POST
  /api/ingest/test-runs`, the engine's `ingestBody`: counts, duration, commit, run link, and each test's name, file,
  status, retries and duration; never messages, stacks or groups). The key from `TESTSTAFF_API_KEY` only, never
  printed; https only (http on localhost); no redirects; one retry after a 5xx, a 429 with a short Retry-After, or a
  lost connection, with the same Idempotency-Key (the CI run and attempt plus a digest of the suite and body, so two
  suites or matrix jobs of one workflow run stay apart). A failed post warns and never changes the exit code. `post.ts`
  is the only module that opens a connection, and only with this flag.
- The text footer says what was sent when posting.

## 1.0.0 (2026-12-01)

First release. The `ci-failure-triage` command on `@teststaff/ci-failure-triage-core` 1.1.0: files, directories,
patterns and zips; text, Markdown, JSON and prompt output (Markdown and JSON equal to the tool page's exports); one run
per CI job (`--runs`); a history file of hashes (`--history`) with new groups and CI flaky rules; `--fail-on`; exit
codes 0, 1, 2. No network requests, no dependency but the engine.
