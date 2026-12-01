import type { Env } from "../../packages/cli/src/ci-env";

import type { Cache } from "./main";

/**
 * GitHub's cache toolkit (`@actions/cache`) as the Action uses it. The toolkit does not throw when a restore fails
 * (a server error, a timeout, a broken download): it logs a warning or an error and answers "no hit", exactly as for
 * a cache that is empty. Saving after such a run would replace the default branch's history with this run alone, so
 * a restore that logged a failure is reported as one. The toolkit's `ACTIONS_CACHE_MODE` rule is applied the same way
 * (unset or unknown: read and write).
 */

export interface Toolkit {
  isFeatureAvailable(): boolean;
  restoreCache(paths: string[], primaryKey: string, restoreKeys?: string[]): Promise<string | undefined>;
  saveCache(paths: string[], key: string): Promise<number>;
}

export interface Out {
  write: (chunk: string | Uint8Array, ...rest: never[]) => boolean;
}

export class RestoreFailed extends Error {
  constructor() {
    super("The cache toolkit reported a failed restore.");
  }
}

const MODES = new Set(["none", "read", "write", "write-only"]);

function mode(env: Env): string {
  return (env["ACTIONS_CACHE_MODE"] ?? "").trim().toLowerCase();
}

export function toolkitCache(toolkit: Toolkit, env: Env, out: Out): Cache {
  return {
    available: () => toolkit.isFeatureAvailable(),
    readable: () => !MODES.has(mode(env)) || mode(env) === "read" || mode(env) === "write",
    writable: () => !MODES.has(mode(env)) || mode(env) === "write" || mode(env) === "write-only",
    restore: async (paths, key, restoreKeys) => {
      // Watch the workflow commands the toolkit writes while it restores: a warning or an error means it failed.
      let failed = false;
      const write = out.write;
      out.write = ((chunk: string | Uint8Array, ...rest: never[]) => {
        const text = typeof chunk === "string" ? chunk : Buffer.from(chunk).toString("utf8");
        if (/^::(warning|error)\b/m.test(text)) failed = true;
        return write.call(out, chunk, ...rest);
      }) as Out["write"];
      try {
        const hit = await toolkit.restoreCache(paths, key, restoreKeys);
        if (!hit && failed) throw new RestoreFailed();
        return hit;
      } finally {
        out.write = write;
      }
    },
    save: (paths, key) => toolkit.saveCache(paths, key),
  };
}
