# @teststaff/ci-failure-triage-core

Groups CI test failures by cause and finds flaky tests, with fixed rules. Reads Playwright JSON, JUnit XML,
Mochawesome JSON and CTRF JSON reports (or a `.zip` of them). Zero dependencies, no network, storage or DOM API, no
AI model: the same input always gives the same result. Runs in Node 22 or later and in browsers, including a Web
Worker. It is the engine of the free in-browser tool at
[teststaff.com/tools/ci-failure-triage](https://teststaff.com/tools/ci-failure-triage).

```js
import { readFile } from "node:fs/promises";
import { analyze, exportMarkdown } from "@teststaff/ci-failure-triage-core";

const data = await readFile("playwright-report.json");
const result = await analyze([{ name: "playwright-report.json", data }]);

console.log(result.headline);
console.log(exportMarkdown(result));
```

For CI, `historyEntry`, `appendHistory`, `parseHistory` and `serializeHistory` keep a small file of hashes per run
(test keys, status letters, cause fingerprints, commit and time: no names, messages or paths), `compareWithHistory`
tells which groups are new and which tests flaked over the last runs, and `exportComment(result, comparison, { suite })`
writes the pull-request comment the GitHub Action posts. `ingestBody(result, { suite, commit, runUrl })` builds
the body a TestStaff customer's CI sends to their portal (counts and per-test results only; no messages or stacks).

The masks, thresholds, category rules and limits are exported (`MASKS`, `THRESHOLDS`, `CATEGORY_RULES`, `LIMITS`;
the numbers alone from `@teststaff/ci-failure-triage-core/limits`).

Source, how it decides, and the tests behind each claim:
[github.com/teststaffhq/ci-failure-triage](https://github.com/teststaffhq/ci-failure-triage). Every release is
published from that repository's release workflow with npm provenance.

Apache-2.0. "TestStaff" is a trademark of Pixel Market LLC and is not licensed by the Apache License.
