import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

// The static catalog has no Node server. Run the package here and ship only the small result table.
const script = fileURLToPath(new URL('./sample.ts', import.meta.url));
const data = execFileSync(process.execPath, ['--experimental-strip-types', '--conditions=@pocketrts/source', script],
  { encoding: 'utf8' });

export default defineConfig({
  base: './',
  define: { __REPORTS__: JSON.stringify(JSON.parse(data)) },
  server: { port: 5189 },
  preview: { port: 5189 },
});
