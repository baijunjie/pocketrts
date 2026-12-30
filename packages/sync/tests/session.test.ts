import { describe, expect, it, vi } from 'vitest';
import {
  LocalTransport,
  SimClient,
  SimFailure,
  SimHost,
  defineSync,
  planStepBatch,
  type CommandSource,
  type FromSim,
  serveSim,
  type SimTransport,
  type SimWorkerScope,
  type Snapshot,
  type ToSim,
} from '../src/index.js';
import { CAP, checksum, createDots, rules, schema, step, type Cmd, type Dots, type Opts } from './dots.js';

const OPTS: Opts = { seed: 3, dots: 10 };
const DT = 50;

type Script = Record<number, Cmd[]>;

/** Commands by tick; records which ticks were asked for. */
function source(script: Script = {}): CommandSource<Cmd> & { asked: number[] } {
  const asked: number[] = [];
  return { asked, take: tick => (asked.push(tick), script[tick] ?? []) };
}

const macrotask = (): Promise<void> => new Promise(r => setTimeout(r, 0));

async function idle(c: SimClient<Opts, Cmd, Dots>): Promise<void> {
  for (let k = 0; k < 200 && c.busy; k++) await macrotask();
  if (c.busy) throw new Error('still busy');
}

function local(): LocalTransport<Opts, Cmd, Dots, Dots> {
  return new LocalTransport(new SimHost(rules, schema));
}

function client(transport: SimTransport<Opts, Cmd>, script: Script = {}, extra: { fallback?: () => SimTransport<Opts, Cmd>; opts?: Opts } = {}) {
  const commands = source(script);
  const c = new SimClient<Opts, Cmd, Dots>({
    transport,
    opts: extra.opts ?? OPTS,
    schema,
    replica: () => createDots(OPTS),
    commands,
    tickTime: DT,
    fallback: extra.fallback,
  });
  return { c, commands };
}

/** Step `n` ticks, `batch` per request, waiting for each reply. */
async function drive(c: SimClient<Opts, Cmd, Dots>, n: number, batch = 1, stopOnPause = true): Promise<void> {
  for (let done = 0; done < n; ) {
    for (let k = 0; k < batch && done < n; k++, done++) c.step();
    c.flush(stopOnPause);
    await idle(c);
  }
}

/** The dots stepped directly with the same script: checksum after each tick. */
function direct(script: Script, ticks: number): { world: Dots; sums: number[] } {
  const d = createDots(OPTS);
  const sums: number[] = [];
  for (let t = 1; t <= ticks; t++) {
    step(d, script[t] ?? []);
    sums.push(checksum(d));
  }
  return { world: d, sums };
}

function expectReplica(rep: Dots, auth: Dots): void {
  expect(rep.tick).toBe(auth.tick);
  expect(rep.n).toBe(auth.n);
  for (const k of ['id', 'x', 'y', 'hp'] as const) expect(Array.from(rep[k].subarray(0, rep.n))).toEqual(Array.from(auth[k].subarray(0, auth.n)));
  expect(rep.score).toEqual(auth.score);
  expect(rep.posts.map(p => p.level)).toEqual(auth.posts.map(p => p.level));
}

