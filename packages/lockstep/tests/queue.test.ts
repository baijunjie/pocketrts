import { describe, expect, it } from 'vitest';
import { DEFAULT_LOCKSTEP_OPTIONS, Lockstep } from '../src/lockstep.js';
import { LockstepQueue, type CommandCodec } from '../src/queue.js';
import { bytesToText, textToBytes } from '../src/text.js';

const TURN_TICKS = DEFAULT_LOCKSTEP_OPTIONS.turnTicks;

describe('Command data as text', () => {
  it('bytes and text round-trip losslessly (including large buffers)', () => {
    const buf = new Uint8Array(70_000).map((_, i) => (i * 7) & 255);
    expect(textToBytes(bytesToText(buf))).toEqual(buf);
    expect(textToBytes('!!not base64')).toBeNull();
    expect(textToBytes(42 as never)).toBeNull();
    expect(bytesToText(new Uint8Array())).toBe('');
    expect(textToBytes('')).toEqual(new Uint8Array());
  });
});

/** A sample binary command format: a move order with float32 coordinates, as a game might encode it. */
interface Move {
  unit: number;
  x: number;
  y: number;
}
const moveCodec: CommandCodec<Move> = {
  encode: c => {
    const v = new DataView(new ArrayBuffer(10));
    v.setUint16(0, c.unit);
    v.setFloat32(2, c.x);
    v.setFloat32(6, c.y);
    return bytesToText(new Uint8Array(v.buffer));
  },
  decode: text => {
    const b = textToBytes(text);
    if (!b || b.length !== 10) return null;
    const v = new DataView(b.buffer);
    return { unit: v.getUint16(0), x: v.getFloat32(2), y: v.getFloat32(6) };
  },
};

describe('LockstepQueue: a typed command queue over the scheduler', () => {
  const noop = (): void => {};
  function solo() {
    const clock = { t: 0 };
    const ls = new Lockstep(
      { self: 0, host: 0, members: [0], authorize: () => true, now: () => clock.t },
      { send: noop, dropped: noop, selfDropped: noop, dropHost: noop, status: noop },
    );
    return { ls, q: new LockstepQueue(ls, moveCodec), clock };
  }
  /** Take until turns run out, returning the commands taken in each slot. */
  const drain = (q: LockstepQueue<Move>): Move[][] => {
    const out: Move[][] = [];
    for (let c = q.take(); c; c = q.take()) out.push(c);
    return out;
  };

  it('nothing before the start (no turn yet): returns null without consuming a slot', () => {
    const { q } = solo();
    expect(q.take()).toBeNull();
    expect(q.take()).toBeNull();
  });

  it('a local command runs once, decoded, in the first slot of a turn (coordinates rounded to float32)', () => {
    const { ls, q, clock } = solo();
    ls.ready();
    ls.update();
    expect(drain(q).flat()).toEqual([]);
    q.submit({ unit: 3, x: 0.1, y: 2.5 });
    clock.t += 100;
    ls.update();
    clock.t += 100;
    ls.update();
    const slots = drain(q);
    const got = slots.flat();
    expect(got).toEqual([{ unit: 3, x: Math.fround(0.1), y: 2.5 }]);
    // The command appears in the first slot of some turn
    expect(slots.findIndex(s => s.length > 0) % TURN_TICKS).toBe(0);
    expect(drain(q).flat()).toEqual([]);
  });

  it('malformed command data in a turn is dropped without affecting the others', () => {
    const { ls, q, clock } = solo();
    ls.ready();
    ls.update();
    drain(q);
    ls.submit('!!not base64');
    ls.submit('AAAA');
    q.submit({ unit: 1, x: 1, y: 2 });
    clock.t += 100;
    ls.update();
    clock.t += 100;
    ls.update();
    expect(drain(q).flat()).toEqual([{ unit: 1, x: 1, y: 2 }]);
  });

  it('exposes the scheduler it wraps', () => {
    const { ls, q } = solo();
    expect(q.lockstep).toBe(ls);
  });
});
