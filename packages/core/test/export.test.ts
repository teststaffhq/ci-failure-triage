import { micromark } from "micromark";
import { gfm, gfmHtml } from "micromark-extension-gfm";
import { describe, expect, it } from "vitest";

import { codeBlock, codeSpan, escapeMarkdown } from "../src/export";
import { analyze, ATTRIBUTION, exportJson, exportMarkdown, exportPrompt, SUMMARY_KEYS, summaryParams } from "../src/index";
import { ctrf, fixture, SCENARIOS, T0 } from "./helpers";

const Z = "\u200b";

async function sample() {
  return analyze(SCENARIOS["playwright-three-runs"]!.map((f) => fixture(f)));
}

/** CommonMark + GFM (autolink literals included), as GitHub renders a job summary or an issue. */
function render(md: string): string {
  return micromark(md, { allowDangerousHtml: true, extensions: [gfm()], htmlExtensions: [gfmHtml()] });
}

describe("Markdown", () => {
  it("is issue-ready, with the attribution line on by default", async () => {
    const md = exportMarkdown(await sample());
    expect(md).toContain("# CI failure triage");
    expect(md).toContain("## Failure groups");
    expect(md).toContain("## Flaky and intermittent tests");
    expect(md.trimEnd().endsWith(ATTRIBUTION)).toBe(true);
    expect(exportMarkdown(await sample(), { attribution: false })).not.toContain("Triaged with TestStaff");
  });

  it("escapes report strings so they cannot format, link or break out of code", async () => {
    expect(escapeMarkdown("a|b `c` *d* [x](http://e) <script>")).toBe("a\\|b \\`c\\` \\*d\\* \\[x\\]\\(http\u200b://e\\) \\<script\\>");
    expect(escapeMarkdown("WWW.a.b www.c.d bob@e.f @octocat")).toBe(`WWW${Z}.a.b www${Z}.c.d bob@${Z}e.f @${Z}octocat`);
    expect(codeSpan("a `b` c")).toBe("``a `b` c``");
    expect(codeSpan("`x`")).toBe("`` `x` ``");
    expect(codeBlock("```js\nboom\n```")).toBe("````text\n```js\nboom\n```\n````");
    const r = await analyze([ctrf("r.json", [{ name: "pipe | name `tick` [link](http://x)", status: "failed", message: "Error: bad | value ` here and there" }])]);
    const md = exportMarkdown(r);
    expect(md).toContain("pipe \\| name \\`tick\\` \\[link\\]\\(http\u200b://x\\)");
  });

  it("renders no link from report text: group headings, test names and reasons (micromark + GFM)", async () => {
    const r = await analyze([
      ctrf("r.json", [
        {
          name: "loads https://evil.example/a and www.evil.example for bob@evil.example, cc @octocat",
          status: "failed",
          file: "tests/https://evil.example/a.spec.ts",
          message: "Error: image https://evil.example/p.png?x=1 did not load from www.evil.example for bob@evil.example, cc @octocat\nat x (a.ts:1:1)",
        },
        // A generic message (fewer than 4 words once masked): its reason names the file.
        { name: "generic", status: "failed", file: "www.evil.example/g.spec.ts", message: "Error: https://evil.example/g" },
        { name: "retries mailto:eve@evil.example and HTTPS://EVIL.EXAMPLE/F", status: "passed", flaky: true, message: "Error: flaked at WWW.EVIL.EXAMPLE" },
      ]),
    ]);
    expect(r.clusters.length).toBeGreaterThanOrEqual(2);
    const md = exportMarkdown(r);
    // The masked pattern lines are as before.
    for (const c of r.clusters) expect(md).toContain(`- Pattern: ${codeSpan(c.display)}`);
    // Each heading holds its title in a code span.
    for (const c of r.clusters) expect(md).toContain(`### ${c.rank}. ${codeSpan(c.title)}`);

    const html = render(md);
    expect(html).toContain("<h3>1. <code>Error: image https://evil.example/p.png?x=1");
    const links = html.match(/<a [^>]*>/g) ?? [];
    expect(links).toEqual(['<a href="https://teststaff.com/tools/ci-failure-triage">']);
    const outside = html
      .replace(/<pre>[\s\S]*?<\/pre>/g, " ")
      .replace(/<code>[\s\S]*?<\/code>/g, " ")
      .replace(/<a href="https:\/\/teststaff\.com\/tools\/ci-failure-triage">https:\/\/teststaff\.com\/tools\/ci-failure-triage<\/a>/g, " ");
    // Outside code, nothing GitHub would autolink or mention is left whole.
    expect(outside).toContain("evil.example");
    expect(outside).not.toMatch(/[a-z]:\/\/|www\.|@[\w.-]/i);
  });
});

describe("JSON", () => {
  it("is the engine's result; the per-test part is the ingest tests[] shape", async () => {
    const body = JSON.parse(exportJson(await sample())) as { runs: { tests: Record<string, unknown>[] }[]; attribution?: string; summary: object };
    for (const run of body.runs) {
      for (const t of run.tests) expect(Object.keys(t).sort()).toEqual(["duration_ms", "file", "name", "retries", "status"]);
    }
    expect(body.runs[0]!.tests).toContainEqual({ name: "[chromium] flaky: fails first attempt then passes", file: "a.spec.ts", status: "flaky", retries: 1, duration_ms: 22 });
    expect(body.attribution).toBe(ATTRIBUTION);
    expect(JSON.parse(exportJson(await sample(), { attribution: false })).attribution).toBeUndefined();
  });
});

describe("redacted prompt", () => {
  it("carries templates and counts only: no raw values, files or test names", async () => {
    const r = await analyze([
      ctrf(
        "r.json",
        [
          {
            name: "secret checkout test",
            file: "tests/secret-area.spec.ts",
            status: "failed",
            message: "Error: user jane@example.com got 500 from https://api.example.com/v1/orders/98765 at 10.0.0.7",
          },
        ],
        { start: T0 },
      ),
    ]);
    const prompt = exportPrompt(r);
    for (const raw of ["jane@example.com", "api.example.com", "98765", "10.0.0.7", "secret checkout test", "secret-area"]) {
      expect(prompt, raw).not.toContain(raw);
    }
    expect(prompt).toContain("Pattern: error: user <email> got <n> from <url> at <ip>");
    expect(prompt).not.toContain("Triaged with");
    expect(exportPrompt(r, { includeTestNames: true })).toContain("Tests: secret checkout test");
  });
});

describe("summary link", () => {
  it("holds only the allowed keys, each an integer or the format", async () => {
    const params = summaryParams((await sample()).summary);
    expect(Object.keys(params)).toEqual([...SUMMARY_KEYS]);
    for (const [k, v] of Object.entries(params)) {
      if (k === "format") expect(["playwright-json", "junit-xml", "mochawesome-json", "ctrf-json", "mixed"]).toContain(v);
      else expect(v, k).toMatch(/^\d+$/);
    }
  });

  it("the format is mixed when runs differ", async () => {
    const r = await analyze([fixture("ctrf/ctrf-v0.3.json"), fixture("junit/jest-junit.xml")]);
    expect(r.summary.format).toBe("mixed");
  });
});