/** A transport whose replies the test delivers by hand, from a real host. */
class ManualTransport implements SimTransport<Opts, Cmd> {
  onmessage: ((e: { data: FromSim }) => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  readonly posted: ToSim<Opts, Cmd>[] = [];
  private readonly queue: ToSim<Opts, Cmd>[] = [];
  terminated = false;
  constructor(readonly host = new SimHost(rules, schema)) {}
  postMessage(msg: ToSim<Opts, Cmd>): void {
    this.posted.push(structuredClone(msg));
    this.queue.push(structuredClone(msg));
  }
  /** Handle and deliver the next `n` requests. */
  deliver(n = 1, simMs?: number): void {
    for (let k = 0; k < n; k++) {
      const r = this.host.handle(this.queue.shift()!);
      if (r.msg.k === 'ran' && simMs !== undefined) r.msg.ms = simMs * r.msg.ticks;
      this.onmessage?.({ data: structuredClone(r.msg, { transfer: r.transfer }) });
    }
  }
  terminate(): void {
    this.terminated = true;
  }
}

describe('SimHost', () => {
  const host = (): SimHost<Opts, Cmd, Dots, Dots> => new SimHost(rules, schema);
  const snapOf = (m: FromSim): Snapshot => (m as { snap: Snapshot }).snap;

  it('init builds the game and answers with a full snapshot', () => {
    const h = host();
    expect(h.game).toBeNull();
    const r = h.handle({ k: 'init', opts: OPTS });
    expect(r.msg.k).toBe('ready');
    expect(snapOf(r.msg).seq).toBe(0);
    expect(r.transfer).toContain(snapOf(r.msg).buf);
    expect(h.game?.n).toBe(10);
  });

  it('run steps each frame after its commands and returns checksums at checkpoints', () => {
    const h = host();
    h.handle({ k: 'init', opts: OPTS });
    const script: Script = { 2: [{ k: 'spawn', x: 1, y: 2 }], 3: [{ k: 'post', owner: 1 }] };
    const r = h.handle({ k: 'run', frames: [1, 2, 3].map(t => ({ cmds: script[t] ?? [], checkpoint: t === 1 || t === 3 ? t * 10 : undefined })), stopOnPause: true });
    const ref = direct(script, 3);
    expect(r.msg).toMatchObject({ k: 'ran', ticks: 3, sums: [[10, ref.sums[0]], [30, ref.sums[2]]] });
    expect(snapOf(r.msg).seq).toBe(1);
  });

  it('stopOnPause drops the frames after one that did not advance; without it, paused frames still run commands', () => {
    const h = host();
    h.handle({ k: 'init', opts: OPTS });
    const frames = [{ cmds: [] }, { cmds: [{ k: 'pause', on: true }] as Cmd[], checkpoint: 1 }, { cmds: [{ k: 'post', owner: 0 }] as Cmd[] }];
    expect(h.handle({ k: 'run', frames, stopOnPause: true }).msg).toMatchObject({ ticks: 1, sums: [[1, expect.any(Number)]] });
    expect(h.game!.posts.length).toBe(0);
    const g = h.handle({ k: 'run', frames: [{ cmds: [{ k: 'post', owner: 0 }] }, { cmds: [] }, { cmds: [{ k: 'pause', on: false }] }], stopOnPause: false });
    expect(g.msg).toMatchObject({ ticks: 1 });
    expect(h.game!.posts.length).toBe(1);
    expect(h.game!.tick).toBe(2);
  });

  it('a game that cannot be built fails, and every later request gets the same failure', () => {
    const h = host();
    const r = h.handle({ k: 'init', opts: { seed: 1, dots: CAP + 1 } });
    expect(r.msg).toMatchObject({ k: 'failed', message: expect.stringContaining(`at most ${CAP} dots`) });
    expect(h.handle({ k: 'run', frames: [], stopOnPause: true }).msg).toMatchObject({ k: 'failed', message: expect.stringContaining('at most') });
  });

  it('a throw while running fails the session for good', () => {
    const h = host();
    h.handle({ k: 'init', opts: OPTS });
    expect(h.handle({ k: 'run', frames: [{ cmds: [{ k: 'crash' }] }], stopOnPause: true }).msg).toMatchObject({ k: 'failed', message: expect.stringContaining('simulation crashed') });
    expect(h.handle({ k: 'run', frames: [{ cmds: [] }], stopOnPause: true }).msg).toMatchObject({ k: 'failed' });
  });

  it('run or call before init, and a checkpoint without a checksum, end the session', () => {
    expect(host().handle({ k: 'run', frames: [], stopOnPause: true }).msg).toMatchObject({ k: 'failed' });
    expect(host().handle({ k: 'call', id: 1, name: 'count', arg: null }).msg).toMatchObject({ k: 'failed' });
    const h = new SimHost({ ...rules, checksum: undefined }, schema);
    h.handle({ k: 'init', opts: OPTS });
    expect(h.handle({ k: 'run', frames: [{ cmds: [], checkpoint: 1 }], stopOnPause: true }).msg).toMatchObject({ k: 'failed', message: expect.stringContaining('no checksum') });
  });

  it('calls answer with their value or error, always with a snapshot, and do not end the session', () => {
    const h = host();
    h.handle({ k: 'init', opts: OPTS });
    expect(h.handle({ k: 'call', id: 4, name: 'rain', arg: true }).msg).toMatchObject({ k: 'reply', id: 4, value: true });
    expect(h.handle({ k: 'call', id: 5, name: 'explode', arg: null }).msg).toMatchObject({ k: 'reply', id: 5, error: expect.stringContaining('no such bomb') });
    expect(h.handle({ k: 'call', id: 6, name: 'nope', arg: null }).msg).toMatchObject({ k: 'reply', id: 6, error: 'no call named "nope"' });
    expect(h.handle({ k: 'run', frames: [{ cmds: [] }], stopOnPause: true }).msg).toMatchObject({ k: 'ran', ticks: 1 });
  });
});

describe('SimClient over LocalTransport', () => {
  it('is busy until the game is built; ready resolves with the replica matching the authority', async () => {
    const t = local();
    const { c } = client(t);
    expect(c.busy).toBe(true);
    expect(c.alpha(0)).toBe(0);
    await c.ready;
    expect(c.busy).toBe(false);
    expect(c.tick).toBe(0);
    expectReplica(c.replica, t.host.game!);
  });

  it('continuous stepping: frames batched per request, ticks numbered on from what is in flight, the replica follows', async () => {
    const t = local();
    const script: Script = { 3: [{ k: 'spawn', x: 9, y: 9 }], 7: [{ k: 'hit', id: 1, dmg: 20 }], 8: [{ k: 'post', owner: 1 }] };
    const { c, commands } = client(t, script);
    await c.ready;
    c.step();
    c.step();
    c.flush(true);
    c.step();
    expect(commands.asked).toEqual([1, 2, 3]);
    c.flush(true);
    await idle(c);
    await drive(c, 9, 3);
    expect(commands.asked).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));
    expect(c.tick).toBe(12);
    expectReplica(c.replica, t.host.game!);
    expectReplica(c.replica, direct(script, 12).world);
    expect(c.simMs).toBeGreaterThanOrEqual(0);
  });

