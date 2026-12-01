import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

// The engine's source, as the bundle uses it (build.mjs aliases it the same way).
const core = (p: string) => fileURLToPath(new URL(`../packages/core/src/${p}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@teststaff\/ci-failure-triage-core\/limits$/, replacement: core("limits.ts") },
      { find: /^@teststaff\/ci-failure-triage-core$/, replacement: core("index.ts") },
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
  },
});
