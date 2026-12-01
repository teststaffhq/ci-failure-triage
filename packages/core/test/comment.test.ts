import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { describe, expect, it } from "vitest";

import {
  analyze,
  appendHistory,
  ATTRIBUTION,
  COMMENT_MAX_CHARS,
  commentMarker,
  compareWithHistory,
  emptyHistory,
  exportComment,
  historyEntry,
  type History,
  type Result,
} from "../src/index";
import { ctrf, fixture, SCENARIOS, T0, type SynthTest } from "./helpers";

/**
 * The pull-request comment (layout A). Golden Markdown per fixture scenario (no history yet) and for a run compared
 * with a synthetic history; the escaping cases rendered with a CommonMark + GFM renderer, so a report string that
 * could become a link, an image, a mention, HTML or a broken table fails here.
 */

const C = (n: number) => n.toString(16).padStart(7, "0") + "abcdef0";
const SEEN = "TypeError: Cannot read properties of undefined (reading 'total') while rendering the cart summary";
const NEW = "Error: expect(received).toBe(expected) // the order service answered 503 for order 98765";
const RETRY = "Error: locator.click: Timeout 5000ms exceeded waiting for the pay button";

async function single(tests: SynthTest[], opts: { commit?: string; start?: number } = {}): Promise<Result> {
  return analyze([ctrf("run.json", tests, opts)], { runs: "single" });
}

function render(md: string): string {
  return micromark(md, { allowDangerousHtml: true, extensions: [gfm()], htmlExtensions: [gfmHtml()] });
}

/** Text the reader sees outside code and pre elements, with the footer's own link removed. */
function textOutsideCode(html: string): string {
  return html
    .replace(/<pre>[\s\S]*?<\/pre>/g, " ")
    .replace(/<code>[\s\S]*?<\/code>/g, " ")
    .replace(/<a href="https:\/\/teststaff\.com\/tools\/ci-failure-triage">https:\/\/teststaff\.com\/tools\/ci-failure-triage<\/a>/g, " ")
    .replace(/<a href="https:\/\/github\.com\/o\/r\/actions\/runs\/1">the job summary<\/a>/g, " ");
}

/** Every table's body rows have as many cells as its header. */
function tablesIntact(html: string): void {
  for (const t of html.match(/<table>[\s\S]*?<\/table>/g) ?? []) {
    const head = (t.match(/<th[ >]/g) ?? []).length;
    for (const row of t.match(/<tbody>[\s\S]*?<\/tbody>/)?.[0].match(/<tr>[\s\S]*?<\/tr>/g) ?? []) {
      expect((row.match(/<td[ >]/g) ?? []).length, row).toBe(head);
    }
  }
}

/** A history of `runs` runs on main: `cart` fails with SEEN in every other run, `pays` passed on a retry in one. */
async function mainHistory(runs: number): Promise<History> {
  let h = emptyHistory("e2e");
  for (let i = 0; i < runs; i++) {
    const r = await single(
      [
        { name: "cart › shows the total", status: i % 2 ? "failed" : "passed", message: SEEN, file: "tests/cart.spec.ts" },
        { name: "checkout › pays with a saved card", status: "passed", flaky: i === 2, message: RETRY, file: "tests/checkout.spec.ts" },
        { name: "search › filters by price", status: "passed", file: "tests/search.spec.ts" },
      ],
      { start: T0 + i * 3600_000 },
    );
    h = appendHistory(h, historyEntry(r, { id: `${1000 + i}-1`, commit: C(i) }));
  }
  return h;
}

async function pullRequestRun(): Promise<Result> {
  return single(
    [
      { name: "cart › shows the total", status: "failed", message: SEEN, file: "tests/cart.spec.ts" },
      { name: "orders › saves the order", status: "failed", message: NEW, file: "tests/orders.spec.ts", trace: "at saveOrder (src/orders.ts:42:7)\nat tests/orders.spec.ts:10:3" },
      { name: "checkout › pays with a saved card", status: "passed", flaky: true, message: RETRY, file: "tests/checkout.spec.ts" },
      { name: "search › filters by price", status: "passed", file: "tests/search.spec.ts" },
      { name: "search › sorts", status: "skipped", file: "tests/search.spec.ts" },
    ],
    { start: T0 + 99 * 3600_000 },
  );
}