  it('pause and resume in a single-player game: frames after the pause are dropped, paused steps post only commands', async () => {
    const t = local();
    const script: Script = { 3: [{ k: 'pause', on: true }], 4: [{ k: 'post', owner: 0 }] };
    const { c, commands } = client(t, script);
    await c.ready;
    for (let k = 0; k < 5; k++) c.step();
    c.flush(true);
    await idle(c);
    expect(c.tick).toBe(2);
    expect(c.frame).toBe(3);
    expect(c.replica.paused).toBe(true);
    expect(c.replica.posts).toEqual([]);
    // Paused: steps without commands are skipped; frame 4 never ran, so it is asked for again
    commands.asked.length = 0;
    delete script[4];
    expect(c.step(true)).toBe(false);
    expect(commands.asked).toEqual([4]);
    script[4] = [{ k: 'pause', on: false }];
    expect(c.step(true)).toBe(true);
    c.flush(true);
    await idle(c);
    expect(c.replica.paused).toBe(false);
    expect(c.tick).toBe(3);
    expect(c.frame).toBe(4);
  });

  it('a lockstep match pauses without dropping frames: commands and checkpoints still run every frame', async () => {
    const t = local();
    const script: Script = { 2: [{ k: 'pause', on: true }], 3: [{ k: 'post', owner: 1 }], 4: [{ k: 'pause', on: false }] };
    const { c, commands } = client(t, script);
    const sums: [number, number][] = [];
    c.onChecksum = (label, value) => sums.push([label, value]);
    await c.ready;
    for (let turn = 1; turn <= 5; turn++) {
      c.step();
      c.checkpoint(turn);
    }
    c.flush(false);
    await idle(c);
    expect(sums.map(([l]) => l)).toEqual([1, 2, 3, 4, 5]);
    expect(c.tick).toBe(3);
    expect(c.frame).toBe(5);
    expect(c.replica.posts.length).toBe(1);
    // Turns go on from the last one run, paused turns included
    c.step();
    c.checkpoint(6);
    c.step();
    c.checkpoint(7);
    c.flush(false);
    await idle(c);
    expect(commands.asked).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(sums.map(([, v]) => v)).toEqual(direct(script, 7).sums);
  });

