import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { loadWorkerGames } from './worker-env.ts';

const require = createRequire(import.meta.url);
const wrangler = join(dirname(require.resolve('wrangler/package.json')), 'bin/wrangler.js');
const definition = `__SIGNAL_WORKER_GAMES__:${JSON.stringify(loadWorkerGames())}`;
const result = spawnSync(process.execPath, [wrangler, ...process.argv.slice(2), '--define', definition], {
  stdio: 'inherit',
  env: { ...process.env, WRANGLER_BUILD_CONDITIONS: '@pocketrts/source,workerd,worker,browser' },
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