describe("comment goldens", () => {
  for (const [name, files] of Object.entries(SCENARIOS)) {
    it(`${name} (no history yet)`, async () => {
      const result = await analyze(
        files.map((f) => fixture(f)),
        { runs: "single" },
      );
      const md = exportComment(result, compareWithHistory(result, emptyHistory("e2e")), { suite: "e2e" });
      await expect(md).toMatchFileSnapshot(`./__golden__/comment/${name}.md`);
    });
  }

  it("a pull request compared with main: new, seen, flaky", async () => {
    const result = await pullRequestRun();
    const cmp = compareWithHistory(result, await mainHistory(8), { commit: C(99) });
    const md = exportComment(result, cmp, { suite: "e2e", runUrl: "https://github.com/o/r/actions/runs/1" });
    await expect(md).toMatchFileSnapshot("./__golden__/comment/with-history.md");
    expect(md).toContain("### New in this pull request");
    expect(md).toContain("### Seen before on `main`");
    expect(md).toContain("| 4 of 8 runs, since 7 runs ago |");
    expect(md).toContain("### Flaky tests");
    expect(md).toContain("2 tests failed in 2 groups · 1 skipped · 1 flaky test · compared with the last 8 runs on `main`");
    expect(md).toContain("`□□⬒□□□□□⬒`");
    expect(md).toContain("<details><summary>Group");
    tablesIntact(render(md));
  });
});

describe("comment", () => {
  it("starts with the suite's marker, the suite reduced to [A-Za-z0-9._-]", async () => {
    expect(commentMarker("e2e")).toBe("<!-- ci-failure-triage:e2e -->");
    expect(commentMarker("my suite/--> <b>x")).toBe("<!-- ci-failure-triage:my-suite----b-x -->");
    expect(commentMarker("")).toBe("<!-- ci-failure-triage:tests -->");
    const result = await pullRequestRun();
    const md = exportComment(result, compareWithHistory(result, emptyHistory("x")), { suite: "Unit Tests (api)" });
    expect(md.split("\n")[0]).toBe("<!-- ci-failure-triage:Unit-Tests-api -->");
    expect(md).toContain("## CI Failure Triage · `Unit-Tests-api`");
  });

  it("without history hides the new section and says why", async () => {
    const result = await pullRequestRun();
    const md = exportComment(result, compareWithHistory(result, emptyHistory("e2e")), { branch: "trunk" });
    expect(md).toContain("No history on `trunk` yet: the next run on `trunk` starts it.");
    expect(md).not.toContain("New in this pull request");
    expect(md).not.toContain("Seen before");
    expect(md).toContain("### Failure groups");
  });

  it("under 5 runs of history says small sample; after an engine change, new is not marked", async () => {
    const result = await pullRequestRun();
    const small = exportComment(result, compareWithHistory(result, await mainHistory(3)));
    expect(small).toContain("compared with the last 3 runs on `main` (small sample)");
    const old = { ...(await mainHistory(6)), fingerprintVersion: 0 };
    const md = exportComment(result, compareWithHistory(result, old));
    expect(md).toContain("new groups not marked: that history was written by another engine version");
    expect(md).toContain("### Failure groups");
  });

  it("a clean run: all tests passed; flaky tests of the window still listed", async () => {
    const clean = await single([
      { name: "checkout › pays with a saved card", status: "passed", file: "tests/checkout.spec.ts" },
      { name: "search › filters by price", status: "passed", file: "tests/search.spec.ts" },
    ]);
    const md = exportComment(clean, compareWithHistory(clean, await mainHistory(6)));
    expect(md).toContain("All 2 tests passed · 1 flaky test · compared with the last 6 runs on `main`");
    expect(md).not.toContain("### New");
    const none = exportComment(clean, compareWithHistory(clean, emptyHistory("e2e")));
    expect(none).toContain("All 2 tests passed");
    expect(none).not.toContain("### Flaky tests");
  });

  it("names a push's new groups as this run's; footer, attribution and the run link", async () => {
    const result = await pullRequestRun();
    const cmp = compareWithHistory(result, await mainHistory(6));
    const push = exportComment(result, cmp, { event: "push", attribution: false, portalPost: true, maxGroups: 0, runUrl: "javascript:alert(1)" });
    expect(push).toContain("### New in this run");
    expect(push).not.toContain(ATTRIBUTION);
    expect(push).toContain("the run's counts and test results were sent to your TestStaff portal");
    expect(push).toContain("more group in the job summary.");
    expect(push).not.toContain("javascript:");
    const pr = exportComment(result, cmp, { maxGroups: 0, runUrl: "https://github.com/o/r/actions/runs/1" });
    expect(pr).toContain("in [the job summary](https://github.com/o/r/actions/runs/1)");
    expect(pr).toContain("nothing was sent to TestStaff");
    expect(pr.trimEnd().endsWith(`${ATTRIBUTION}</sub>`)).toBe(true);
  });
});

