import { mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";

import type { InputFile } from "@teststaff/ci-failure-triage-core";

import { main } from "../src/main";
import type { SummaryDeps } from "../src/summary/index";

export const FIXTURES = fileURLToPath(new URL("../../../fixtures/", import.meta.url));
export const fx = (rel: string) => join(FIXTURES, rel);

/** The engine's golden scenarios (packages/core/test/helpers.ts), one CLI call each. */
export { SCENARIOS } from "../../core/test/helpers";

/** Every fixture report, for the no-network run. */
export const ALL_FIXTURES = [
  "ctrf/ctrf-legacy.json",
  "ctrf/ctrf-v0.3.json",
  "junit/duplicate-testcases.xml",
  "junit/jest-junit.xml",
  "junit/pytest.xml",
  "junit/surefire-reruns.xml",
  "mochawesome/merged.json",
  "mochawesome/run1.json",
  "mochawesome/run2.json",
  "playwright/junit-broken.xml",
  "playwright/junit-ci-nocolor.xml",
  "playwright/junit-ci.xml",
  "playwright/junit-mixed.xml",
  "playwright/junit-shard1.xml",
  "playwright/junit-shard2.xml",
  "playwright/report-broken.json",
  "playwright/report-ci-nocolor.json",
  "playwright/report-ci.json",
  "playwright/report-mixed.json",
  "playwright/report-shard1.json",
  "playwright/report-shard2.json",
];

/** A file as the page passes it: base name, lastModified, bytes. */
export function asPageFile(path: string): InputFile {
  return { name: basename(path), lastModified: Math.trunc(statSync(path).mtimeMs), data: new Uint8Array(readFileSync(path)) };
}

export interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

export async function run(
  argv: string[],
  opts: { cwd?: string; env?: Record<string, string | undefined>; sleep?: (ms: number) => Promise<void>; summaryDeps?: SummaryDeps } = {},
): Promise<RunResult> {
  let stdout = "";
  let stderr = "";
  const code = await main(argv, {
    stdout: (t) => (stdout += t),
    stderr: (t) => (stderr += t),
    env: opts.env ?? {},
    cwd: opts.cwd ?? process.cwd(),
    ...(opts.sleep ? { sleep: opts.sleep } : {}),
    ...(opts.summaryDeps ? { summaryDeps: opts.summaryDeps } : {}),
  });
  return { code, stdout, stderr };
}

export function tempDir(): { dir: string; done: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "cft-cli-"));
  return { dir, done: () => rmSync(dir, { recursive: true, force: true }) };
}

const enc = (s: string) => new TextEncoder().encode(s);

/** A zip with stored (uncompressed) entries: enough for the engine's reader, no library. */
export function makeZip(items: { name: string; data: Uint8Array }[]): Uint8Array {
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const it of items) {
    const name = enc(it.name);
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint32(18, it.data.byteLength, true);
    local.setUint32(22, it.data.byteLength, true);
    local.setUint16(26, name.byteLength, true);
    parts.push(new Uint8Array(local.buffer), name, it.data);
    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(8, 0x800, true);
    cen.setUint32(20, it.data.byteLength, true);
    cen.setUint32(24, it.data.byteLength, true);
    cen.setUint16(28, name.byteLength, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), name);
    offset += 30 + name.byteLength + it.data.byteLength;
  }
  const cdSize = central.reduce((n, p) => n + p.byteLength, 0);
  const eocd = new DataView(new ArrayBuffer(22));
  eocd.setUint32(0, 0x06054b50, true);
  eocd.setUint16(8, items.length, true);
  eocd.setUint16(10, items.length, true);
  eocd.setUint32(12, cdSize, true);
  eocd.setUint32(16, offset, true);
  const all = [...parts, ...central, new Uint8Array(eocd.buffer)];
  const out = new Uint8Array(all.reduce((n, p) => n + p.byteLength, 0));
  let o = 0;
  for (const p of all) {
    out.set(p, o);
    o += p.byteLength;
  }
  return out;
}

/** A synthetic CTRF report. */
export function ctrfText(tests: { name: string; status: "passed" | "failed" | "skipped"; message?: string; flaky?: boolean }[], opts: { start?: number; commit?: string } = {}): string {
  return JSON.stringify({
    reportFormat: "CTRF",
    specVersion: "0.0.0",
    results: {
      tool: { name: "synthetic" },
      summary: { tests: tests.length, passed: 0, failed: 0, skipped: 0, pending: 0, other: 0, start: opts.start ?? 0, stop: opts.start ?? 0 },
      tests: tests.map((t) => ({
        name: t.name,
        status: t.status,
        duration: 10,
        filePath: "tests/x.spec.ts",
        ...(t.message ? { message: t.message } : {}),
        ...(t.flaky ? { flaky: true, retries: 1, retryAttempts: [{ attempt: 1, status: "failed", message: t.message ?? "Error: flaked" }] } : {}),
      })),
      ...(opts.commit ? { environment: { commit: opts.commit } } : {}),
    },
  });
}
