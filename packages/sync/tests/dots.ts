/**
 * A small deterministic simulation for the tests: dots that drift, take damage and die (swap-removed, so the active
 * range shrinks), posts that change level now and then, events and spark records. Nothing in it is specific to any game.
 */
import { defineSync, RecordQueue, type SimRules } from '../src/index.js';

export const CAP = 64;
export const SPARKS = 8;

export interface Post {
  id: number;
  owner: number;
  level: number;
  /** Changes every tick; simulation only, not synced */
  timer: number;
  history: number[];
}

export interface DotsEvent {
  k: 'spawn' | 'death' | 'wave';
  tick: number;
  id: number;
}

export interface Dots {
  seed: number;
  tick: number;
  paused: boolean;
  n: number;
  nextId: number;
  id: Int32Array;
  x: Float32Array;
  y: Float32Array;
  hp: Int16Array;
  /** Per-team counters, a small plain array */
  score: number[];
  weather: { wind: number; rain: boolean };
  posts: Post[];
  /** Changes every tick but synced only every 5th snapshot */
  beacons: { phase: number }[];
  events: DotsEvent[];
  sparks: RecordQueue;
  /** Static after setup, never synced */
  terrain: Uint8Array;
}

export interface Opts {
  seed: number;
  dots: number;
}

export type Cmd =
  | { k: 'spawn'; x: number; y: number }
  | { k: 'hit'; id: number; dmg: number }
  | { k: 'post'; owner: number }
  | { k: 'level'; post: number }
  | { k: 'pause'; on: boolean }
  | { k: 'crash' };

const rand = (d: Dots, i: number): number => ((d.seed * 1103515245 + i * 12345 + d.tick * 2654435761) >>> 0) % 1000;

export function createDots(opts: Opts): Dots {
  if (opts.dots > CAP) throw new Error(`at most ${CAP} dots`);
  const d: Dots = {
    seed: opts.seed,
    tick: 0,
    paused: false,
    n: 0,
    nextId: 1,
    id: new Int32Array(CAP),
    x: new Float32Array(CAP),
    y: new Float32Array(CAP),
    hp: new Int16Array(CAP),
    score: [0, 0],
    weather: { wind: 0, rain: false },
    posts: [],
    beacons: [{ phase: 0 }, { phase: 0 }],
    events: [],
    sparks: new RecordQueue(new Float32Array(SPARKS * 4), 4),
    terrain: new Uint8Array(32).map((_, i) => (i * opts.seed) % 5),
  };
  for (let i = 0; i < opts.dots; i++) spawn(d, rand(d, i) / 10, rand(d, i + 100) / 10);
  d.events.length = 0;
  return d;
}

function spawn(d: Dots, x: number, y: number): void {
  if (d.n >= CAP) return;
  const i = d.n++;
  d.id[i] = d.nextId++;
  d.x[i] = x;
  d.y[i] = y;
  d.hp[i] = 10;
  d.events.push({ k: 'spawn', tick: d.tick, id: d.id[i] });
}

function kill(d: Dots, i: number): void {
  d.events.push({ k: 'death', tick: d.tick, id: d.id[i] });
  d.score[d.id[i] % 2]++;
  const last = --d.n;
  d.id[i] = d.id[last];
  d.x[i] = d.x[last];
  d.y[i] = d.y[last];
  d.hp[i] = d.hp[last];
}

export function run(d: Dots, cmds: readonly Cmd[]): void {
  for (const c of cmds) {
    switch (c.k) {
      case 'spawn': spawn(d, c.x, c.y); break;
      case 'hit': {
        const i = d.id.subarray(0, d.n).indexOf(c.id);
        if (i < 0) break;
        d.hp[i] -= c.dmg;
        d.sparks.push([1, d.x[i], d.y[i], c.dmg]);
        if (d.hp[i] <= 0) kill(d, i);
        break;
      }
      case 'post':
        d.posts.push({ id: d.posts.length + 1, owner: c.owner, level: 1, timer: 0, history: [1] });
        break;
      case 'level': {
        const p = d.posts[c.post];
        if (p) {
          p.level++;
          p.history.push(p.level);
        }
        break;
      }
      case 'pause': d.paused = c.on; break;
      case 'crash': throw new Error('simulation crashed');
    }
  }
}

/** Run the commands, then advance one tick unless paused. */
export function step(d: Dots, cmds: readonly Cmd[]): boolean {
  run(d, cmds);
  if (d.paused) return false;
  d.tick++;
  for (let i = 0; i < d.n; i++) {
    d.x[i] += (rand(d, i) % 7) - 3;
    d.y[i] += (rand(d, i + 7) % 5) - 2;
  }
  for (const p of d.posts) p.timer++;
  for (const b of d.beacons) b.phase = (b.phase + 1) % 360;
  if (d.tick % 10 === 0) {
    d.events.push({ k: 'wave', tick: d.tick, id: 0 });
    d.weather.wind = (d.weather.wind + 1) % 4;
  }
  return true;
}

export function checksum(d: Dots): number {
  let h = 2166136261 ^ d.tick ^ (d.n << 16);
  const mix = (v: number): void => {
    h = Math.imul(h ^ v, 16777619);
  };
  const xb = new Int32Array(d.x.buffer);
  const yb = new Int32Array(d.y.buffer);
  for (let i = 0; i < d.n; i++) {
    mix(d.id[i]);
    mix(xb[i]);
    mix(yb[i]);
    mix(d.hp[i]);
  }
  for (const s of d.score) mix(s);
  for (const p of d.posts) mix(p.level * 31 + p.owner);
  return h >>> 0;
}

export const schema = defineSync<Dots>({
  arrays: {
    id: { length: d => d.n },
    x: { length: d => d.n },
    y: { length: d => d.n },
    hp: { length: d => d.n },
  },
  values: { tick: {}, paused: {}, n: {}, score: {}, weather: {} },
  lists: {
    posts: { skip: ['timer'] },
    beacons: { every: 5 },
  },
  events: { events: {} },
  queues: { sparks: {} },
});

export const rules: SimRules<Opts, Cmd, Dots, Dots> = {
  create: createDots,
  state: d => d,
  step,
  checksum,
  calls: {
    count: d => d.n,
    rain: (d, arg) => {
      d.weather.rain = arg as boolean;
      return d.weather.rain;
    },
    explode: () => {
      throw new Error('no such bomb');
    },
    /** Returns something that cannot be posted */
    handle: () => () => 0,
    /** Queues an event that cannot be posted */
    poison: d => {
      d.events.push({ k: 'wave', tick: d.tick, id: 0, fn: () => 0 } as DotsEvent);
    },
  },
};
