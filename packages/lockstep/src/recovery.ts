import type { LockstepConfig, LockstepHooks, Turn } from './lockstep.js';
import { bytesToText, textToBytes } from './text.js';

export type ResumeFailure = 'unavailable' | 'history' | 'snapshot' | 'desync' | 'timeout' | 'host-changed';

export interface MatchSnapshot {
  /** Next slot to execute, including paused slots. */
  slot: number;
  data: Uint8Array;
}

export interface SnapshotProvider {
  /** Capture bytes and their exact slot together, including any steps queued in a worker. */
  save(): MatchSnapshot | Promise<MatchSnapshot>;
  /** Replace the simulation completely before resolving. */
  restore(data: Uint8Array, slot: number): void | Promise<void>;
}

export const MAX_SNAPSHOT_BYTES = 32 * 1024 * 1024;
const CHUNK_BYTES = 24 * 1024;
const WINDOW = 8;
const TIMEOUT_MS = 60_000;

export type RecoveryMsg =
  | { k: 'resume'; slot?: number; snapshot: boolean }
  | { k: 'snapshot'; slot: number; bytes: number }
  | { k: 'chunk'; offset: number; data: string }
  | { k: 'pull'; offset: number }
  | { k: 'replay'; slot: number }
  | { k: 'history'; t: Turn }
  | { k: 'more'; next: number }
  | { k: 'live'; next: number; members: number[]; seen: [number, number][]; seq: number }
  | { k: 'failed'; reason: ResumeFailure };

interface Source {
  tip(): number;
  turn(n: number): Turn | undefined;
  live(id: number): Extract<RecoveryMsg, { k: 'live' }>;
}

interface Transfer {
  until: number;
  snapshot?: MatchSnapshot;
  offset: number;
  next?: number;
  live?: number;
  done: number;
  sums: Map<number, number>;
  verified?: number;
}

const count = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

/** A returning connection is outside the active roster until a live checkpoint agrees. */
export class RecoveryHost {
  private readonly transfers = new Map<number, Transfer>();

  constructor(private cfg: LockstepConfig, private hooks: LockstepHooks, private source: Source, private ticks: number) {}

  clear(): void {
    this.transfers.clear();
  }

  remove(id: number): void {
    this.transfers.delete(id);
  }

  update(now: number): void {
    for (const [id, t] of this.transfers) if (now >= t.until) this.fail(id, 'timeout');
  }

  fail(id: number, reason: ResumeFailure): void {
    this.remove(id);
    this.hooks.send(id, { k: 'failed', reason });
  }

  start(id: number, slot: number | undefined, snapshot: boolean): void {
    if (this.transfers.has(id)) return;
    const t: Transfer = { until: this.cfg.now() + TIMEOUT_MS, offset: 0, done: -1, sums: new Map() };
    this.transfers.set(id, t);
    if (slot !== undefined && this.covered(slot)) return this.replay(id, t, slot);
    const provider = this.cfg.snapshot;
    if (!snapshot || !provider) return this.fail(id, slot === undefined ? 'snapshot' : 'history');
    void this.capture(id, t, provider);
  }

  private covered(slot: number): boolean {
    const first = Math.floor(slot / this.ticks);
    const next = this.source.tip() + 1;
    return count(slot) && slot <= next * this.ticks && (first === next || !!this.source.turn(first));
  }

  private async capture(id: number, t: Transfer, provider: SnapshotProvider): Promise<void> {
    try {
      const snap = await provider.save();
      if (this.transfers.get(id) !== t) return;
      if (!(snap.data instanceof Uint8Array) || !snap.data.length || snap.data.length > MAX_SNAPSHOT_BYTES
        || !this.covered(snap.slot)) return this.fail(id, 'snapshot');
      t.snapshot = snap;
      this.hooks.send(id, { k: 'snapshot', slot: snap.slot, bytes: snap.data.length });
    } catch {
      if (this.transfers.get(id) === t) this.fail(id, 'snapshot');
    }
  }

  /** Pull a bounded window at a time. Reliable delivery alone does not bound a data channel's send buffer. */
  pull(id: number, offset: number): void {
    const t = this.transfers.get(id);
    if (!t?.snapshot || t.offset !== offset) return;
    const { slot, data } = t.snapshot;
    if (offset === data.length) {
      t.snapshot = undefined;
      return this.replay(id, t, slot);
    }
    for (let i = 0; i < WINDOW && t.offset < data.length; i++) {
      const start = t.offset;
      t.offset = Math.min(start + CHUNK_BYTES, data.length);
      this.hooks.send(id, { k: 'chunk', offset: start, data: bytesToText(data.subarray(start, t.offset)) });
    }
  }

  private replay(id: number, t: Transfer, slot: number): void {
    if (!this.covered(slot)) return this.fail(id, 'history');
    t.next = Math.floor(slot / this.ticks);
    this.hooks.send(id, { k: 'replay', slot });
    this.more(id, t.next);
  }

  more(id: number, next: number): void {
    const t = this.transfers.get(id);
    if (!t || !count(next) || next !== t.next || t.live !== undefined) return;
    for (let i = 0; i < WINDOW; i++) {
      if (t.next > this.source.tip()) {
        t.live = t.next;
        this.hooks.send(id, this.source.live(id));
        return;
      }
      const turn = this.source.turn(t.next++);
      if (!turn) return this.fail(id, 'history');
      this.hooks.send(id, { k: 'history', t: turn });
    }
  }

