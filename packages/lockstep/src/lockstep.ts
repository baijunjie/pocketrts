/**
 * Deterministic lockstep turn scheduling: the host orders commands and broadcasts turns on a fixed beat; every peer
 * simulates up to the end of a turn only after it has received that turn. Pure logic, no DOM and no connections:
 * inputs are "a message arrived", "what time is it" (`update`), "the host changed" and "a member was lost"; outputs go
 * through `LockstepHooks` (send messages, report events). The game wires it to its room session and main loop.
 *
 * - Turns: each turn has `turnTicks` slots (a slot is one simulation step; a paused world still consumes slots, so
 *   turn numbers are not world tick numbers). Turn n's commands run in its first slot. At the start the host sends
 *   turns 0..lead, then turn k + lead on beat k, so every peer usually holds `lead` turns of margin.
 * - Commands: members send commands to the host at any time; the host puts them in the next broadcast turn (they run
 *   about `lead` turns after being issued). Members keep the commands they have not yet seen in a turn and resend them
 *   after a host migration; the host deduplicates by the highest sequence number already seen from each member.
 * - Catch-up and waiting: every peer reports each finished turn to the host. When someone lags more than `lagTurns`,
 *   the host stops sending new turns (the match runs at the slowest peer's pace); after `waitShowMs` of halting it
 *   broadcasts whom it waits for (doubling as the host heartbeat). A blocking member with no progress for `stallMs` is
 *   dropped.
 * - Membership: the host's verdict rules. Members the host drops are listed in a turn's `drop`; every peer closes its
 *   link to them, and the game's `dropCommands` hook can insert system commands into the same turn.
 * - Host migration: after the connection layer names a new host, the new host asks everyone for the last turn they
 *   received, sends missing turns to the peers that lack them, and continues ordering from the next turn; the old
 *   host's drop (and its `dropCommands`) goes into the first new turn. If a peer claims to be the new host while the
 *   old host is still alive for others (only the claimant lost the old host), they answer `stale` and the claimant
 *   drops itself.
 * - Freezes: a peer out of touch long enough that the others may already have replaced or dropped it (a page frozen
 *   or hidden for about `silentMs`) leaves on its own instead of playing on alone next to them.
 */

import { RecoveryHost, Replay, type RecoveryMsg, type ResumeFailure, type SnapshotProvider } from './recovery.js';

/** Global in browsers, Node.js and Workers; declared here so the package builds without DOM or Node typings. */
declare const console: { error(...data: unknown[]): void };

/** Tunable parameters. Defaults are `DEFAULT_LOCKSTEP_OPTIONS`. */
export interface LockstepOptions {
  /** Slots per turn. */
  turnTicks: number;
  /** Length of one beat (ms). */
  turnMs: number;
  /** Turns the host sends ahead of the beat: commands run about `lead` turns after being issued. */
  lead: number;
  /** Recent turns every peer keeps (resent during host migration). */
  keepTurns: number;
  /** The host stops sending new turns while someone lags more than this many turns. */
  lagTurns: number;
  /** Accumulated halt time (ms) before the wait list is shown to everyone. */
  waitShowMs: number;
  /** Members that blocked within this long (ms) stay on the wait list. */
  waitKeepMs: number;
  /** Interval (ms) of the wait list broadcast while halted (doubles as the host heartbeat). */
  waitBeatMs: number;
  /** A blocking member with no progress for this long (ms) is dropped. */
  stallMs: number;
  /**
   * A member that hears nothing from the host for this long (ms) treats the host as gone; a page hidden this long
   * drops itself (a freeze or hidden time noticed by `update` drops it sooner, see `freezeMarginMs`).
   */
  silentMs: number;
  /** Someone claims to be the new host while ours is still known: wait this long (ms) to see if ours still talks. */
  staleMs: number;
  /** Time (ms) a new host waits for member reports; members that do not report are dropped. */
  migrateMs: number;
  /** Checksums are compared at the end of turn n when (n + 1) is a multiple of this. */
  checkTurns: number;
  /** Two `update` calls further apart than this (ms) mean this peer was frozen. */
  frozenMs: number;
  /**
   * Safety margin (ms) for leaving after a freeze: a peer out of touch so long that the others may already have
   * replaced or dropped it leaves on its own (`frozen`, or `hidden`) once that lasted `silentMs` minus this margin.
   * The margin covers the gap between the host's messages and network delay. The limit never goes below the host's
   * longest normal gap between broadcasts plus `frozenMs`. Need not match across peers. No split is guaranteed only
   * while the connection layer's link timeout in a match is at least `silentMs` and `silentMs - freezeMarginMs` is
   * above that floor.
   */
  freezeMarginMs: number;
  /** Time (ms) to wait for everyone to load at the start; peers not ready by then are dropped. */
  loadMs: number;
  /** Interval (ms) of the load status broadcast during loading (doubles as the host heartbeat). */
  loadBeatMs: number;
  /** Command data bytes per turn (the rest waits for later turns); leaves room under a 64 KB message limit. */
  turnBytes: number;
  /** Per-command overhead counted toward `turnBytes` (entry tuple, separators, envelope). */
  entryBytes: number;
  /** Most slots `frameSteps` advances in one frame (when catching up). */
  maxFrameSteps: number;
}

export const DEFAULT_LOCKSTEP_OPTIONS: Readonly<LockstepOptions> = Object.freeze({
  turnTicks: 3,
  turnMs: 100,
  lead: 2,
  keepTurns: 600,
  lagTurns: 8,
  waitShowMs: 600,
  waitKeepMs: 1500,
  waitBeatMs: 500,
  stallMs: 10_000,
  silentMs: 10_000,
  staleMs: 1500,
  migrateMs: 5000,
  checkTurns: 10,
  frozenMs: 2000,
  freezeMarginMs: 2000,
  loadMs: 60_000,
  loadBeatMs: 500,
  turnBytes: 40_000,
  entryBytes: 32,
  maxFrameSteps: 24,
});

/** Options that count turns, slots or bytes, or set the beat: positive integers (a `turnMs` of 0 would never end a beat). */
const POSITIVE_INTEGER_OPTIONS: ReadonlySet<keyof LockstepOptions> = new Set([
  'turnTicks', 'turnMs', 'lead', 'keepTurns', 'lagTurns', 'checkTurns', 'maxFrameSteps', 'turnBytes',
]);

