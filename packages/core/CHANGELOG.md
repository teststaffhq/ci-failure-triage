# Changelog: @teststaff/ci-failure-triage-core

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