  progress(id: number, n: number): void {
    const t = this.transfers.get(id);
    if (t?.live !== undefined && count(n) && n <= this.source.tip()) t.done = Math.max(n, t.done);
  }

  sum(id: number, n: number, value: number, mine?: number): void {
    const t = this.transfers.get(id);
    if (t?.live === undefined || n < t.live || n > this.source.tip() || !count(n) || !Number.isInteger(value)) return;
    if (mine === undefined) {
      t.sums.set(n, value);
      return;
    }
    if (mine !== value) this.fail(id, 'desync');
    else t.verified = n;
    this.hooks.checked?.(id, n, mine === value);
  }

  checkpoint(n: number, mine: number): void {
    for (const [id, t] of this.transfers) {
      const value = t.sums.get(n);
      if (value === undefined) continue;
      t.sums.delete(n);
      this.sum(id, n, value, mine);
    }
  }

  ready(lag: number, interval: number): [number, Transfer][] {
    const ready: [number, Transfer][] = [];
    for (const [id, t] of this.transfers) {
      const behind = this.source.tip() - t.done;
      if (t.verified !== undefined && t.done >= t.verified && t.done - t.verified < interval + lag && behind < lag) {
        ready.push([id, t]);
      }
    }
    return ready;
  }
}

interface ReplayHooks {
  send(m: RecoveryMsg): void;
  fail(reason: ResumeFailure): void;
  begin(slot: number): void;
  history(turn: Turn): void;
  live(m: Extract<RecoveryMsg, { k: 'live' }>): void;
}

/** Ignore normal broadcasts until the ordered stream crosses the live marker. */
export class Replay {
  private snapshot?: MatchSnapshot;
  private offset = 0;
  private next?: number;
  private received = 0;
  private restoring = false;
  live = false;
  readonly until: number;

  constructor(private cfg: LockstepConfig, private ticks: number, private slot: number | undefined, private hooks: ReplayHooks) {
    this.until = cfg.now() + TIMEOUT_MS;
  }

  receive(m: RecoveryMsg): void {
    if (m.k === 'failed') {
      const reasons: ResumeFailure[] = ['unavailable', 'history', 'snapshot', 'desync', 'timeout', 'host-changed'];
      return this.hooks.fail(reasons.includes(m.reason) ? m.reason : 'unavailable');
    }
    if (this.live) return;
    switch (m.k) {
      case 'snapshot':
        if (this.next !== undefined || this.snapshot || !this.cfg.snapshot || !count(m.slot) || !count(m.bytes)
          || !m.bytes || m.bytes > MAX_SNAPSHOT_BYTES) return this.hooks.fail('snapshot');
        this.snapshot = { slot: m.slot, data: new Uint8Array(m.bytes) };
        return this.hooks.send({ k: 'pull', offset: 0 });
      case 'chunk': {
        const s = this.snapshot;
        if (!s || this.restoring || m.offset !== this.offset || typeof m.data !== 'string'
          || m.data.length > CHUNK_BYTES * 4 / 3) return this.hooks.fail('snapshot');
        const bytes = textToBytes(m.data);
        if (!bytes || bytes.length !== Math.min(CHUNK_BYTES, s.data.length - this.offset)) return this.hooks.fail('snapshot');
        s.data.set(bytes, this.offset);
        this.offset += bytes.length;
        if (this.offset === s.data.length) void this.restore(s);
        else if (this.offset % (CHUNK_BYTES * WINDOW) === 0) this.hooks.send({ k: 'pull', offset: this.offset });
        return;
      }
      case 'replay':
        if (this.next !== undefined || this.snapshot || !count(m.slot) || m.slot !== this.slot) return this.hooks.fail('history');
        this.next = Math.floor(m.slot / this.ticks);
        return this.hooks.begin(m.slot);
      case 'history':
        if (this.next === undefined || m.t?.n !== this.next || !Array.isArray(m.t.c)
          || !m.t.c.every(e => Array.isArray(e) && count(e[0]) && count(e[1]) && typeof e[2] === 'string')) return this.hooks.fail('history');
        this.next++;
        this.hooks.history(m.t);
        if (++this.received % WINDOW === 0) this.hooks.send({ k: 'more', next: this.next });
        return;
      case 'live':
        if (this.next === undefined || m.next !== this.next || !count(m.seq)
          || !Array.isArray(m.members) || !m.members.includes(this.cfg.host) || m.members.includes(this.cfg.self)
          || !m.members.every(id => this.cfg.members.includes(id))
          || !Array.isArray(m.seen) || !m.seen.every(e => Array.isArray(e) && count(e[0]) && count(e[1]))) return this.hooks.fail('history');
        this.live = true;
        this.hooks.live(m);
    }
  }

  private async restore(s: MatchSnapshot): Promise<void> {
    this.restoring = true;
    try {
      await this.cfg.snapshot!.restore(s.data, s.slot);
      this.slot = s.slot;
      this.snapshot = undefined;
      this.hooks.send({ k: 'pull', offset: this.offset });
    } catch {
      this.hooks.fail('snapshot');
    }
  }
}
