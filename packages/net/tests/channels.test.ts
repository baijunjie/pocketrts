import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { channels } from '../src/channels.js';
import { MAX_MSG_BYTES } from '../src/room.js';
import { World, tick } from './harness.js';

let w: World;
beforeEach(() => {
  vi.useFakeTimers();
  w = new World();
});
afterEach(() => vi.useRealTimers());

async function pair() {
  const a = await w.create('A');
  const b = await w.join('B', a.code!);
  await tick();
  return { a, b };
}

describe('channels', () => {
  it('routes messages to the channel of the same name, broadcast and direct, in order', async () => {
    const { a, b } = await pair();
    const ma = channels(a), mb = channels(b);
    const chatA = ma.channel('chat'), gameA = ma.channel('game');
    const chatB = mb.channel('chat'), gameB = mb.channel('game');
    const got: string[] = [];
    chatB.onMessage = (from, msg) => got.push(`chat ${from} ${JSON.stringify(msg)}`);
    gameB.onMessage = (from, msg) => got.push(`game ${from} ${JSON.stringify(msg)}`);
    chatA.send('all', 'hi');
    gameA.send(b.self, { n: 1 });
    chatA.send(b.self, 'again');
    await tick();
    expect(got).toEqual(['chat 0 "hi"', 'game 0 {"n":1}', 'chat 0 "again"']);
    void gameB;
  });

  it('ignores messages for channels this peer has not opened, and anything that is not an envelope', async () => {
    const { a, b } = await pair();
    const ca = channels(a).channel('known');
    const cb = channels(b).channel('known');
    const got: unknown[] = [];
    cb.onMessage = (_from, msg) => got.push(msg);
    channels(a).channel('unknown-on-b').send('all', 'lost');
    a.send('all', 'raw');
    a.send('all', null);
    a.send('all', { c: 5, m: 'bad name' });
    a.send('all', { m: 'no name' });
    a.send('all', { c: 'known', m: 'ok' });
    await tick();
    expect(got).toEqual(['ok']);
    void ca;
  });

  it('hands every session event to every channel, in the order they were opened', async () => {
    const a = await w.create('A');
    const order: string[] = [];
    const mux = channels(a);
    for (const name of ['one', 'two']) {
      const ch = mux.channel(name);
      ch.onMember = (id, joined) => order.push(`${name} member ${id} ${joined}`);
      ch.onHost = id => order.push(`${name} host ${id}`);
      ch.onClosed = reason => order.push(`${name} closed ${reason}`);
    }
    const b = await w.join('B', a.code!);
    const mb = channels(b);
    const hb = mb.channel('one');
    hb.onHost = id => order.push(`B host ${id}`);
    await tick();
    b.leave();
    await tick();
    a.leave();
    expect(order).toEqual([
      'one member 1 true', 'two member 1 true',
      'one member 1 false', 'two member 1 false',
      'one closed left', 'two closed left',
    ]);
  });

  it('passes room code changes to channels', async () => {
    const a = await w.create('A');
    const b = await w.join('B', a.code!);
    await tick();
    const codes: (string | null)[] = [];
    channels(b).channel('x').onCode = code => codes.push(code);
    a.leave();
    await tick(500);
    expect(b.host).toBe(b.self);
    expect(codes).toEqual([b.code]);
  });

  it('one multiplexer per session; a name opens once; names must be non-empty', async () => {
    const a = await w.create('A');
    expect(channels(a)).toBe(channels(a));
    channels(a).channel('x');
    expect(() => channels(a).channel('x')).toThrow(/already open/);
    expect(() => channels(a).channel('')).toThrow(TypeError);
  });

  it('a closed channel gets no more messages or events and its send does nothing; the name can be opened again', async () => {
    const { a, b } = await pair();
    const ma = channels(a), mb = channels(b);
    const oldA = ma.channel('lockstep');
    const oldB = mb.channel('lockstep');
    const got: string[] = [];
    oldB.onMessage = (_f, msg) => got.push(`old ${String(msg)}`);
    oldB.onMember = id => got.push(`old member ${id}`);
    oldA.send('all', 'match 1');
    await tick();
    expect(got).toEqual(['old match 1']);
    // Match over: both close the channel; messages sent meanwhile are dropped
    oldB.close();
    oldA.send('all', 'late');
    await tick();
    oldA.close();
    expect(oldA.closed).toBe(true);
    oldA.send('all', 'after close');
    oldA.close();
    await tick();
    expect(got).toEqual(['old match 1']);
    // Next match: same name, new channel objects
    const newA = ma.channel('lockstep');
    const newB = mb.channel('lockstep');
    expect(newB).not.toBe(oldB);
    newB.onMessage = (_f, msg) => got.push(`new ${String(msg)}`);
    newB.onMember = id => got.push(`new member ${id}`);
    newA.send('all', 'match 2');
    oldA.send('all', 'stale');
    await tick();
    expect(got).toEqual(['old match 1', 'new match 2']);
    // Session events reach only the open channel
    await w.join('C', a.code!);
    await tick();
    expect(got).toEqual(['old match 1', 'new match 2', 'new member 2']);
    // An open name still cannot be opened twice
    expect(() => ma.channel('lockstep')).toThrow(/already open/);
  });

  it('closing a channel inside an event callback skips it for that event; channels opened later go last', async () => {
    const a = await w.create('A');
    const mux = channels(a);
    const order: string[] = [];
    const one = mux.channel('one');
    const two = mux.channel('two');
    one.onMember = id => {
      order.push(`one ${id}`);
      two.close();
    };
    two.onMember = id => order.push(`two ${id}`);
    await w.join('B', a.code!);
    await tick();
    const again = mux.channel('two');
    again.onMember = id => order.push(`two again ${id}`);
    await w.join('C', a.code!);
    await tick();
    expect(order).toEqual(['one 1', 'one 2', 'two again 2']);
  });

  it('the size limit counts the envelope', async () => {
    const { a } = await pair();
    const ch = channels(a).channel('c');
    expect(() => ch.send('all', 'x'.repeat(MAX_MSG_BYTES - 40))).not.toThrow();
    expect(() => ch.send('all', 'x'.repeat(MAX_MSG_BYTES - 20))).toThrow(RangeError);
  });
});
