/**
 * Game registry: which games this service serves and each one's limits. Allowlist only: a game that is not listed
 * is refused at the WebSocket upgrade (accepted and closed at once with `CLOSE.game`), so nobody can open lobbies for
 * arbitrary names.
 */
import { GAME_ID, type GameLimits } from '@pocketrts/net/protocol';
import { resolveLimits } from './core.js';

/** Game id → limits for that game; missing fields use `DEFAULT_GAME_LIMITS`. */
export type GamesConfig = Record<string, Partial<GameLimits>>;

/** Development default when no registry is given. */
export const DEV_GAMES: Readonly<GamesConfig> = Object.freeze({ demo: {} });

const LIMIT_KEYS = ['maxPlayers', 'minPlayers', 'roomsPerNet'] as const satisfies readonly (keyof GameLimits)[];

/**
 * Validate a registry, given as a JSON string or an already parsed value. Throws an `Error` naming the first
 * problem: invalid JSON, a game id that does not match `GAME_ID`, an unknown field, a limit that is not a positive
 * integer, or `minPlayers` above `maxPlayers` (after defaults).
 */
export function parseGames(input: unknown): GamesConfig {
  let v = input;
  if (typeof v === 'string') {
    try {
      v = JSON.parse(v);
    } catch {
      throw new Error('games config: not valid JSON');
    }
  }
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new Error('games config: expected an object of game id → limits');
  const out: GamesConfig = {};
  for (const [game, limits] of Object.entries(v)) {
    if (!GAME_ID.test(game)) throw new Error(`games config: invalid game id "${game}"`);
    if (typeof limits !== 'object' || limits === null || Array.isArray(limits)) throw new Error(`games config: limits of "${game}" must be an object`);
    const entry: Partial<GameLimits> = {};
    for (const [key, value] of Object.entries(limits)) {
      if (!(LIMIT_KEYS as readonly string[]).includes(key)) throw new Error(`games config: unknown field "${key}" for "${game}"`);
      if (!Number.isInteger(value) || (value as number) < 1) throw new Error(`games config: "${game}".${key} must be a positive integer`);
      entry[key as keyof GameLimits] = value as number;
    }
    const resolved = resolveLimits(entry);
    if (resolved.minPlayers > resolved.maxPlayers) throw new Error(`games config: "${game}" has minPlayers above maxPlayers`);
    out[game] = entry;
  }
  return out;
}

/**
 * The game id addressed by a request path: its last non-empty segment (so the service may sit under a base path, and
 * a trailing slash is tolerated). `null` when there is none or it does not match `GAME_ID`.
 */
export function gameFromPath(pathname: string): string | null {
  const last = pathname.split('/').filter(Boolean).at(-1);
  return last !== undefined && GAME_ID.test(last) ? last : null;
}

/** The registered game addressed by a request path, or `null` (unknown or malformed: refuse with `CLOSE.game`). */
export function resolveGame(games: Readonly<GamesConfig>, pathname: string): string | null {
  const game = gameFromPath(pathname);
  return game !== null && Object.hasOwn(games, game) ? game : null;
}