  it('checkpoint labels only the frame the last step added', async () => {
    let ready = false;
    const c = new SimClient<Opts, Cmd, Dots>({ transport: local(), opts: OPTS, schema, replica: () => createDots(OPTS), commands: { take: () => (ready ? [] : null) }, tickTime: DT });
    const labels: number[] = [];
    c.onChecksum = l => labels.push(l);
    await c.ready;
    ready = true;
    c.step();
    c.checkpoint(1);
    ready = false;
    expect(c.step()).toBe(false);
    c.checkpoint(2);
    c.flush(true);
    c.checkpoint(3);
    await idle(c);
    expect(labels).toEqual([1]);
  });

  it('a command source that has no commands yet stops stepping', async () => {
    const c = new SimClient<Opts, Cmd, Dots>({ transport: local(), opts: OPTS, schema, replica: () => createDots(OPTS), commands: { take: () => null }, tickTime: DT });
    await c.ready;
    expect(c.step()).toBe(false);
    c.flush(true);
    expect(c.busy).toBe(false);
  });

  it('alpha: leftover time over a tick, with frames in flight counted ahead', async () => {
    const { c } = client(local());
    await c.ready;
    expect(c.alpha(DT / 2)).toBe(0.5);
    expect(c.alpha(DT * 3)).toBe(1);
    c.step();
    expect(c.alpha(0)).toBe(1);
    c.flush(true);
    expect(c.alpha(0)).toBe(1);
    await idle(c);
    expect(c.alpha(DT / 4)).toBe(0.25);
  });

  it('call: busy until answered, resolves with the value after its snapshot is applied, rejects with the call error', async () => {
    const { c } = client(local());
    await c.ready;
    const p = c.call('rain', true);
    expect(c.busy).toBe(true);
    await expect(p).resolves.toBe(true);
    expect(c.replica.weather.rain).toBe(true);
    await expect(c.call('explode')).rejects.toThrow(/no such bomb/);
    await expect(c.call('handle')).rejects.toThrow(/could not be cloned/);
    expect(c.alive).toBe(true);
  });

  it('destroy: terminates the transport, rejects ready and pending calls, ignores later replies and steps', async () => {
    const t = new ManualTransport();
    const { c } = client(t);
    const p = c.call('count');
    c.destroy();
    expect(t.terminated).toBe(true);
    await expect(c.ready).rejects.toThrow(/destroyed/);
    await expect(p).rejects.toThrow(/destroyed/);
    expect(c.busy).toBe(false);
    expect(c.step()).toBe(false);
    await expect(c.call('count')).rejects.toThrow(/destroyed/);
    expect(t.onmessage).toBeNull();
  });

  it('a replica that cannot be built: the constructor throws and the transport is terminated', () => {
    const t = new ManualTransport();
    expect(() => new SimClient<Opts, Cmd, Dots>({ transport: t, opts: OPTS, schema, replica: () => { throw new Error('no map'); }, commands: source(), tickTime: DT })).toThrow('no map');
    expect(t.terminated).toBe(true);
    expect(t.posted.map(m => m.k)).toEqual(['init']);
  });
});

