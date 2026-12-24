/** The Kit over real room sessions of `@pocketrts/net` (fake transports, the real signaling core): the two packages fit without an adapter. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { channels, type Channel } from '../../net/src/channels.js';
import { MATCH_LEASE_MS } from '../../net/src/protocol.js';
import { resumeMatch } from '../../net/src/room.js';
import { World, settle, tick } from '../../net/tests/harness.js';
import { connectMatch, type MatchEvent } from '../src/kit.js';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

const encoder = new TextEncoder(), decoder = new TextDecoder();

/** The world is the ordered list of commands with the slots they ran in. */
function player(channel: Channel, members: number[], gate: { restore?: Promise<void> } = {}) {
  const world = { slot: 0, log: [] as string[] };
  const match = connectMatch<string>(channel, {
    encode: c => c,
    decode: d => d,
    authorize: (from, c) => c.startsWith(`move${from}`),
    step(commands) {
      for (const c of commands) world.log.push(`${world.slot}:${c}`);
      world.slot++;
    },
    checksum: () => [...JSON.stringify(world)].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) | 0, 7),
    takeover: id => [`takeover${id}`],
    handback: id => [`handback${id}`],
    save: () => encoder.encode(JSON.stringify(world)),
    async restore(data) {
      const wait = gate.restore;
      gate.restore = undefined;
      await wait;
      Object.assign(world, JSON.parse(decoder.decode(data)));
    },
  }, { members, now: () => performance.now() });
  const events: MatchEvent[] = [];
  match.onEvent = e => void events.push(e);
  return { match, world, events, gate };
}

async function start() {
  const room = new World();
  const a = await room.create('a'), b = await room.join('b', a.code!), c = await room.join('c', a.code!);
  const sessions = [a, b, c], ids = [0, 1, 2];
  const players = sessions.map(s => player(channels(s).channel('lockstep'), ids));
  const tickets = await settle(Promise.all(sessions.map(s => s.enterResumableMatch())));
  for (const p of players) p.match.ready();
  async function run(ms: number) {
    for (let t = 0; t < ms; t += 50) {
      await tick(50);
      for (const p of players) p.match.frame(50);
    }
  }
  const open = (id: number, node: string) => () =>
    resumeMatch(room.deps(node), tickets[id]).then(s => channels(s).channel('lockstep'));
  async function reconnect(id: number, node: string) {
    const done = players[id].match.reconnect(open(id, node));
    while (players[id].match.stage === 'connecting') await run(50);
    await done;
  }
  return { room, tickets, sessions, players, run, reconnect };
}

it('returns a player over a replacement session, which may then succeed the host', async () => {
  const { sessions, players, run, reconnect } = await start();
  await run(2000);
  sessions[1].leave();
  await run(2000);
  expect(players[1].match.stage).toBe('offline');
  await reconnect(1, 'b2');
  expect(players[1].match.stage).not.toBe('playing');
  expect(players[1].match.submit('move1')).toBe(false);
  await run(5000);
  expect(players[1].match.stage).toBe('playing');
  expect(players[1].match.submit('move1')).toBe(true);
  await run(1000);
  const events = players[0].world.log.map(e => e.split(':')[1]);
  expect(events).toEqual(['takeover1', 'handback1', 'move1']);
  sessions[0].leave();
  await run(MATCH_LEASE_MS + 4000);
  const host = players[1].match.scheduler!.host;
  expect([1, 2]).toContain(host);
  expect(players[2].match.scheduler!.host).toBe(host);
  expect(players.slice(1).map(p => p.match.stage)).toEqual(['playing', 'playing']);
  expect(players[1].world.log).toEqual(players[2].world.log);
  expect(players[1].world.log.at(-1)).toMatch(/takeover0$/);
}, 20_000);

it('keeps the new links of a player that is back before the host announces its drop', async () => {
  const { room, tickets, sessions, players, run } = await start();
  await run(2000);
  sessions[1].leave();
  // No frames run meanwhile, so the turn with the drop comes after the return
  const session = await settle(resumeMatch(room.deps('b2'), tickets[1]));
  expect(sessions.every((s, i) => i === 1 || s.members.has(1))).toBe(true);
  expect(players[0].match.scheduler!.members.has(1)).toBe(true);
  const attached = players[1].match.reconnect(async () => channels(session).channel('lockstep'));
  await run(5000);
  expect(await attached).toBe(true);
  expect(players[1].events.map(e => e.type)).toEqual(['disconnected', 'connected', 'returned']);
  expect(players[1].match.stage).toBe('playing');
  expect(sessions[0].members.has(1) && sessions[2].members.has(1)).toBe(true);
  expect(players[0].world.log.map(e => e.split(':')[1])).toEqual(['takeover1', 'handback1']);
  sessions[0].leave();
  await run(MATCH_LEASE_MS + 4000);
  expect(players.slice(1).map(p => p.match.stage)).toEqual(['playing', 'playing']);
  expect(players[1].world.log).toEqual(players[2].world.log);
}, 20_000);

it('does not let a restore that outlived its connection overwrite the next one', async () => {
  const { sessions, players, run, reconnect } = await start();
  await run(2000);
  sessions[0].leave();
  // The former host asks for a snapshot, because it may have run turns nobody else received
  await run(MATCH_LEASE_MS + 4000);
  let release!: () => void;
  players[0].gate.restore = new Promise<void>(resolve => { release = resolve; });
  await reconnect(0, 'a2');
  await run(500);
  expect(players[0].match.stage).toBe('restoring');
  players[0].match.disconnect();
  await run(2000);
  players[2].match.submit('move2');
  await run(1000);
  await reconnect(0, 'a3');
  await run(500);
  release();
  await run(6000);
  expect(players[0].match.stage).toBe('playing');
  expect(players[0].world.log).toEqual(players[1].world.log);
  expect(players[0].world.log.map(e => e.split(':')[1])).toEqual(['takeover0', 'move2', 'handback0']);
}, 20_000);