/**
 * Fill in defaults; `undefined` fields keep the default. Throws `RangeError` when a turn, slot or byte count or
 * `turnMs` is not a positive finite integer, another field is not a non-negative finite number, or `keepTurns` is not
 * greater than `lead`.
 */
export function lockstepOptions(options: Partial<LockstepOptions> = {}): LockstepOptions {
  const out = { ...DEFAULT_LOCKSTEP_OPTIONS };
  for (const k of Object.keys(out) as (keyof LockstepOptions)[]) {
    const v = options[k];
    if (v === undefined) continue;
    if (POSITIVE_INTEGER_OPTIONS.has(k)) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v <= 0) {
        throw new RangeError(`lockstep option ${k} must be a positive finite integer, got ${String(v)}`);
      }
    } else if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) {
      throw new RangeError(`lockstep option ${k} must be a non-negative finite number, got ${String(v)}`);
    }
    out[k] = v;
  }
  if (out.keepTurns <= out.lead) {
    throw new RangeError(`lockstep option keepTurns (${out.keepTurns}) must be greater than lead (${out.lead})`);
  }
  return out;
}

/** Why the host dropped a member: left (connection lost or left), desync (checksum mismatch), stall, load (timeout). */
export type DropReason = 'left' | 'desync' | 'stall' | 'load';

export const DROP_REASONS: readonly DropReason[] = ['left', 'desync', 'stall', 'load'];

/**
 * Why this peer left the match: a `DropReason` announced by the host, `isolated` (became host but no member reported),
 * `hidden` (the page stayed in the background long enough that the others may have dropped it), or `frozen` (the page
 * froze in the foreground that long).
 */
export type SelfDropReason = DropReason | 'isolated' | 'hidden' | 'frozen';

/** Unknown reasons from the wire count as `left`. */
const dropReason = (r: unknown): DropReason => (DROP_REASONS.includes(r as DropReason) ? (r as DropReason) : 'left');

/** One turn: `c` holds [issuing member, its sequence number, command data] in host order; `drop` lists dropped members. */
export interface Turn {
  n: number;
  c: [number, number, string][];
  drop?: [number, DropReason][];
  returned?: number[];
}

/** Lockstep messages (exchanged between members through the room session). */
export type LockstepMsg =
  | RecoveryMsg
  /** member → host: one command */
  | { k: 'cmd'; s: number; d: string }
  /** host → all */
  | { k: 'turn'; t: Turn }
  /** host → all: waiting for these members (empty: no longer waiting) */
  | { k: 'wait'; ids: number[] }
  /** member → host: finished simulating turn n */
  | { k: 'at'; n: number }
  /** member → host: checksum at the end of turn n */
  | { k: 'sum'; n: number; v: number }
  /** new host → all: I am the host after migration; the last turn I received is `last` */
  | { k: 'mig'; last: number }
  /** member → new host: a turn the new host lacks, one by one, followed by `rep` */
  | { k: 'old'; t: Turn }
  /** member → new host: last turn received, last turn simulated; run: already running (the old host sent go) */
  | { k: 'rep'; last: number; done: number; run?: boolean }
  /** the sender spoke as host while our host is still here */
  | { k: 'stale' }
  /** host → dropped member */
  | { k: 'kicked'; reason: DropReason }
  /** member → host: this peer has loaded */
  | { k: 'loaded' }
  /** host → all: members that have loaded */
  | { k: 'load'; done: number[] }
  /** host → all: everyone loaded, start */
  | { k: 'go' };

export interface LockstepHooks {
  /** Deliver a message reliably and in order to one member or to all others (for example over a room sub-channel). */
  send(to: number | 'all', msg: LockstepMsg): void;
  /**
   * The host dropped a member (a turn's `drop`): close the link to it and remove it from the member list. `gone` means
   * that the connection layer already reported it lost or replaced it as host. With recovery it can be back by now, so
   * do not touch its link then: it is a new one.
   */
  dropped(id: number, reason: DropReason, gone: boolean): void;
  /** This peer is out: dropped by the host, isolated, or hidden or frozen too long. Called once; the scheduler is closed. */
  selfDropped(reason: SelfDropReason): void;
  /** The host was silent too long or proved gone: ask the connection layer to treat it as gone (then call `hostChanged`). */
  dropHost(): void;
  /** UI state changed: wait list, migration, loading progress, phase. */
  status(): void;
  /** A verified player rejoined in an ordered turn. Confirm the return with the transport. */
  returned?(id: number): void;
  /** This recovery attempt failed. Discard the connection and scheduler before retrying. */
  resumeFailed?(reason: ResumeFailure): void;
  /** Host only: member `id`'s checksum for turn `turn` was compared with this peer's, also while it is recovering. */
  checked?(id: number, turn: number, matches: boolean): void;
}

export interface LockstepConfig {
  self: number;
  host: number;
  /** Every member at the start of the match, including self. */
  members: number[];
  /**
   * Host-side check of a member's command (for example: may only command its own side; system commands are host-only).
   * The host's own commands and the results of `dropCommands` and `returnCommands` are not checked.
   */
  authorize(from: number, data: string): boolean;
  /**
   * System commands to insert into the same turn that announces a member's drop, including the old host's drop after
   * a migration (reason `left`). Called only on the host (or the peer becoming host). Keep this hook free of side effects.
   * Default: none.
   */
  dropCommands?(id: number, reason: DropReason): string[];
  /** Opt into recovery with an external authority check. Default: ordinary peer election without recovery. */
  canAdvance?(): boolean;
  /** Host policy at the start of recovery and before restoring control. Default allows a dropped member to return. */
  mayReturn?(id: number): boolean;
  /** Host-only system commands in the turn restoring the member. May run again if the turn is full. Default: none. */
  returnCommands?(id: number): string[];
  /** Optional full simulation state for refresh or expired history. */
  snapshot?: SnapshotProvider;
  /** Monotonic clock in ms (for example `performance.now`). */
  now(): number;
  options?: Partial<LockstepOptions>;
}

export type LockstepPhase = 'loading' | 'running' | 'over';

export class Lockstep {
  readonly options: Readonly<LockstepOptions>;
  self: number;
  host: number;
  phase: LockstepPhase = 'loading';
  /** Members still in the match (including self), changed by the host's verdicts. */
  readonly members = new Set<number>();
  /** Members the host halted for (UI: "waiting for ..."). */
  waiting: number[] = [];
  /** Host migration in progress (UI: "host left, switching"). */
  migrating = false;
  /** Loading: members that are ready. */
  loaded = new Set<number>();