describe('SimClient failures', () => {
  it('an uncloneable call does not leave an outstanding request or block stepping', async () => {
    const { c } = client(local());
    await c.ready;
    await expect(c.call('count', { method() {} })).rejects.toMatchObject({ name: 'DataCloneError' });
    expect(c.busy).toBe(false);
    await drive(c, 1);
    expect(c.frame).toBe(1);
    expect(c.failure).toBeNull();
    c.destroy();
  });

  it('can be destroyed synchronously while the transport clones a call', async () => {
    const { c } = client(local());
    await c.ready;
    const call = c.call('count', { get value() { c.destroy(); return 1; } });
    expect(c.busy).toBe(false);
    await expect(call).rejects.toThrow(/destroyed/);
  });

  it('replays the current call if the transport reports an error inside postMessage', async () => {
    const t = new ManualTransport();
    const { c } = client(t, {}, { fallback: local });
    t.postMessage = () => t.onerror!(new Error('channel failed'));
    const call = c.call('count');
    await c.ready;
    await expect(call).resolves.toBe(10);
    expect(c.busy).toBe(false);
    c.destroy();
  });

  it('a frame that cannot be posted ends the session instead of skipping a command slot', async () => {
    const { c } = client(local(), { 1: [Object.assign({ k: 'crash' as const }, { method() {} })] });
    await c.ready;
    expect(c.step()).toBe(true);
    c.flush(false);
    expect(c.failure).toMatchObject({ phase: 'run', reason: 'transport' });
    expect(c.busy).toBe(false);
    expect(c.step()).toBe(false);
    expect(c.frame).toBe(0);
  });

  it('stops replay on a synchronous fallback failure and reports the first error once', async () => {
    const t = new ManualTransport(), replacement = new ManualTransport();
    const { c } = client(t, {}, { fallback: () => replacement });
    const failure = c.onFailure = vi.fn();
    const call = c.call('count');
    replacement.postMessage = msg => {
      replacement.posted.push(msg);
      if (replacement.terminated) throw new Error('already closed');
      replacement.onerror!(new Error('failed on init'));
    };
    t.onerror!(new Error('initial failure'));
    await expect(c.ready).rejects.toBe(c.failure);
    await expect(call).rejects.toBe(c.failure);
    expect(replacement.posted.map(msg => msg.k)).toEqual(['init']);
    expect(failure).toHaveBeenCalledExactlyOnceWith(c.failure);
  });

  it.each(['construct', 'replay'])('settles startup and pending calls on fallback failure at %s', async stage => {
    const t = new ManualTransport();
    const broken = () => { throw new Error('fallback failed'); };
    const { c } = client(t, {}, { fallback: stage === 'construct' ? broken :
      () => Object.assign(new ManualTransport(), { postMessage: broken }) });
    const call = c.call('count');
    t.onerror!(new Error('initial failure'));
    await expect(c.ready).rejects.toMatchObject({ phase: 'init', reason: 'transport' });
    await expect(call).rejects.toBe(c.failure);
    expect(c.busy).toBe(false);
    expect(t.terminated).toBe(true);
  });

  it('startup failure: the transport fails before ready, the session switches to the fallback and resends every request', async () => {
    const broken = new ManualTransport();
    const fallback = local();
    const { c } = client(broken, {}, { fallback: () => fallback });
    const p = c.call('count');
    broken.onerror!(new Error('worker script failed to load'));
    expect(broken.terminated).toBe(true);
    expect(c.fellBack).toBe(true);
    expect(c.busy).toBe(true);
    await c.ready;
    await expect(p).resolves.toBe(10);
    expect(c.failure).toBeNull();
    await drive(c, 3);
    expectReplica(c.replica, fallback.host.game!);
  });

  it('startup failure without a fallback: an init failure with the transport as reason', async () => {
    const t = new ManualTransport();
    const { c } = client(t);
    const onFailure = vi.fn();
    c.onFailure = onFailure;
    t.onerror!({ message: 'boom' });
    await expect(c.ready).rejects.toMatchObject({ phase: 'init', reason: 'transport', message: expect.stringContaining('boom') });
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(onFailure.mock.calls[0][0]).toBeInstanceOf(SimFailure);
    expect(c.busy).toBe(false);
    expect(c.alive).toBe(false);
  });

  it('a game that cannot be built: an init failure from the simulation, with no switch to the fallback', async () => {
    const fallback = vi.fn(local);
    const { c } = client(local(), {}, { opts: { seed: 1, dots: CAP + 1 }, fallback });
    const onFailure = vi.fn();
    c.onFailure = onFailure;
    await expect(c.ready).rejects.toMatchObject({ phase: 'init', reason: 'simulation' });
    expect(fallback).not.toHaveBeenCalled();
    expect(onFailure).toHaveBeenCalledWith(c.failure);
    expect(c.busy).toBe(false);
  });

  it('a failure while running: the in-flight wait ends, pending calls reject, the caller is told once, stepping stops', async () => {
    const t = new ManualTransport();
    const { c } = client(t, { 2: [{ k: 'crash' }] });
    const onFailure = vi.fn();
    c.onFailure = onFailure;
    t.deliver();
    await c.ready;
    c.step();
    c.step();
    c.flush(true);
    const p = c.call('count');
    expect(c.busy).toBe(true);
    t.deliver(2);
    expect(c.busy).toBe(false);
    expect(onFailure).toHaveBeenCalledTimes(1);
    expect(c.failure).toMatchObject({ phase: 'run', reason: 'simulation', message: expect.stringContaining('simulation crashed') });
    await expect(p).rejects.toBe(c.failure);
    expect(c.step()).toBe(false);
    expect(t.terminated).toBe(true);
  });

  it('an event that cannot be posted is a run failure from the simulation, not a hang', async () => {
    const { c } = client(local());
    await c.ready;
    const p = c.call('poison');
    await expect(p).rejects.toMatchObject({ phase: 'run', reason: 'simulation', message: expect.stringContaining('could not be cloned') });
    expect(c.busy).toBe(false);
  });

  it('a reply that cannot be posted ends the session through crash(), over LocalTransport and serveSim', async () => {
    const host = new SimHost(rules, schema);
    const handle = host.handle.bind(host);
    host.handle = msg => {
      const r = handle(msg);
      if (r.msg.k === 'ran') (r.msg as { extra?: unknown }).extra = () => 0;
      return r;
    };
    const { c } = client(new LocalTransport(host));
    await c.ready;
    await drive(c, 1);
    expect(c.failure).toMatchObject({ phase: 'run', reason: 'simulation' });

    const posted: FromSim[] = [];
    const scope: SimWorkerScope = {
      onmessage: null,
      postMessage: msg => {
        if ((msg as { k: string }).k === 'ready') throw new Error('DataCloneError');
        posted.push(msg as FromSim);
      },
    };
    serveSim(new SimHost(rules, schema), scope);
    scope.onmessage!({ data: { k: 'init', opts: OPTS } });
    expect(posted).toEqual([{ k: 'failed', message: expect.stringContaining('DataCloneError') }]);
  });

  it('a transport failure after ready is a run failure and does not switch to the fallback', async () => {
    const t = new ManualTransport();
    const fallback = vi.fn(local);
    const { c } = client(t, {}, { fallback });
    t.deliver();
    await c.ready;
    c.step();
    c.flush(true);
    t.onerror!(new Error('worker died'));
    expect(fallback).not.toHaveBeenCalled();
    expect(c.failure).toMatchObject({ phase: 'run', reason: 'transport' });
    expect(c.busy).toBe(false);
  });

  it('a snapshot the replica cannot apply ends the session with the replica as reason', async () => {
    const other = defineSync<Dots>({ arrays: { x: {} } });
    const t = new ManualTransport(new SimHost(rules, other));
    const { c } = client(t);
    t.deliver();
    await expect(c.ready).rejects.toMatchObject({ phase: 'init', reason: 'replica', message: expect.stringContaining('layout differs') });
  });
});

