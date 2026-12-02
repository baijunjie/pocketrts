import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export function loadWorkerGames(): unknown {
  const file = new URL('../.env', import.meta.url);
  const { SIGNAL_WORKER_GAMES } = parseEnv(readFileSync(file, 'utf8'));
  if (!SIGNAL_WORKER_GAMES) throw new Error('SIGNAL_WORKER_GAMES is required in apps/signal/.env');
  return JSON.parse(SIGNAL_WORKER_GAMES);
}