  /** Slots consumed. */
  private consumed = 0;
  private readonly recovery: RecoveryHost;
  private replay?: Replay;

  get slot(): number {
    return this.consumed;
  }

  get recovering(): boolean {
    return !!this.replay;
  }

  /** Last turn received in sequence. */
  private recv = -1;
  private readonly turns = new Map<number, Turn>();
  /** Highest sequence number seen in a turn per member. */
  private readonly seen = new Map<number, number>();
  /** Own commands not yet seen in a turn. */
  private pending: { s: number; d: string }[] = [];
  private seq = 0;
  private lastHost: number;
  /** During migration: already reported to the new host (new commands may go to it directly). */
  private reported = false;
  /** This peer has loaded. */
  private selfReady = false;
  private closed = false;
  private hiddenAt = -1;
  /** The page was hidden at some point since the last `update` (a freeze it caused counts as `hidden`). */
  private hiddenSinceUpdate = false;
  private lastUpdate = -1;
  /** The last freeze `update` noticed (any phase): its length and when it ended. */
  private lastFreeze = { ms: 0, end: -Infinity };
  /** When this peer last sent to everyone (as host: what members measure its silence from). */
  private lastSentAll: number;

  // ---- host ----
  private nextTurn = 0;
  private inbox: [number, number, string][] = [];
  /** Highest sequence number accepted (into the inbox or a turn) per member. */
  private accepted = new Map<number, number>();
  private drops: [number, DropReason][] = [];
  /** Recovery requests from members that came back before the turn announcing their drop, answered after it. */
  private readonly early = new Map<number, LockstepMsg>();
  private beatAt = 0;
  /** Halted, waiting for someone. */
  private halted = false;
  /** Accumulated halt time (ms; decays while not halted). */
  private haltMs = 0;
  /** When each member last blocked. */
  private readonly blockedAt = new Map<number, number>();
  private lastCheck = -1;
  private waitSent = 0;
  /** Each member's last finished turn and when it last changed. */
  private readonly progress = new Map<number, { n: number; at: number }>();
  /** Checksums: turn → member → value. */
  private readonly sums = new Map<number, Map<number, number>>();
  private loadUntil = 0;
  private loadBeat = 0;
  /** New host during migration: members yet to report and the deadline, reported last turns, commands held meanwhile. */
  private mig: {
    left: Set<number>; asked: number; until: number; last: Map<number, number>; held: [number, number, string][];
    gone: Set<number>;
  } | null = null;
  /** New host: when it became host through migration (-1 when host from the start); `stale` is honoured only within silentMs. */
  private hostSince = -1;
  /** New host: next heartbeat during migration. */
  private migBeat = 0;
  /** New host: members that reported in this migration (their `stale` is honoured too). */
  private readonly reportedBy = new Set<number>();
  /** Members that left but whose drop has not appeared in a turn (old hosts etc.): announced by whoever becomes host. */
  private readonly unannounced = new Set<number>();
  /** Members whose connection was reported lost and whose drop has not appeared in a turn. */
  private readonly lost = new Set<number>();

  // ---- member ----
  /** Someone claims to be the new host while ours is still here: hold its messages until ours speaks or stays silent. */
  private claim: { from: number; at: number; msgs: LockstepMsg[] } | null = null;

  constructor(private readonly cfg: LockstepConfig, private readonly hooks: LockstepHooks) {
    this.options = Object.freeze(lockstepOptions(cfg.options));
    this.recovery = new RecoveryHost(cfg, hooks, {
      tip: () => this.recv,
      turn: n => this.turns.get(n),
      live: id => ({
        k: 'live', next: this.recv + 1, members: [...this.members], seen: [...this.seen],
        seq: Math.max(this.accepted.get(id) ?? 0, this.seen.get(id) ?? 0),
      }),
    }, this.options.turnTicks);
    this.self = cfg.self;
    this.host = cfg.host;
    for (const m of cfg.members) this.members.add(m);
    const now = cfg.now();
    this.lastHost = now;
    this.lastSentAll = now;
    this.loadUntil = now + this.options.loadMs;
  }

  /** On a fresh scheduler, instead of ready(). Omit the next slot to request a complete snapshot. */
  resume(slot?: number): void {
    if (this.closed || this.phase !== 'loading' || this.selfReady || this.replay || this.isHost || !this.cfg.canAdvance) {
      throw new Error('resume requires a new member scheduler with canAdvance');
    }
    if (slot !== undefined && (!Number.isSafeInteger(slot) || slot < 0)) throw new RangeError('slot must be a non-negative safe integer');
    const replay: Replay = new Replay(this.cfg, this.options.turnTicks, slot, {
      send: m => {
        if (this.replay === replay && !this.closed) this.hooks.send(this.host, m);
      },
      fail: reason => {
        if (this.replay === replay) this.resumeFailed(reason);
      },
      begin: start => {
        this.consumed = start;
        this.recv = this.turn - 1;
        this.startRunning(this.cfg.now());
      },
      history: t => this.addTurn(t, true),
      live: m => {
        this.members.clear();
        for (const id of m.members) this.members.add(id);
        for (const id of this.lost) if (!this.members.has(id)) this.lost.delete(id);
        for (const [id, seq] of m.seen) this.seen.set(id, seq);
        this.seq = m.seq;
        this.hooks.status();
      },
    });
    this.replay = replay;
    this.hooks.send(this.host, { k: 'resume', slot, snapshot: !!this.cfg.snapshot });
  }

  private resumeFailed(reason: ResumeFailure): void {
    if (this.closed) return;
    this.close();
    this.hooks.resumeFailed?.(reason);
  }

  get isHost(): boolean {
    return this.self === this.host;
  }

  /** Turns completed (= the next turn to simulate). */
  get turn(): number {
    return Math.floor(this.slot / this.options.turnTicks);
  }

  /** Time (ms) since the last message from the host. */
  hostSilentFor(): number {
    return this.cfg.now() - this.lastHost;
  }

  /** Slots that can be advanced right now. */
  available(): number {
    if (this.phase !== 'running' || this.closed || this.cfg.canAdvance?.() === false) return 0;
    return Math.max(0, (this.recv + 1) * this.options.turnTicks - this.slot);
  }

