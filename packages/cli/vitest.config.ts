import { fileURLToPath } from "node:url";

import { configDefaults, defineConfig } from "vitest/config";

// The engine's source, not its build: `pnpm test` runs before `pnpm build` in CI.
const core = (p: string) => fileURLToPath(new URL(`../core/src/${p}`, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      { find: /^@teststaff\/ci-failure-triage-core\/limits$/, replacement: core("limits.ts") },
      { find: /^@teststaff\/ci-failure-triage-core$/, replacement: core("index.ts") },
    ],
  },
  test: {
    include: ["test/**/*.test.ts"],
    // `dist.test.ts` needs a build first (`pnpm test:dist`).
    exclude: [...configDefaults.exclude, "test/dist.test.ts"],
  },
});
