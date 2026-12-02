# Changelog: @teststaff/ci-failure-triage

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