  // ------------------------------------------------------------------ command queue side

  /** A local command: the host puts it in the next turn; a member sends it to the host and keeps a copy. */
  submit(d: string): void {
    if (this.closed || this.recovering || this.phase === 'over') return;
    const s = ++this.seq;
    this.pending.push({ s, d });
    if (this.isHost && !this.mig) this.accept(this.self, s, d);
    else if (!this.isHost && (!this.migrating || this.reported)) this.hooks.send(this.host, { k: 'cmd', s, d });
  }

  /** Commands for the next slot; null when its turn has not arrived (no slot consumed). */
  take(): string[] | null {
    if (!this.available()) return null;
    const n = this.turn;
    const first = this.slot % this.options.turnTicks === 0;
    this.consumed++;
    return first ? this.turns.get(n)!.c.map(e => e[2]) : [];
  }

  /** Call after advancing a slot: returns the turn number when a turn was just completed (then pass a checksum if `isCheckTurn`). */
  stepped(): number | null {
    const tt = this.options.turnTicks;
    if (this.slot % tt !== 0) return null;
    const n = this.slot / tt - 1;
    if (this.isHost) this.setProgress(this.self, n);
    else if (!this.replay || this.replay.live) this.hooks.send(this.host, { k: 'at', n });
    return n;
  }

  /** Whether to compare checksums at the end of turn n (with the default `checkTurns` unless given). */
  static isCheckTurn(n: number, checkTurns = DEFAULT_LOCKSTEP_OPTIONS.checkTurns): boolean {
    return (n + 1) % checkTurns === 0;
  }

  /** Whether to compare checksums at the end of turn n, with this scheduler's `checkTurns`. */
  isCheckTurn(n: number): boolean {
    return Lockstep.isCheckTurn(n, this.options.checkTurns);
  }

  /** The game's checksum of its world at the end of turn n (an integer). */
  checksum(n: number, v: number): void {
    if (this.closed || (this.replay && !this.replay.live)) return;
    if (this.isHost) {
      this.addSum(n, this.self, v);
      this.recovery.checkpoint(n, v);
    }
    else this.hooks.send(this.host, { k: 'sum', n, v });
  }

  // ------------------------------------------------------------------ loading

  /** This peer has loaded its world. */
  ready(): void {
    this.selfReady = true;
    this.lastHost = this.cfg.now();
    if (this.isHost) {
      this.loaded.add(this.self);
      this.hooks.status();
    } else this.hooks.send(this.host, { k: 'loaded' });
  }

  private startRunning(now: number): void {
    this.phase = 'running';
    this.lastHost = now;
    this.hooks.status();
  }

  /** Host: everyone ready (or timed out), start. */
  private go(now: number): void {
    for (const m of this.members) if (!this.loaded.has(m)) this.drop(m, 'load');
    this.sendAll({ k: 'go' });
    this.startRunning(now);
    for (const m of this.members) this.progress.set(m, { n: -1, at: now });
    for (let n = 0; n <= this.options.lead; n++) this.broadcast();
    this.beatAt = now + this.options.turnMs;
  }

  // ------------------------------------------------------------------ clock

  /** Call every frame (or on a timer). */
  update(): void {
    if (this.closed) return;
    // Awaiting a lease can exceed the freeze limit while the page keeps rendering normally.
    if (this.cfg.canAdvance?.() === false) {
      this.lastUpdate = this.cfg.now();
      return;
    }
    if (this.replay && this.cfg.now() >= this.replay.until) return this.resumeFailed('timeout');
    this.recovery.update(this.cfg.now());
    const o = this.options;
    const now = this.cfg.now();
    if (this.leaveIfOutOfTouch(now)) return;
    this.hiddenSinceUpdate = false;
    // This peer was frozen (loading, background page, a long frame): take the backlog first, and do not count the
    // frozen time against others' silence or progress
    if (this.lastUpdate >= 0 && now - this.lastUpdate > o.frozenMs) {
      this.lastFreeze = { ms: now - this.lastUpdate, end: now };
      this.thaw(now);
    }
    this.lastUpdate = now;
    if (this.claim && now - this.claim.at >= o.staleMs && now - this.lastHost >= o.staleMs) {
      // Our host has said nothing since someone else claimed to be host: treat it as gone
      this.hooks.dropHost();
      if (this.closed) return;
    }
    if (this.phase === 'over') return;
    if (this.isHost) this.hostUpdate(now);
    else if (!this.replay && now - this.lastHost >= o.silentMs) {
      // The new host stays silent during migration: most likely only we lost the old host, which others still have
      if (this.migrating) return this.die('left');
      this.lastHost = now;
      this.hooks.dropHost();
    }
  }

