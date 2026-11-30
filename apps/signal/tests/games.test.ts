import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CLOSE, DEFAULT_GAME_LIMITS, type ServerMsg } from '@pocketrts/net/protocol';
import { describe, expect, it } from 'vitest';
import { SignalCore, resolveLimits, type Effect } from '../src/core.js';
import { DEV_GAMES, gameFromPath, parseGames, resolveGame } from '../src/games.js';
import { loadGames } from '../src/node/config.js';

/** Open a connection that has said hello; returns its id and an inbox of what the core sent it. */
function client(core: SignalCore, inbox: Map<string, ServerMsg[]>, closed: Map<string, number>, net = 'lan') {
  const id = core.open(net);
  inbox.set(id, []);
  const apply = (effects: Effect[]): void => {
    for (const e of effects) {
      if ('close' in e) closed.set(e.close, e.code);
      else inbox.get(e.to)?.push(e.msg);
    }
  };
  const send = (m: object): void => apply(core.message(id, JSON.stringify(m)));
  send({ t: 'hello', version: 'v1' });
  return { id, send, last: () => inbox.get(id)!.at(-1) };
}

function harness(limits?: object) {
  const core = new SignalCore({ limits });
  const inbox = new Map<string, ServerMsg[]>();
  const closed = new Map<string, number>();
  return { core, closed, conn: (net?: string) => client(core, inbox, closed, net) };
}

describe('per-game limits in the core', () => {
  it('defaults to DEFAULT_GAME_LIMITS; partial limits fill the rest from the defaults', () => {
    expect(new SignalCore().limits).toEqual(DEFAULT_GAME_LIMITS);
    expect(new SignalCore({ limits: { maxPlayers: 4 } }).limits).toEqual({ ...DEFAULT_GAME_LIMITS, maxPlayers: 4 });
    expect(resolveLimits({ roomsPerNet: undefined })).toEqual(DEFAULT_GAME_LIMITS);
  });

  it('maxPlayers and minPlayers bound the room size a host may ask for', () => {
    const h = harness({ minPlayers: 3, maxPlayers: 4 });
    const ok = (max: number): boolean => {
      const c = h.conn();
      c.send({ t: 'host', name: 'r', hostName: 'h', max });
      expect(h.closed.has(c.id)).toBe(false);
      return c.last()?.t === 'hosted';
    };
    expect(ok(3)).toBe(true);
    expect(ok(4)).toBe(true);
    expect(ok(2)).toBe(false);
    expect(ok(5)).toBe(false);
  });

  it('hello is answered with the limits of this game, defaults filled in', () => {
    const h = harness({ maxPlayers: 4 });
    const c = h.conn();
    expect(c.last()).toEqual({ t: 'limits', limits: { ...DEFAULT_GAME_LIMITS, maxPlayers: 4 } });
  });

  it('roomsPerNet caps rooms per network key', () => {
    const h = harness({ roomsPerNet: 1 });
    const a = h.conn();
    a.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(a.last()?.t).toBe('hosted');
    const b = h.conn();
    b.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(b.last()).toEqual({ t: 'refused', reason: 'rooms' });
    const elsewhere = h.conn('other');
    elsewhere.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(elsewhere.last()?.t).toBe('hosted');
  });

  it('two cores apply their own limits independently', () => {
    const duel = harness({ maxPlayers: 2, roomsPerNet: 1 });
    const party = harness();
    const d = duel.conn();
    d.send({ t: 'host', name: 'r', hostName: 'h', max: 8 });
    expect(d.last()).toEqual({ t: 'refused', reason: 'limits' });
    expect(duel.closed.has(d.id)).toBe(false);
    const p = party.conn();
    p.send({ t: 'host', name: 'r', hostName: 'h', max: 8 });
    expect(p.last()?.t).toBe('hosted');
    const p2 = party.conn();
    p2.send({ t: 'host', name: 'r', hostName: 'h', max: 2 });
    expect(p2.last()?.t).toBe('hosted');
  });
});

describe('game registry', () => {
  it('accepts a JSON string or an object of valid game ids with partial limits', () => {
    expect(parseGames('{"demo":{},"duel":{"maxPlayers":2,"roomsPerNet":4}}')).toEqual({ demo: {}, duel: { maxPlayers: 2, roomsPerNet: 4 } });
    expect(parseGames({ 'pocket-war': { minPlayers: 2 } })).toEqual({ 'pocket-war': { minPlayers: 2 } });
    expect(parseGames('{}')).toEqual({});
  });

  it('rejects invalid JSON, shapes, game ids, fields and limits', () => {
    for (const bad of [
      'not json',
      '[]',
      'null',
      '"demo"',
      '{"Demo":{}}',
      '{"-demo":{}}',
      `{"${'a'.repeat(33)}":{}}`,
      '{"demo":null}',
      '{"demo":[]}',
      '{"demo":{"players":4}}',
      '{"demo":{"maxPlayers":0}}',
      '{"demo":{"maxPlayers":2.5}}',
      '{"demo":{"roomsPerNet":"8"}}',
      '{"demo":{"minPlayers":5,"maxPlayers":4}}',
      '{"demo":{"maxPlayers":1}}',
    ]) {
      expect(() => parseGames(bad), bad).toThrow(/games config/);
    }
  });

  it('takes the game id from the last path segment and checks it against the registry', () => {
    expect(gameFromPath('/demo')).toBe('demo');
    expect(gameFromPath('/demo/')).toBe('demo');
    expect(gameFromPath('/signal/demo')).toBe('demo');
    expect(gameFromPath('/')).toBeNull();
    expect(gameFromPath('')).toBeNull();
    expect(gameFromPath('/Demo')).toBeNull();
    expect(gameFromPath('/de%20mo')).toBeNull();
    const games = { demo: {}, duel: { maxPlayers: 2 } };
    expect(resolveGame(games, '/duel')).toBe('duel');
    expect(resolveGame(games, '/other')).toBeNull();
    // Inherited object keys are not registered games
    expect(resolveGame(games, '/constructor')).toBeNull();
  });
});

describe('Node registry source', () => {
  it('uses --games <file> first, then SIGNAL_GAMES, then the development default', () => {
    const dir = mkdtempSync(join(tmpdir(), 'signal-games-'));
    const file = join(dir, 'games.json');
    writeFileSync(file, '{"from-file":{"maxPlayers":4}}');
    const env = { SIGNAL_GAMES: '{"from-env":{}}' };
    expect(loadGames(['--games', file], env)).toEqual({ games: { 'from-file': { maxPlayers: 4 } }, source: file });
    expect(loadGames([], env)).toEqual({ games: { 'from-env': {} }, source: 'SIGNAL_GAMES' });
    expect(loadGames([], {}).games).toEqual(DEV_GAMES);
    expect(() => loadGames(['--games'], {})).toThrow(/--games/);
    expect(() => loadGames([], { SIGNAL_GAMES: '{"Bad":{}}' })).toThrow(/invalid game id/);
  });
});