describe("comment escaping", () => {
  const hostile = [
    "@octocat please look [click](https://evil.example/x) ![pixel](https://evil.example/p.png)",
    "pipe | inside \\| and \\\\| and `tick` and ``double`` </details> <img src=x onerror=alert(1)>",
    "<a href=\"https://evil.example\">link</a> https://evil.example/auto www.evil.example #123 :tada: **bold**",
    "```\nfenced\n```\n~~~ tilde",
  ];
  const tests: SynthTest[] = hostile.flatMap((h, i) => [
    { name: `t${i} ${h}`, status: "failed" as const, message: `Error${i}: ${h}`, file: `tests/@x${i}|[y](z).spec.ts`, trace: `at fn${i} (src/h${i}|x.ts:1:1)` },
    { name: `f${i} ${h}`, status: "passed" as const, flaky: true, message: `RetryError${i}: ${h}`, file: "tests/f.spec.ts" },
  ]);

  it("no report text renders as a link, image, mention or HTML; tables keep their cells", async () => {
    const result = await single(tests, { start: T0 });
    for (const history of [emptyHistory("e2e"), await mainHistory(6)]) {
      const md = exportComment(result, compareWithHistory(result, history), { suite: "e2e", runUrl: "https://github.com/o/r/actions/runs/1" });
      const html = render(md);
      expect(html).not.toMatch(/<img|<script/);
      const outside = textOutsideCode(html);
      expect(outside).not.toMatch(/<a /);
      expect(outside).not.toContain("@");
      expect(outside).not.toContain("evil");
      expect(outside).not.toContain(":tada:");
      expect(outside).not.toMatch(/<strong>/);
      tablesIntact(html);
      // Raw lines only in fenced blocks, which close where they should: the details elements are balanced.
      expect((html.match(/<details>/g) ?? []).length).toBe((html.match(/<\/details>/g) ?? []).length);
    }
    const md = exportComment(result, compareWithHistory(result, emptyHistory("e2e")), { suite: "e2e" });
    await expect(md).toMatchFileSnapshot("./__golden__/comment/escaping.md");
  });

  it("a pipe after a backslash cannot end a table cell", async () => {
    const result = await single([{ name: "a\\|b", status: "passed", flaky: true, message: "Error: x\\|y", file: "t.spec.ts" }]);
    const md = exportComment(result, compareWithHistory(result, await mainHistory(6)));
    tablesIntact(render(md));
    expect(md).toContain(`\`a\\${String.fromCharCode(0x200b)}\\|b\``);
  });
});

