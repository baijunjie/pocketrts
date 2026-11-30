/**
 * Vite configuration for the netplay demo.
 *
 * - Workspace packages resolve to their TypeScript sources through the `@pocketrts/source` export condition, so
 *   `packages/net` and `packages/lockstep` need no build first.
 * - Build version: a production build fills `VITE_BUILD_VERSION` with a hash of everything that ends up in the
 *   bundle (this app's `src/`, the sources of the netplay packages and the lockfile).
 *   Identical code gives the same version, any change gives another one, and only identical versions share a room
 *   (lockstep needs identical code on every peer). An explicit `VITE_BUILD_VERSION` wins; the dev server uses `dev`.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { posix } from 'node:path';
import { defaultClientConditions, defineConfig } from 'vite';

/** Hash of the given directories and files, by POSIX relative path (independent of OS and checkout location); dot files skipped. */
function sourceHash(root: string, entries: string[]): string {
  const h = createHash('sha256');
  const add = (p: string): void => {
    const full = posix.join(root, p);
    if (statSync(full).isDirectory()) {
      for (const name of readdirSync(full).sort()) if (!name.startsWith('.')) add(posix.join(p, name));
    } else {
      h.update(p).update(readFileSync(full));
    }
  };
  for (const e of entries) add(e);
  return h.digest('hex').slice(0, 12);
}

export default defineConfig(({ command }) => {
  const define: Record<string, string> = {};
  if (command === 'build' && !process.env.VITE_BUILD_VERSION) {
    const version = sourceHash('../..', ['apps/netplay-demo/src', 'packages/net/src', 'packages/lockstep/src', 'pnpm-lock.yaml']);
    define['import.meta.env.VITE_BUILD_VERSION'] = JSON.stringify(version);
  }
  return {
    define,
    build: { rollupOptions: { input: ['index.html', 'client.html'] } },
    resolve: { conditions: ['@pocketrts/source', ...defaultClientConditions] },
    server: { port: 5180 },
    preview: { port: 5180 },
  };
});