  private hostUpdate(now: number): void {
    const o = this.options;
    if (this.mig) {
      // Heartbeat during migration too (while loading it may wait until the load deadline, about a minute): reported
      // members know the new host is alive, and the UI shows whom it waits for
      if (now >= this.migBeat) {
        this.migBeat = now + o.loadBeatMs;
        if (this.phase === 'loading') this.sendAll({ k: 'load', done: [...this.loaded] });
        else this.sendAll({ k: 'wait', ids: [...this.mig.left] });
      }
      if (now >= this.mig.until) {
        // Not a single report: from here "everyone else dropped at once" and "we lost the network / froze and were
        // dropped" look the same. Dropping ourselves is safer (cost: with 3+ peers, if all others really dropped at
        // once, the last one leaves instead of continuing). A two-peer match asks nobody (asked is 0) and continues
        if (this.mig.asked > 0 && this.mig.last.size === 0) return this.die('isolated');
        for (const id of [...this.mig.left]) this.drop(id, 'left');
      }
      this.finishMigration();
      return;
    }
    for (const [id, request] of [...this.early]) {
      if (this.members.has(id)) continue;
      this.early.delete(id);
      this.hostReceive(id, request);
    }
    if (this.phase === 'loading') {
      const gone = new Set(this.drops.map(d => d[0]));
      if ([...this.members].every(m => this.loaded.has(m) || gone.has(m)) || now >= this.loadUntil) return this.go(now);
      if (now >= this.loadBeat) {
        this.loadBeat = now + o.loadBeatMs;
        this.sendAll({ k: 'load', done: [...this.loaded] });
      }
      return;
    }
    const dt = this.lastCheck >= 0 ? Math.min(500, now - this.lastCheck) : 0;
    this.lastCheck = now;
    const blockers = [...this.members].filter(m => (this.progress.get(m)?.n ?? -1) < this.nextTurn - o.lagTurns);
    // Accumulate halt time (decaying at half speed when not halted): intermittent persistent lag counts, a single hiccup does not
    if (blockers.length) {
      this.haltMs += dt;
      for (const b of blockers) this.blockedAt.set(b, now);
    } else this.haltMs = Math.max(0, this.haltMs - dt / 2);
    const show = this.haltMs >= o.waitShowMs ? [...this.members].filter(m => now - (this.blockedAt.get(m) ?? -Infinity) < o.waitKeepMs) : [];
    const changed = show.length !== this.waiting.length || show.some((v, i) => v !== this.waiting[i]);
    // The wait list doubles as the heartbeat while halted: resend it periodically while it is not empty
    if (changed || (show.length && now - this.waitSent >= o.waitBeatMs)) {
      this.waitSent = now;
      this.setWaiting(show);
      this.sendAll({ k: 'wait', ids: show });
    }
    if (blockers.length) {
      this.halted = true;
      for (const b of blockers) {
        if (b !== this.self && now - (this.progress.get(b)?.at ?? now) >= o.stallMs) this.drop(b, 'stall');
      }
      // Drops travel in turns: send one turn when drops are pending (laggards just hold one more turn)
      if (this.drops.length) this.broadcast();
      return;
    }
    if (this.halted) {
      this.halted = false;
      this.beatAt = now;
    }
    // Too many beats behind (the page froze): do not send a burst, restart the beat from now
    if (now - this.beatAt > o.turnMs * 3) this.beatAt = now;
    while (!this.closed && now >= this.beatAt) {
      this.broadcast();
      this.beatAt += o.turnMs;
    }
  }

  /**
   * Leave (`frozen`, or `hidden` when the page was hidden meanwhile) when this peer was out of touch long enough that
   * the others may already have dropped it: carrying on could split the match into two that each believe the other
   * left. Checked in `update`, before acting on a connection layer report, and on the host before handling a message:
   * after a freeze those can be handled before the first `update` (and a host's reply would make it look fresh).
   * - The host is replaced when members hear nothing from it for `silentMs` (or the connection layer's link to it
   *   times out, assumed no sooner), so its silence counts from its last broadcast. Unless frozen it broadcasts at
   *   least every `loadBeatMs` or so; this also covers a host frozen before its first `update`.
   * - A member is dropped when the host's link to it times out; only a running member's freeze is judged (while
   *   loading the link timeout is relaxed and `loadMs` rules), by the time since its last `update`. A connection
   *   layer report (`report`) shortly after a freeze also counts that freeze when it ended before the match started:
   *   the host may have started meanwhile, restored its link timeout and dropped this member.
   */
  private leaveIfOutOfTouch(now: number, report = false): boolean {
    if (this.closed || this.phase === 'over' || this.members.size < 2) return false;
    const o = this.options;
    // Never below the host's longest normal silence: a halt shows the wait list only after waitShowMs, and a frame
    // up to frozenMs long does not count as a freeze
    const floor = Math.max(o.loadBeatMs, o.waitBeatMs, o.waitShowMs + o.turnMs) + o.frozenMs;
    const limit = Math.max(o.silentMs - o.freezeMarginMs, floor);
    let frozenFor = this.lastUpdate >= 0 ? now - this.lastUpdate : 0;
    if (report && now - this.lastFreeze.end <= o.frozenMs) frozenFor = Math.max(frozenFor, this.lastFreeze.ms);
    const out = this.isHost
      ? now - this.lastSentAll >= limit
      : this.phase === 'running' && frozenFor > o.frozenMs && frozenFor >= limit;
    if (!out) return false;
    this.die(this.hiddenSinceUpdate || this.hiddenAt >= 0 ? 'hidden' : 'frozen');
    return true;
  }

  private thaw(now: number): void {
    this.lastHost = Math.max(this.lastHost, now);
    for (const p of this.progress.values()) p.at = Math.max(p.at, now);
    if (this.claim) this.claim.at = now;
    if (this.mig) this.mig.until = Math.max(this.mig.until, now + this.options.migrateMs);
    this.lastCheck = now;
  }

  /**
   * The page went to the background / came back: away for `silentMs` or longer drops this peer (`hidden`). When the
   * game's `update` stopped meanwhile, `update` may drop it sooner (see `freezeMarginMs`).
   */
  visibility(hidden: boolean): void {
    const now = this.cfg.now();
    if (hidden) {
      this.hiddenAt = now;
      this.hiddenSinceUpdate = true;
      return;
    }
    const away = this.hiddenAt >= 0 ? now - this.hiddenAt : 0;
    this.hiddenAt = -1;
    if (away >= this.options.silentMs && this.phase === 'running' && this.members.size > 1) this.die('hidden');
  }

  /** This peer's match is over (results screen): stop ordering and stop checking the host's silence. */
  finish(): void {
    for (const id of this.early.keys()) this.recovery.fail(id, 'unavailable');
    this.early.clear();
    this.recovery.clear();
    this.replay = undefined;
    this.phase = 'over';
    this.claim = null;
  }

  close(): void {
    this.recovery.clear();
    this.replay = undefined;
    this.closed = true;
  }

  // ------------------------------------------------------------------ host: ordering

  /** Host accepts a command: deduplicate a member's by sequence number (resends are not taken twice) and authorize; own ones are not checked. */
  private accept(from: number, s: number, d: string): void {
    if (from !== this.self) {
      if ((this.accepted.get(from) ?? 0) >= s) return;
      this.accepted.set(from, s);
      if (!this.cfg.authorize(from, d)) return;
    }
    this.inbox.push([from, s, d]);
  }

