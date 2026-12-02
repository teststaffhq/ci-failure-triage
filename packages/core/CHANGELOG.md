# Changelog: @teststaff/ci-failure-triage-core

## 1.3.1 (2026-12-02)

A fix: report text in `exportMarkdown` could become a link on GitHub. Results are unchanged (the JSON differs only
in `engine_version`).

- Report strings that stand alone are in code spans, as in `exportComment`: each group heading's title (a failure
  message's first line, not masked; GitHub autolinked a URL, `www.` address or email in it, and the Action puts this
  export in the job summary), test names, run labels and files. Control characters in them become spaces (a CR in a
  file name ended its code span). The pattern lines are unchanged.
- `escapeMarkdown` (the engine's sentences around report strings, such as a generic group's file in its reason, and
  the notes of `exportComment`) turns control characters into spaces, escapes `&` (GitHub decodes `&colon;` or
  `&commat;` before it links) and breaks `://`, `www.` and `@` before a letter or digit with a zero-width space:
  GitHub links them even when they are written with backslashes.

## 1.3.0 (2026-12-02)

For the optional post to a TestStaff portal. Results and the exports are unchanged (the JSON differs only in
`engine_version`).

- `ingestBody(result, { suite, commit, runUrl })`: the body of TestStaff's ingest endpoint for the result's latest run
  (counts, duration, commit, an https run link, and each test's name, file, status, retries and duration; never
  messages, stacks or groups). Each entry is cleaned to the endpoint's rules (control characters to spaces, trimmed,
  300 characters, retries 0–10, whole milliseconds); the same name and file twice is sent once with the worse status;
  over 2,000 tests or 250 KB the counts go alone. It returns the body with what it merged or left out
  (`IngestPayload`), and `INGEST_LIMITS`.

## 1.2.0 (2026-12-01)

For the GitHub Action. Results and the existing exports are unchanged (the JSON differs only in `engine_version`).

- `exportComment(result, comparison, options)`: the pull-request comment of a CI run compared with its history, as
  Markdown. A hidden marker per suite (`commentMarker`), the groups new in the pull request (evidence collapsed) and
  those seen before on the default branch, flaky tests with their run strips, notes and a footer (attribution on by
  default). Every report string sits in a code span or a fenced block (`|` escaped in tables), so nothing from a
  report renders as a link, image, mention or HTML. Caps: 10 groups per table, 10 flaky tests, evidence for 3 groups,
  then fewer until the comment is under `COMMENT_MAX_CHARS` (61,000, or `maxChars` for a job summary).
- Code spans and blocks in the Markdown exports split backtick runs longer than 40 with a zero-width space: GitHub
  ends a code span fence at 80 backticks and a block fence at 255, and a longer run let report text out of its code.
- `cleanSuite` gives the same name when run twice (a cut at 64 characters could end on a dash).

## 1.1.0 (2026-12-01)

For CI: the command-line tool and the GitHub Action build on these. Results for the same input are unchanged (the
Markdown and prompt exports are byte for byte 1.0.0's, and the JSON differs only in `engine_version`).

- `analyze` options `runs: "auto" | "single"` (`single` reads every report as one run, the files of one CI job) and
  `commit` (overrides the reports' commit).
- Cause fingerprints: `Cluster.fingerprints` (each tier-A member's key, hashed) and `FINGERPRINT_VERSION` (1), pinned
  for the fixtures by a test.
- Run history (`history.ts`, not used by `analyze`): the `ci-failure-triage-history/1` file format with hashes only
  (test keys, status letters, cause fingerprints, commit, time), `historyEntry`, `appendHistory` (50 runs, 5 MB),
  `parseHistory` (strict), `serializeHistory`, `cleanSuite`, and `compareWithHistory`: each group new or seen in the
  last runs, and flaky tests by the CI rules (passed on a retry, or failed and passed on one commit).

## 1.0.0 (2026-12-01)

First public release. The engine of the TestStaff CI Failure Triage tool, moved here from TestStaff's private
repository with fresh history (the first commit names the source commit). Reads Playwright JSON, JUnit XML,
Mochawesome JSON and CTRF JSON, and `.zip` archives of them; groups failures by cause, finds flaky and intermittent
tests, and exports Markdown, JSON and a redacted prompt.
