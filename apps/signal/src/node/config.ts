/**
 * Configuration of the Node entry: the game registry (from `--games <file>`, `SIGNAL_GAMES` or the development
 * default) and the listening address (PORT, HOST).
 */
import { readFileSync } from 'node:fs';
import { DEV_GAMES, parseGames, type GamesConfig } from '../games.js';

/** Resolve the game registry from the command line arguments and environment. Throws on an invalid registry. */
export function loadGames(argv: readonly string[], env: Record<string, string | undefined>): { games: GamesConfig; source: string } {
  const at = argv.indexOf('--games');
  if (at >= 0) {
    const file = argv[at + 1];
    if (!file) throw new Error('--games needs a file path');
    return { games: parseGames(readFileSync(file, 'utf8')), source: file };
  }
  if (env.SIGNAL_GAMES) return { games: parseGames(env.SIGNAL_GAMES), source: 'SIGNAL_GAMES' };
  return { games: { ...DEV_GAMES }, source: 'development default' };
}

/**
 * The address to listen on: `PORT` (default 8787; anything that is not an integer from 1 to 65535 falls back to it)
 * and `HOST` (default 0.0.0.0, so other devices on the LAN can connect).
 */
export function listenAddress(env: Record<string, string | undefined>): { port: number; host: string } {
  const port = Number(env.PORT);
  return { port: Number.isInteger(port) && port >= 1 && port <= 65535 ? port : 8787, host: env.HOST || '0.0.0.0' };
}