  /** Send the next turn (command data beyond `turnBytes` waits for later turns). */
  private broadcast(): void {
    const { turnBytes, entryBytes } = this.options;
    const t: Turn = { n: this.nextTurn, c: [] };
    // Reserve the verdicts first. A system command carries sequence zero so that it cannot acknowledge
    // the host's own earlier commands still waiting for room in the next turn.
    let bytes = 0;
    const system = (commands: string[]): void => {
      for (const d of commands) {
        t.c.push([this.self, 0, d]);
        bytes += d.length + entryBytes;
      }
    };
    if (this.drops.length) {
      t.drop = this.drops.splice(0);
      for (const [id, reason] of t.drop) system(this.cfg.dropCommands?.(id, reason) ?? []);
    }
    const ready = this.recovery.ready(this.options.lagTurns, this.options.checkTurns);
    for (const [id] of ready) {
      if (this.cfg.mayReturn?.(id) === false) {
        this.recovery.fail(id, 'unavailable');
        continue;
      }
      const commands = this.cfg.returnCommands?.(id) ?? [];
      const size = commands.reduce((n, d) => n + d.length + entryBytes, 0);
      if (size > turnBytes) {
        this.recovery.fail(id, 'unavailable');
        continue;
      }
      if (bytes + size > turnBytes) continue;
      (t.returned ??= []).push(id);
      system(commands);
    }
    let k = 0;
    while (k < this.inbox.length) {
      const size = this.inbox[k][2].length + entryBytes;
      if ((k || t.c.length) && bytes + size > turnBytes) break;
      bytes += size;
      k++;
    }
    t.c = this.inbox.splice(0, k).concat(t.c);
    try {
      this.sendAll({ k: 'turn', t });
    } catch (e) {
      console.error('[lockstep] failed to send turn', e);
      // Never confirm a seat on a turn that the other members may not have received.
      if (t.returned) return this.die('left');
    }
    this.nextTurn++;
    this.addTurn(t);
    for (const [id, transfer] of ready) {
      if (!t.returned?.includes(id)) continue;
      this.recovery.remove(id);
      this.setProgress(id, transfer.done);
      for (const [n, value] of transfer.sums) this.addSum(n, id, value);
    }
  }

  /** Host: announce that `id` is dropped (in the next turn), with the game's drop commands in the same turn. */
  drop(id: number, reason: DropReason): void {
    if (!this.isHost || id === this.self || !this.members.has(id) || this.drops.some(d => d[0] === id)) return;
    this.drops.push([id, reason]);
    this.hooks.send(id, { k: 'kicked', reason });
    this.mig?.left.delete(id);
  }

  private setProgress(id: number, n: number): void {
    const p = this.progress.get(id);
    if (!p || n > p.n) this.progress.set(id, { n, at: this.cfg.now() });
  }

  private addSum(n: number, id: number, v: number): void {
    if (!this.members.has(id)) return;
    let m = this.sums.get(n);
    if (!m) this.sums.set(n, (m = new Map()));
    m.set(id, v);
    const mine = m.get(this.self);
    if (mine !== undefined) {
      for (const [who, val] of m) {
        if (who === this.self) continue;
        if (val !== mine) this.drop(who, 'desync');
        m.delete(who);
        this.hooks.checked?.(who, n, val === mine);
      }
    }
    // Keep only recent ones
    for (const k of this.sums.keys()) if (k < n - this.options.checkTurns * 20) this.sums.delete(k);
  }

  // ------------------------------------------------------------------ receiving turns

  /** Take a turn (in order only: with a gap it is not taken; the new host fills gaps during migration). */
  private addTurn(t: Turn, historical = false): void {
    if (t.n !== this.recv + 1) return;
    this.turns.set(t.n, t);
    this.recv = t.n;
    // Keep turns not yet simulated
    const keep = this.options.keepTurns;
    if (t.n - keep < this.turn) this.turns.delete(t.n - keep);
    for (const [from, s] of t.c) if ((this.seen.get(from) ?? 0) < s) this.seen.set(from, s);
    const mine = this.seen.get(this.self) ?? 0;
    if (this.pending.length && this.pending[0].s <= mine) this.pending = this.pending.filter(p => p.s > mine);
    // Historical system commands still run, but old verdicts must never close a replacement link.
    if (historical) {
      for (const [id] of t.drop ?? []) this.lost.delete(id);
      return;
    }
    for (const id of Array.isArray(t.returned) ? t.returned : []) {
      if (!this.cfg.members.includes(id) || this.members.has(id)) continue;
      this.members.add(id);
      if (this.mig && !this.mig.last.has(id)) {
        // Only another reporter saw this return before the old host vanished. Include the newly discovered
        // member in the same reporting deadline, even if its link has already gone.
        this.mig.left.add(id);
        this.hooks.send(id, { k: 'mig', last: this.recv });
      }
      this.unannounced.delete(id);
      if (id === this.self) this.replay = undefined;
      this.hooks.returned?.(id);
      this.hooks.status();
    }
    for (const [id, raw] of t.drop ?? []) {
      const reason = dropReason(raw);
      // Members already gone and awaiting announcement (old hosts removed earlier) are reported once too; members in
      // neither set were reported already
      const pending = this.unannounced.delete(id);
      const gone = this.lost.delete(id);
      if (id === this.self) {
        this.die(reason);
        return;
      }
      this.mig?.left.delete(id);
      this.mig?.last.delete(id);
      const member = this.members.delete(id);
      if (!member && !pending) continue;
      this.progress.delete(id);
      this.waiting = this.waiting.filter(w => w !== id);
      this.hooks.dropped(id, reason, gone);
    }
  }

  // ------------------------------------------------------------------ messages

