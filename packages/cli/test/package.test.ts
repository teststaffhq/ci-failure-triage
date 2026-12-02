import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as Record<string, unknown>;

describe("the npm package", () => {
  it("depends on the engine only, pinned exactly at pack time (workspace:* becomes the version)", () => {
    expect(pkg["dependencies"]).toEqual({ "@teststaff/ci-failure-triage-core": "workspace:*" });
    for (const field of ["optionalDependencies", "bundleDependencies", "bundledDependencies"]) {
      expect(pkg[field], field).toBeUndefined();
    }
  });

  it("Anthropic's SDK is an optional peer (installed only by those who choose that provider), tested at its floor", () => {
    expect(pkg["peerDependencies"]).toEqual({ "@anthropic-ai/sdk": "^1.16.0" });
    expect(pkg["peerDependenciesMeta"]).toEqual({ "@anthropic-ai/sdk": { optional: true } });
    const dev = pkg["devDependencies"] as Record<string, string>;
    expect(`^${dev["@anthropic-ai/sdk"]}`).toBe((pkg["peerDependencies"] as Record<string, string>)["@anthropic-ai/sdk"]);
  });

  it("runs nothing on install", () => {
    const scripts = Object.keys((pkg["scripts"] ?? {}) as Record<string, string>);
    for (const hook of ["preinstall", "install", "postinstall", "prepare"]) expect(scripts).not.toContain(hook);
  });

  it("installs the ci-failure-triage command, Node 22 or later", () => {
    expect(pkg["bin"]).toEqual({ "ci-failure-triage": "dist/cli.js" });
    expect(pkg["engines"]).toEqual({ node: ">=22" });
    expect(pkg["type"]).toBe("module");
  });

  it("ships only dist and the legal files, with provenance on", () => {
    expect(pkg["files"]).toEqual(["dist", "LICENSE", "NOTICE", "README.md"]);
    expect(pkg["license"]).toBe("Apache-2.0");
    expect(pkg["publishConfig"]).toEqual({ access: "public", provenance: true });
    // npm checks provenance against this URL: it must name this repository exactly.
    expect((pkg["repository"] as { url: string }).url).toBe("git+https://github.com/teststaffhq/ci-failure-triage.git");
  });
});