describe("GitHub's fence limits", () => {
  it("no backtick run longer than 40 survives, so code spans (GitHub: up to 80) and blocks (255) always close", async () => {
    const ticks = (n: number) => "`".repeat(n);
    const evil = `@octocat [click](https://evil.example) ![p](https://evil.example/p.png) <b>bold</b>`;
    const result = await single(
      [
        { name: `${ticks(80)} ${evil}`, status: "failed", message: `Error: x
${ticks(255)}
</details>

${evil}

# Big heading`, file: `${ticks(81)}.spec.ts` },
        { name: `${ticks(300)}`, status: "passed", flaky: true, message: `Error: ${ticks(100)} y`, file: "f.spec.ts" },
      ],
      { start: T0 },
    );
    for (const history of [emptyHistory("e2e"), await mainHistory(6)]) {
      const md = exportComment(result, compareWithHistory(result, history), { suite: "e2e" });
      const longest = Math.max(...(md.match(/`+/g) ?? [""]).map((r) => r.length));
      expect(longest).toBeLessThanOrEqual(41);
      const outside = textOutsideCode(render(md));
      expect(outside).not.toContain("@");
      expect(outside).not.toMatch(/<a |<b>|<h1>/);
    }
  });
});

describe("comment caps", () => {
  it("caps are clamped: negative, fractional or huge values cannot lift the limit", async () => {
    const result = await pullRequestRun();
    const cmp = compareWithHistory(result, emptyHistory("e2e"));
    const md = exportComment(result, cmp, { maxGroups: -1, maxFlaky: 2.7, maxEvidence: Number.NaN, maxChars: 10 });
    expect(md).toContain("…and 3 more groups in the job summary.");
    expect(md).toContain("### Flaky tests");
    expect(md.length).toBeLessThan(10_000);
  });

  it("an empty run or one with skipped tests only does not say all passed", async () => {
    const skipped = await single([{ name: "a", status: "skipped" }]);
    expect(exportComment(skipped, compareWithHistory(skipped, emptyHistory("e2e")))).toContain("No test ran: 1 skipped");
  });

  it("a 10,000-test report with hundreds of groups and flaky tests stays under the limit", async () => {
    const long = "x".repeat(400);
    const many: SynthTest[] = [];
    for (let i = 0; i < 10_000; i++) {
      const kind = i % 20;
      if (kind === 0) many.push({ name: `group ${i} ${long}`, status: "failed", message: `E${i}Error: cause number ${i} ${long}`, file: `tests/f${i}.spec.ts` });
      else if (kind === 1) many.push({ name: `flaky ${i} ${long}`, status: "passed", flaky: true, message: `R${i}Error: retry ${i}`, file: `tests/r${i}.spec.ts` });
      else many.push({ name: `ok ${i}`, status: "passed", file: `tests/ok${i % 50}.spec.ts` });
    }
    const result = await single(many, { start: T0 });
    const cmp = compareWithHistory(result, emptyHistory("e2e"));
    const md = exportComment(result, cmp, { suite: "big" });
    expect(md.length).toBeLessThan(COMMENT_MAX_CHARS);
    expect(md).toMatch(/…and [\d,]+ more groups in the job summary\./);
    expect(md).toMatch(/…and [\d,]+ more flaky tests in the job summary\./);
    expect((md.match(/<details>/g) ?? []).length).toBe(3);
    // Caps set too high still fit: the export steps down until it does.
    const forced = exportComment(result, cmp, { suite: "big", maxGroups: 10_000, maxFlaky: 10_000, maxEvidence: 10_000 });
    expect(forced.length).toBeLessThan(COMMENT_MAX_CHARS);
    expect(forced).toContain("## CI Failure Triage · `big`");
    // A job summary allows more: the same caps fit under a larger limit.
    const summary = exportComment(result, cmp, { suite: "big", maxGroups: 200, maxFlaky: 200, maxEvidence: 10, maxChars: 900_000 });
    expect(summary.length).toBeGreaterThan(COMMENT_MAX_CHARS);
    expect(summary.length).toBeLessThan(900_000);
    expect((summary.match(/<details>/g) ?? []).length).toBe(10);
  });
});