  /** A lockstep message from member `from` (validated here; malformed messages are ignored). */
  receive(from: number, m: LockstepMsg): void {
    if (this.closed || typeof m !== 'object' || m === null) return;
    // A thawed host could answer queued messages with a broadcast; a member reads its queued verdict (kicked) first
    if (this.isHost && this.cfg.canAdvance?.() === false) {
      // Keep input and progress in the normal queues. A later sequence number would
      // otherwise acknowledge commands lost during the lease gap.
      if ((m.k === 'resume' || m.k === 'pull' || m.k === 'more') && this.cfg.members.includes(from)) {
        this.recovery.fail(from, 'unavailable');
      } else if (this.cfg.members.includes(from) && (m.k === 'sum' || m.k === 'at' ||
          (this.members.has(from) && (m.k === 'cmd' || m.k === 'loaded' || m.k === 'rep' || m.k === 'old')))) {
        this.hostReceive(from, m);
      }
      return;
    }
    if (this.isHost && this.leaveIfOutOfTouch(this.cfg.now())) return;
    if (this.replay) {
      if (from !== this.host) return;
      if (!this.replay.live || m.k === 'failed') {
        this.lastHost = this.cfg.now();
        this.replay.receive(m as RecoveryMsg);
        return;
      }
    }
    if (from === this.host) this.lastHost = this.cfg.now();
    if (this.claim && from === this.host && !this.isHost) {
      // Our host still talks: the claimant is the one that lost the old host
      this.hooks.send(this.claim.from, { k: 'stale' });
      this.claim = null;
    }
    switch (m.k) {
      case 'stale':
        // Honoured only shortly after becoming host through migration, and only from members this migration waits
        // for or heard from: a host from the start ignores it, so no member can make the host quit with one message
        if (this.isHost && this.hostSince >= 0 && this.cfg.now() - this.hostSince < this.options.silentMs
          && (this.mig?.left.has(from) || this.reportedBy.has(from))) this.die('left');
        return;
      case 'kicked':
        if (from === this.host) this.die(dropReason(m.reason));
        return;
    }
    if (this.isHost) return this.hostReceive(from, m);
    // Below: received as a member
    const hostOnly = m.k === 'turn' || m.k === 'wait' || m.k === 'mig' || m.k === 'load' || m.k === 'go';
    if (hostOnly && from !== this.host) {
      if (!this.members.has(from)) return;
      if (!this.claim || this.claim.from !== from) this.claim = { from, at: this.cfg.now(), msgs: [] };
      this.claim.msgs.push(m);
      return;
    }
    switch (m.k) {
      case 'turn':
        if (m.t && Array.isArray(m.t.c) && Number.isInteger(m.t.n)) {
          // A turn while loading: the host has started (go was missed, or the old host left right after sending it)
          if (this.phase === 'loading') this.startRunning(this.cfg.now());
          this.addTurn(m.t);
          if (this.migrating) {
            this.migrating = false;
            // The wait list from migration heartbeats (members yet to report) is stale now
            this.waiting = [];
            this.hooks.status();
          }
        }
        break;
      case 'wait':
        if (Array.isArray(m.ids)) this.setWaiting(m.ids.filter(id => this.members.has(id)));
        break;
      case 'mig':
        this.reportTo(from, m.last);
        break;
      case 'load':
        if (Array.isArray(m.done)) {
          this.loaded = new Set(m.done);
          this.hooks.status();
        }
        break;
      case 'go':
        if (this.phase === 'loading') this.startRunning(this.cfg.now());
        break;
    }
  }

  private hostReceive(from: number, m: LockstepMsg): void {
    if (!this.members.has(from)) {
      if (!this.cfg.canAdvance || !this.cfg.members.includes(from)) return;
      switch (m.k) {
        case 'resume':
          if (this.phase === 'running' && this.mig) {
            // The former host is back already: its drop comes with the first turn after the migration
            this.early.set(from, m);
            return;
          }
          if (this.phase !== 'running' || this.migrating || this.cfg.mayReturn?.(from) === false) return this.recovery.fail(from, 'unavailable');
          return this.recovery.start(from, m.slot, m.snapshot === true);
        case 'pull': return this.recovery.pull(from, m.offset);
        case 'more': return this.recovery.more(from, m.next);
        case 'at': return this.recovery.progress(from, m.n);
        case 'sum':
          if (this.isCheckTurn(m.n)) this.recovery.sum(from, m.n, m.v, this.sums.get(m.n)?.get(this.self));
          return;
      }
      return;
    }
    if (m.k === 'resume' && this.cfg.canAdvance) {
      if (this.phase !== 'running' || !this.drops.some(d => d[0] === from)) return this.recovery.fail(from, 'unavailable');
      this.early.set(from, m);
      return;
    }
    switch (m.k) {
      case 'cmd':
        if (!Number.isInteger(m.s) || typeof m.d !== 'string') return;
        if (this.mig) this.mig.held.push([from, m.s, m.d]);
        else this.accept(from, m.s, m.d);
        break;
      case 'at':
        if (Number.isInteger(m.n)) this.setProgress(from, m.n);
        break;
      case 'sum':
        if (Number.isInteger(m.n) && Number.isInteger(m.v)) this.addSum(m.n, from, m.v);
        break;
      case 'loaded':
        if (this.phase === 'loading') {
          this.loaded.add(from);
          this.hooks.status();
        }
        break;
      case 'old':
        if (this.mig && m.t && Number.isInteger(m.t.n)) this.addTurn(m.t);
        break;
      case 'rep':
        if (this.mig && this.mig.left.delete(from)) {
          this.reportedBy.add(from);
          this.mig.last.set(from, Number.isInteger(m.last) ? m.last : -1);
          this.setProgress(from, Number.isInteger(m.done) ? m.done : -1);
          // New host still loading while this member runs: the old host sent go, start from its progress (no more
          // waiting for everyone, no resend of the opening turns)
          if (m.run && this.phase === 'loading') {
            this.loaded.add(from);
            this.startRunning(this.cfg.now());
            for (const id of this.members) if (!this.progress.has(id)) this.progress.set(id, { n: -1, at: this.cfg.now() });
          }
          this.finishMigration();
        }
        break;
      case 'turn':
      case 'mig':
      case 'wait':
        // Someone else speaks as host: the migration came from our link to the old host breaking; theirs is alive
        this.hooks.send(from, { k: 'stale' });
        break;
    }
  }

  /** The connection layer lost a member (host changes go through `hostChanged`): the host drops it, members await the verdict. */
  memberLost(id: number): void {
    this.recovery.remove(id);
    this.early.delete(id);
    if (this.members.has(id)) this.lost.add(id);
    if (this.closed || this.replay) return;
    if (this.leaveIfOutOfTouch(this.cfg.now(), true)) return;
    if (this.isHost) {
      this.drop(id, 'left');
      if (this.mig) this.finishMigration();
    } else if (this.members.has(id)) {
      // Wait for the host's announcement; if the host leaves before announcing, the new host announces it
      this.unannounced.add(id);
    }
  }

  // ------------------------------------------------------------------ host migration

