import { defineConfig } from 'vitest/config';

/**
 * Shared Vitest settings for workspace packages. Merge into a package config with `mergeConfig`.
 * - Workspace packages resolve each other's TypeScript sources through the `@pocketrts/source` export condition,
 *   so tests never depend on a previous build.
 * - The machine is shared: test concurrency stays low.
 */
const conditions = ['@pocketrts/source', 'module', 'node', 'development|production'];

export default defineConfig({
  resolve: { conditions },
  ssr: { resolve: { conditions } },
  test: {
    include: ['tests/**/*.test.ts'],
    maxWorkers: 2,
    minWorkers: 1,
  },
});
