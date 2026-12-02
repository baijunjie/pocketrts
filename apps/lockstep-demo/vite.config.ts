/**
 * Vite configuration for the lockstep demo. Workspace packages resolve to their TypeScript sources through the
 * `@pocketrts/source` export condition, so they need no build first. `base: './'` makes every asset URL relative, so
 * the built page works from any path (for example copied under a website's `/demos/` directory).
 */
import { defaultClientConditions, defineConfig } from 'vite';
import brand from '../brand.json' with { type: 'json' };

export default defineConfig({
  define: { 'import.meta.env.VITE_SITE_NAME': JSON.stringify(brand.name) },
  base: './',
  resolve: { conditions: ['@pocketrts/source', ...defaultClientConditions] },
  server: { port: 5183 },
  preview: { port: 5183 },
});