  /** The connection layer's host changed (the old host is already removed from its member list). */
  hostChanged(id: number): void {
    if (this.closed || id === this.host) return;
    if (this.replay) return this.resumeFailed('host-changed');
    if (this.leaveIfOutOfTouch(this.cfg.now(), true)) return;
    const old = this.host;
    this.host = id;
    // The old host left but its drop is not in a turn yet: remember it, whoever becomes host announces it (none is
    // missed when several hosts drop in a row)
    if (this.members.has(old)) {
      this.unannounced.add(old);
      this.lost.add(old);
    }
    this.members.delete(old);
    this.progress.delete(old);
    this.waiting = this.waiting.filter(w => w !== old);
    this.lastHost = this.cfg.now();
    if (this.phase === 'over') return;
    this.migrating = true;
    this.reported = false;
    const claim = this.claim;
    this.claim = null;
    if (id === this.self) {
      const now = this.cfg.now();
      const o = this.options;
      const left = new Set([...this.members].filter(m => m !== this.self && !this.unannounced.has(m)));
      // Migration while loading: members may still be building their world (a phone can freeze for many seconds)
      // and cannot report; wait until the load deadline
      const wait = this.phase === 'loading' ? Math.max(o.migrateMs, this.loadUntil - now) : o.migrateMs;
      this.mig = { left, asked: left.size, until: now + wait, last: new Map(), held: [], gone: new Set() };
      this.hostSince = now;
      this.reportedBy.clear();
      // Migration while loading: members say again whether they are ready when they report
      this.loaded = new Set(this.selfReady ? [this.self] : []);
      this.nextTurn = this.recv + 1;
      this.sendAll({ k: 'mig', last: this.recv });
      // Members gone but unannounced (the old host and earlier hosts that dropped together): announce them with
      // their drop commands in the first new turn (sent after migration completes)
      for (const gone of this.unannounced) {
        if (this.drops.some(d => d[0] === gone)) continue;
        this.drops.push([gone, 'left']);
        this.mig.gone.add(gone);
      }
      this.setProgress(this.self, this.turn - 1);
      this.finishMigration();
    } else if (claim && claim.from === id) {
      for (const m of claim.msgs) this.receive(id, m);
    }
    this.hooks.status();
  }

  /** Member: report to the new host, send it the turns it lacks, and resend commands not yet seen in a turn. */
  private reportTo(host: number, last: number): void {
    for (let n = Math.max(last + 1, this.recv - this.options.keepTurns + 1); n <= this.recv; n++) {
      const t = this.turns.get(n);
      if (t) this.hooks.send(host, { k: 'old', t });
    }
    this.hooks.send(host, { k: 'rep', last: this.recv, done: this.turn - 1, run: this.phase === 'running' });
    if (this.phase === 'loading' && this.selfReady) this.hooks.send(host, { k: 'loaded' });
    for (const p of this.pending) this.hooks.send(host, { k: 'cmd', s: p.s, d: p.d });
    this.reported = true;
  }

  /** New host: once all reports are in (or timed out), resend turns and continue ordering. */
  private finishMigration(): void {
    const mg = this.mig;
    if (!mg || mg.left.size || this.cfg.canAdvance?.() === false) return;
    this.mig = null;
    // Drops already announced in old turns received during migration (no longer unannounced): withdraw the prepared
    // drop and its commands to avoid duplicates
    for (const id of mg.gone) {
      if (this.unannounced.has(id)) continue;
      this.drops = this.drops.filter(d => d[0] !== id);
    }
    const keep = this.options.keepTurns;
    for (const [id, last] of mg.last) {
      if (!this.members.has(id)) continue;
      for (let n = Math.max(last + 1, this.recv - keep + 1); n <= this.recv; n++) {
        const t = this.turns.get(n);
        if (t) this.hooks.send(id, { k: 'turn', t });
      }
    }
    this.nextTurn = this.recv + 1;
    // Sequence numbers up to those already seen are not taken again (resends are deduplicated)
    for (const [from, s] of this.seen) this.accepted.set(from, Math.max(this.accepted.get(from) ?? 0, s));
    // Own commands not yet seen in a turn (sent to the old host as a member before migration)
    for (const p of this.pending) this.accept(this.self, p.s, p.d);
    for (const [from, s, d] of mg.held) this.accept(from, s, d);
    if (this.phase !== 'loading') {
      // Continue ordering: send a turn at once, announcing the old host's drop and its drop commands
      this.broadcast();
      this.beatAt = this.cfg.now() + this.options.turnMs;
    }
    this.migrating = false;
    // Migration heartbeats carried a wait list (members yet to report): clear it explicitly so members stop showing it
    this.waiting = [];
    this.sendAll({ k: 'wait', ids: [] });
    this.hooks.status();
  }

  // ------------------------------------------------------------------ misc

  /** Send to everyone and note when (members measure the host's silence from its messages). */
  private sendAll(msg: LockstepMsg): void {
    this.lastSentAll = this.cfg.now();
    this.hooks.send('all', msg);
  }

  private setWaiting(ids: number[]): void {
    if (ids.length === this.waiting.length && ids.every((v, i) => v === this.waiting[i])) return;
    this.waiting = ids;
    this.hooks.status();
  }

  private die(reason: SelfDropReason): void {
    if (this.closed) return;
    this.close();
    this.hooks.selfDropped(reason);
  }
}

/** Options `frameSteps` reads (defaults from `DEFAULT_LOCKSTEP_OPTIONS`). */
export type FrameOptions = Pick<LockstepOptions, 'lead' | 'turnTicks' | 'maxFrameSteps'>;

/** Margin (slots) above which `frameSteps` speeds up to catch up: (lead + 1) × turnTicks. */
export function catchupSlots(options: Partial<FrameOptions> = {}): number {
  const d = DEFAULT_LOCKSTEP_OPTIONS;
  return ((options.lead ?? d.lead) + 1) * (options.turnTicks ?? d.turnTicks);
}

/**
 * How many slots to advance this frame: `acc` is accumulated simulation time (s), `dt` the step length (s), `avail`
 * the slots in hand (`Lockstep.available()`). Pass `lockstep.options` when the scheduler uses non-default options.
 * Returns the steps and the remaining accumulated time.
 */
export function frameSteps(acc: number, dt: number, avail: number, options: Partial<FrameOptions> = {}): { steps: number; acc: number } {
  const catchup = catchupSlots(options);
  const normal = Math.floor(acc / dt);
  const extra = avail > catchup ? Math.ceil((avail - catchup) / 2) : 0;
  const steps = Math.min(avail, normal + extra, options.maxFrameSteps ?? DEFAULT_LOCKSTEP_OPTIONS.maxFrameSteps);
  // Starved (turn not here yet): do not build up debt, keep at most one step; catch-up makes up the rest later
  const left = Math.min(acc - Math.min(steps, normal) * dt, dt);
  return { steps, acc: Math.max(0, left) };
}
