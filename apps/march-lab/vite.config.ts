/**
 * Vite configuration for the march lab. Workspace packages resolve to their TypeScript sources through the
 * `@pocketrts/source` export condition, so they need no build first. `base: './'` makes every asset URL relative.
 */
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: { conditions: ['@pocketrts/source', ...defaultClientConditions] },
  worker: { format: 'es' },
  server: { port: 5185 },
  preview: { port: 5185 },
});
