import { describe, expect, it } from 'vitest';
import {
  CODE_ALPHABET, CODE_LEN, DEFAULT_GAME_LIMITS, GAME_ID, LIMITS, isText, validHostText, validJoinText, validRoomSize, validUpdate,
} from '@pocketrts/net/protocol';

describe('protocol', () => {
  it('splits global transport limits from per-game limits', () => {
    expect(Object.keys(LIMITS).sort()).toEqual(['burst', 'msgBytes', 'passwordTries', 'perSecond', 'textLen']);
    expect(DEFAULT_GAME_LIMITS).toEqual({ maxPlayers: 8, minPlayers: 2, roomsPerNet: 8 });
    expect(Object.isFrozen(DEFAULT_GAME_LIMITS)).toBe(true);
  });

  it('accepts lowercase game ids up to 32 characters', () => {
    for (const id of ['demo', 'tower-rush', '0', 'a'.repeat(32)]) expect(GAME_ID.test(id), id).toBe(true);
    for (const id of ['', '-demo', 'Demo', 'a/b', 'a_b', 'a'.repeat(33), 'demo\n']) expect(GAME_ID.test(id), id).toBe(false);
  });

  it('room codes avoid confusable characters', () => {
    expect(CODE_LEN).toBe(6);
    expect(CODE_ALPHABET).not.toMatch(/[0O1IL]/);
  });

  it('text: a string of min to textLen UTF-16 code units', () => {
    const max = 'x'.repeat(LIMITS.textLen);
    expect(isText('')).toBe(true);
    expect(isText('', 1)).toBe(false);
    expect(isText(max, 1)).toBe(true);
    expect(isText(max + 'x')).toBe(false);
    expect(isText('€'.repeat(LIMITS.textLen))).toBe(true);
    for (const v of [undefined, null, 5, {}]) expect(isText(v)).toBe(false);
  });

  it('host and join text: names must not be empty, a missing password or target counts as empty', () => {
    const long = 'x'.repeat(LIMITS.textLen + 1);
    expect(validHostText({ name: 'r', hostName: 'h' })).toBe(true);
    expect(validHostText({ name: 'r', hostName: 'h', password: '' })).toBe(true);
    for (const bad of [{ name: '' }, { hostName: '' }, { name: long }, { hostName: long }, { password: long }]) {
      expect(validHostText({ name: 'r', hostName: 'h', ...bad }), JSON.stringify(bad)).toBe(false);
    }
    expect(validJoinText({ code: 'K7Q2MX' })).toBe(true);
    expect(validJoinText({ room: 'abc', password: 'pw' })).toBe(true);
    for (const bad of [{ room: long }, { code: long }, { code: 'K7Q2MX', password: long }]) {
      expect(validJoinText(bad), JSON.stringify(bad)).toBe(false);
    }
  });

  it('room size: an integer, within the limits once known', () => {
    expect(validRoomSize(4, null)).toBe(true);
    expect(validRoomSize(99, null)).toBe(true);
    expect(validRoomSize(2.5, null)).toBe(false);
    expect(validRoomSize(Number.NaN, null)).toBe(false);
    expect(validRoomSize(DEFAULT_GAME_LIMITS.minPlayers, DEFAULT_GAME_LIMITS)).toBe(true);
    expect(validRoomSize(DEFAULT_GAME_LIMITS.maxPlayers, DEFAULT_GAME_LIMITS)).toBe(true);
    expect(validRoomSize(DEFAULT_GAME_LIMITS.minPlayers - 1, DEFAULT_GAME_LIMITS)).toBe(false);
    expect(validRoomSize(DEFAULT_GAME_LIMITS.maxPlayers + 1, DEFAULT_GAME_LIMITS)).toBe(false);
  });

  it('update: whole numbers of at least 1 within max, and a known state', () => {
    expect(validUpdate({ players: 1, state: 'lobby' }, 4)).toBe(true);
    expect(validUpdate({ players: 4, state: 'playing', seats: 4 }, 4)).toBe(true);
    expect(validUpdate({ players: 9, state: 'lobby' }, Infinity)).toBe(true);
    for (const bad of [
      { players: 0, state: 'lobby' },
      { players: 5, state: 'lobby' },
      { players: 1.5, state: 'lobby' },
      { players: 1, state: 'lobby', seats: 0 },
      { players: 1, state: 'lobby', seats: 5 },
      { players: 1, state: 'over' },
    ]) {
      expect(validUpdate(bad, 4), JSON.stringify(bad)).toBe(false);
    }
  });
});
