/**
 * Vite configuration for the determinism demo. Workspace packages resolve to their TypeScript sources through the
 * `@pocketrts/source` export condition, so they need no build first. `base: './'` makes every asset URL relative, so
 * the built page works from any path (for example copied under a website's `/demos/` directory).
 */
import { defaultClientConditions, defineConfig } from 'vite';

export default defineConfig({
  base: './',
  resolve: { conditions: ['@pocketrts/source', ...defaultClientConditions] },
  server: { port: 5182 },
  preview: { port: 5182 },
});