describe('fixed-step scheduling with SimClient', () => {
  function session(script: Script = {}) {
    const transport = new ManualTransport();
    const { c, commands } = client(transport, script);
    transport.deliver();
    let acc = 0;
    let draining = false;

    function submit(refill: boolean) {
      if (c.busy || !c.alive) return;
      const plan = planStepBatch({
        pendingSteps: Math.floor(acc / DT), tickMs: DT, simMs: c.simMs, shortSteps: 2, draining,
        needsReply: !!script[c.frame + 1]?.some(cmd => cmd.k === 'spawn'),
      });
      if (refill && !plan.canRefill) return;
      for (let i = 0; i < plan.steps; i++) {
        expect(c.step()).toBe(true);
        acc -= DT;
      }
      draining = plan.draining;
      c.flush(true);
    }

    function frame(elapsed: number) {
      if (c.replica.paused) {
        acc = 0;
        draining = false;
        if (!c.busy && c.step(true)) c.flush(true);
        return;
      }
      acc = Math.min(8 * DT, acc + elapsed);
      submit(false);
    }

    function reply(simMs: number, allowRefill = true) {
      transport.deliver(1, simMs);
      if (allowRefill && !c.replica.paused && !c.replica.events.length) submit(true);
    }

    const sizes = () => transport.posted.flatMap(m => m.k === 'run' ? [m.frames.length] : []);
    return { c, commands, frame, reply, sizes, remaining: () => acc };
  }

  it('caps time while busy and yields to the host before a refill and after a receipt', () => {
    const script: Script = { 4: [{ k: 'spawn', x: 3, y: 5 }] };
    const { c, commands, frame, reply, sizes, remaining } = session(script);
    frame(DT);
    frame(10 * DT);
    expect(sizes()).toEqual([1]);
    reply(DT, false);
    expect(remaining()).toBe(8 * DT);
    expect(sizes()).toEqual([1]);
    frame(0);
    reply(DT - 1);
    expect(sizes()).toEqual([1, 2, 1]);
    reply(DT - 1);
    expect(c.replica.events.splice(0)).toEqual([{ k: 'spawn', tick: 3, id: OPTS.dots + 1 }]);
    expect(sizes()).toEqual([1, 2, 1]);
    expect(remaining()).toBe(5 * DT);
    frame(0);
    reply(DT - 1);
    reply(DT - 1);
    expect(sizes()).toEqual([1, 2, 1, 2, 2]);
    expect(remaining()).toBe(DT);
    frame(0);
    reply(DT - 1);
    expect(sizes()).toEqual([1, 2, 1, 2, 2, 1]);
    expect(remaining()).toBe(0);
    expect(commands.asked).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expectReplica(c.replica, direct(script, 9).world);
  });

  it('defers fast catch-up to a frame, retaining fractional time and respecting another request in flight', async () => {
    const { c, frame, reply, sizes, remaining } = session();
    frame(DT);
    frame(7.5 * DT);
    reply(DT);
    const count = c.call('count');
    reply(DT - 1);
    expect(sizes()).toEqual([1, 2]);
    reply(DT - 1, false);
    expect(await count).toBe(OPTS.dots);
    frame(0);
    reply(DT / 2 - 1);
    expect(sizes()).toEqual([1, 2, 2]);
    frame(0);
    expect(sizes()).toEqual([1, 2, 2, 3]);
    expect(remaining()).toBe(DT / 2);
    reply(DT);
    expect(c.tick).toBe(8);
  });

  it('lets the host clear the backlog on pause and send the resume command in the next frame slot', () => {
    const script: Script = { 2: [{ k: 'pause', on: true }] };
    const { c, frame, reply, sizes, remaining } = session(script);
    frame(DT);
    frame(8 * DT);
    reply(DT);
    reply(DT);
    expect(c.replica.paused).toBe(true);
    expect(c.frame).toBe(2);
    script[3] = [{ k: 'pause', on: false }];
    frame(10 * DT);
    expect(remaining()).toBe(0);
    reply(DT - 1);
    expect(c.replica.paused).toBe(false);
    expect(c.tick).toBe(2);
    frame(6 * DT);
    expect(sizes()).toEqual([1, 2, 1, 6]);
    reply(DT);
    expect(c.frame).toBe(9);
    expect(c.tick).toBe(8);
  });
});
