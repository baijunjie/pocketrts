import type { GameLimits } from '@pocketrts/net/protocol';
import { parseGames } from '../games.js';

interface WorkerGame {
  origin: string;
  limits: Partial<GameLimits>;
}

declare const __SIGNAL_WORKER_GAMES__: Record<string, WorkerGame>;

const configuredGames = __SIGNAL_WORKER_GAMES__;
if (typeof configuredGames !== 'object' || configuredGames === null || Array.isArray(configuredGames)) {
  throw new Error('SIGNAL_WORKER_GAMES must be an object of game IDs');
}
for (const [game, settings] of Object.entries(configuredGames)) {
  const origin = typeof settings?.origin === 'string' ? URL.parse(settings.origin) : null;
  if (!origin || !['https:', 'http:'].includes(origin.protocol) || settings.origin !== origin.origin) {
    throw new Error(`SIGNAL_WORKER_GAMES has an invalid origin for "${game}"`);
  }
}

// Keep the Worker's registry subject to the same game ID and limit checks as the Node service.
parseGames(Object.fromEntries(Object.entries(configuredGames).map(([game, settings]) => [game, settings.limits])));

export const workerGames: Readonly<Record<string, WorkerGame | undefined>> = configuredGames;
