import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { LocalTransport, SimClient, SimHost, type FromSim, type SimTransport } from '../src/index.js';
import { createDots, rules, schema, type Cmd, type Dots, type Opts } from './dots.js';

const OPTS: Opts = { seed: 11, dots: 30 };
let dir = '';
let entry = '';
let broken = '';

/** A real worker thread behind the transport interface (Node's worker_threads, not a browser Worker). */
function threadTransport(file: string): SimTransport<Opts, Cmd> {
  const w = new Worker(file);
  const t: SimTransport<Opts, Cmd> = {
    onmessage: null,
    onerror: null,
    postMessage: msg => w.postMessage(msg),
    terminate: () => void w.terminate(),
  };
  w.on('message', (data: FromSim) => t.onmessage?.({ data }));
  w.on('error', e => t.onerror?.(e));
  return t;
}

const local = (): LocalTransport<Opts, Cmd, Dots, Dots> => new LocalTransport(new SimHost(rules, schema));

function open(transport: SimTransport<Opts, Cmd>, script: Record<number, Cmd[]>, fallback?: () => SimTransport<Opts, Cmd>) {
  return new SimClient<Opts, Cmd, Dots>({
    transport,
    opts: OPTS,
    schema,
    replica: () => createDots(OPTS),
    commands: { take: tick => script[tick] ?? [] },
    tickTime: 50,
    fallback,
  });
}

/** Play the script for `ticks` ticks in uneven batches, with a checkpoint every 5 ticks. */
async function play(c: SimClient<Opts, Cmd, Dots>, ticks: number): Promise<[number, number][]> {
  const sums: [number, number][] = [];
  c.onChecksum = (label, value) => sums.push([label, value]);
  await c.ready;
  let t = 0;
  for (let batch = 1; t < ticks; batch = (batch % 4) + 1) {
    for (let k = 0; k < batch && t < ticks; k++) {
      c.step();
      t++;
      if (t % 5 === 0) c.checkpoint(t);
    }
    c.flush(false);
    for (let k = 0; c.busy; k++) {
      if (k > 2000) throw new Error('no reply');
      await new Promise(r => setTimeout(r, 1));
    }
  }
  return sums;
}

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'pocketrts-sync-'));
  entry = join(dir, 'worker.mjs');
  await build({ entryPoints: [fileURLToPath(new URL('./worker.ts', import.meta.url))], bundle: true, platform: 'node', format: 'esm', outfile: entry, logLevel: 'silent' });
  broken = join(dir, 'broken.mjs');
  writeFileSync(broken, "throw new Error('worker failed while loading');\n");
});

afterAll(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('a real worker thread', () => {
  const script: Record<number, Cmd[]> = {
    2: [{ k: 'post', owner: 0 }, { k: 'spawn', x: 3, y: 4 }],
    9: [{ k: 'hit', id: 2, dmg: 4 }, { k: 'level', post: 0 }],
    12: [{ k: 'hit', id: 2, dmg: 9 }, { k: 'hit', id: 5, dmg: 20 }],
    17: [{ k: 'pause', on: true }],
    20: [{ k: 'pause', on: false }, { k: 'post', owner: 1 }],
    33: [{ k: 'hit', id: 7, dmg: 50 }],
  };

  it('the same commands give the same checkpoints and the same replica through the worker and the local channel', async () => {
    const viaWorker = open(threadTransport(entry), script);
    const viaLocal = open(local(), script);
    try {
      const [a, b] = await Promise.all([play(viaWorker, 40), play(viaLocal, 40)]);
      expect(a.map(([l]) => l)).toEqual([5, 10, 15, 20, 25, 30, 35, 40]);
      expect(a).toEqual(b);
      expect(viaWorker.fellBack).toBe(false);
      const w = viaWorker.replica;
      const l = viaLocal.replica;
      expect(w.tick).toBe(l.tick);
      expect(w.n).toBe(l.n);
      for (const k of ['id', 'x', 'y', 'hp'] as const) expect(Array.from(w[k].subarray(0, w.n))).toEqual(Array.from(l[k].subarray(0, l.n)));
      expect(w.posts.map(p => p.level)).toEqual(l.posts.map(p => p.level));
      expect(w.events.map(e => e.k)).toEqual(l.events.map(e => e.k));
    } finally {
      viaWorker.destroy();
      viaLocal.destroy();
    }
  });

  it('a worker that fails while loading: the session falls back to the local channel and plays on', async () => {
    const c = open(threadTransport(broken), script, local);
    try {
      const sums = await play(c, 10);
      expect(c.fellBack).toBe(true);
      expect(sums.length).toBe(2);
    } finally {
      c.destroy();
    }
  });

  it('the worker type checks as a transport', () => {
    // Compile-time check only: a browser Worker fits SimTransport as it is
    const asTransport = (w: globalThis.Worker): SimTransport<Opts, Cmd> => w;
    expect(typeof asTransport).toBe('function');
  });
});
