import type { GameLimits } from '@pocketrts/net/protocol';
import { parseGames } from '../games.js';

interface WorkerGame {
  origin: string;
  limits: Partial<GameLimits>;
}

const configuredGames = {
  demo: { origin: 'https://pocketrts.com', limits: {} },
  'pocket-war': { origin: 'https://war.pocketrts.com', limits: { maxPlayers: 8 } },
} satisfies Record<string, WorkerGame>;

// Keep the Worker's registry subject to the same game ID and limit checks as the Node service.
parseGames(Object.fromEntries(Object.entries(configuredGames).map(([game, settings]) => [game, settings.limits])));

export const workerGames: Readonly<Record<string, WorkerGame | undefined>> = configuredGames;
