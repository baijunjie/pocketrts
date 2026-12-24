/**
 * One player's part in a lockstep match, across every connection it uses. `connectMatch` wires a scheduler to a room
 * channel, steps the simulation, reports checksums and, after a lost connection, brings the same world back through a
 * replacement channel. Being connected again does not give the player its seat back: `stage` stays short of `playing`
 * until the host has compared a live checksum and announced the return in an ordered turn.
 *
 * Use `connectAsyncMatch` for a batched simulation, including one in a worker.
 */
import { Lockstep, catchupSlots, frameSteps, type DropReason, type LockstepConfig, type LockstepMsg, type LockstepOptions, type SelfDropReason } from './lockstep.js';
import { LockstepQueue, type CommandCodec } from './queue.js';
import type { ResumeFailure, SnapshotProvider } from './recovery.js';
import { BatchDriver, type MatchSimulation } from './simulation.js';

export type { MatchSimulation } from './simulation.js';

/** A reliable, ordered channel to the other members and the room it belongs to. A `Channel` of `@pocketrts/net` fits. */
export interface MatchChannel {
  readonly session: {
    readonly self: number;
    readonly host: number;
    /** Close the link to a member the match dropped. Not called for one this channel already reported gone. */
    drop(id: number): void;
    /** False while this peer must not advance, such as during a host election. */
    canAdvance(): boolean;
    /** Called on every peer. Only the host's call may have an effect. */
    confirmReturn(id: number): void;
    /** Close the connection. Must be safe to call again. */
    leave(): void;
  };
  send(to: number | 'all', msg: unknown): void;
  close(): void;
  onMessage: (from: number, msg: unknown) => void;
  onMember: (id: number, joined: boolean) => void;
  onHost: (id: number) => void;
  onClosed: (reason: 'left' | 'link') => void;
}

/** The deterministic game. `decode` returns null for malformed data, which is refused before `authorize`. */
export interface MatchGame<C> extends CommandCodec<C> {
  /** Advance one slot. */
  step(commands: C[]): void;
  /** Integer digest of everything that affects later steps. */
  checksum(): number;
  /** Host: may this member issue the command? Refuse takeover, handback and other system commands. */
  authorize(from: number, command: C): boolean;
  /** Ordered commands handing a dropped member's seat to a stand-in. Must be pure. Default none. */
  takeover?(member: number, reason: DropReason): C[];
  /** Ordered commands giving a verified member its seat back. Must be pure. Default none. */
  handback?(member: number): C[];
  /** Supply both to recover after a refresh, a desync or expired history. */
  save?(): Uint8Array;
  /** Replace the whole simulation before resolving. */
  restore?(data: Uint8Array): void | Promise<void>;
}

export interface MatchOptions {
  /** The original roster, including this peer. Same on every peer and every connection. */
  members: readonly number[];
  /** Monotonic clock in ms. */
  now(): number;
  /** Host policy, applied when a return starts and again before the seat is given back. Default allows everyone. */
  mayReturn?(member: number): boolean;
  /** Scheduler options, the same on every peer. One step lasts `turnMs / turnTicks`. */
  lockstep?: Partial<LockstepOptions>;
  /** The first channel already is a replacement, as after a page refresh: request a snapshot. Default false. */
  resume?: boolean;
}

/**
 * - `loading`: call `ready()` once the world is built
 * - `playing`: this peer is an active member and may issue commands
 * - `offline`: no connection. The world is kept and a stand-in may hold the seat
 * - `connecting`: `reconnect` is opening a replacement channel
 * - `restoring`: connected, waiting for the host's history or a snapshot
 * - `catching-up`: connected, replaying missed turns
 * - `verifying`: connected and close to the live turn, waiting for the host to compare checksums
 * - `over`: `finish()` was called
 * - `closed`: `dispose()` was called
 */
export type MatchStage =
  | 'loading' | 'playing' | 'offline' | 'connecting' | 'restoring' | 'catching-up' | 'verifying' | 'over' | 'closed';

export type MatchEvent =
  /**
   * A replacement channel is attached and recovery requested, from the retained world or a full snapshot. The host
   * still sends a snapshot when its history no longer reaches the retained slot. Not yet control of the seat.
   */
  | { type: 'connected'; from: 'retained' | 'snapshot' }
  /** This peer's connection ended. `link` means the room closed it. */
  | { type: 'disconnected'; reason: SelfDropReason | 'link' }
  | { type: 'resume-failed'; reason: ResumeFailure }
  | { type: 'dropped'; member: number; reason: DropReason }
  /** The host verified `member`, possibly this peer, and ordered its return. */
  | { type: 'returned'; member: number }
  | { type: 'host'; member: number }
  /** Host only: a checksum comparison. */
  | { type: 'checked'; member: number; turn: number; matches: boolean };

interface Connection<C> {
  channel: MatchChannel;
  scheduler: Lockstep;
  queue: LockstepQueue<C>;
  /** Unspent frame time (ms). */
  acc: number;
}

/** A `reconnect` under way. */
interface Attempt {
  cancel?(): void;
  /** Ends its wait for the simulation. */
  stop?(): void;
}

// The runtime's timer. The package builds without the DOM types.
declare function setTimeout(run: () => void, ms: number): unknown;

/** Longest wait for a batch that was unanswered when the connection ended. A stuck simulation needs a snapshot. */
const BATCH_WAIT_MS = 5000;
const BATCH_POLL_MS = 10;
/** One gap between polls counts for at most this, so replies queued behind a page freeze still arrive in time. */
const BATCH_GAP_MS = 1000;

type Control = Pick<LockstepConfig, 'authorize' | 'dropCommands' | 'returnCommands'>;
type Rules<C> = Pick<MatchGame<C>, 'authorize' | 'takeover' | 'handback'>;

function typedControl<C>(game: CommandCodec<C> & Rules<C>): Control {
  return {
    authorize(from, data) {
      const command = game.decode(data);
      return command !== null && game.authorize(from, command);
    },
    dropCommands: (id, reason) => (game.takeover?.(id, reason) ?? []).map(x => game.encode(x)),
    returnCommands: id => (game.handback?.(id) ?? []).map(x => game.encode(x)),
  };
}

/** Use typed commands as in MatchGame, or supply existing encoded control hooks, for example from a lobby. */
export type AsyncMatchGame<C> = CommandCodec<C> & {
  /** Capture the authoritative bytes and their actual next slot together. Default: replay only. */
  snapshot?: SnapshotProvider;
  /** Optional local checkpoint observer, with the original turn number. */
  onChecksum?(turn: number, value: number): void;
} & (Rules<C> | {
  /** Encoded hooks must reject malformed input and system commands themselves. */
  control: Control;
});

export function connectMatch<C>(first: MatchChannel, game: MatchGame<C>, options: MatchOptions): Match<C> {
  const { match, ready, advance } = createMatch(first, { sync: game }, options);
  return Object.assign(match, { ready, frame(elapsedMs: number): void { advance(elapsedMs); } });
}

/**
 * Open the channel synchronously, use the match as the simulation's command source, then call ready(simulation)
 * after startup. Even with resume: true, no snapshot is requested until ready. The caller owns the simulation.
 */
export function connectAsyncMatch<C>(first: MatchChannel, game: AsyncMatchGame<C>, options: MatchOptions): AsyncMatch<C> {
  const { match, ready, advance, take } = createMatch(first, { async: game }, options);
  return Object.assign(match, { ready, frame: advance, take });
}

type Driver<C> = { sync: MatchGame<C>; async?: never } | { sync?: never; async: AsyncMatchGame<C> };

function createMatch<C>(first: MatchChannel, { sync, async: worker }: Driver<C>, options: MatchOptions) {
  const members = [...options.members];
  const game = sync ?? worker;
  const control = sync ? typedControl(sync) : 'control' in worker ? worker.control : typedControl(worker);
  const batch = worker && new BatchDriver<C>((turn, value) => worker.onChecksum?.(turn, value));
  const snapshot = (): SnapshotProvider | undefined => {
    if (worker) return worker.snapshot;
    if (!sync?.save || !sync.restore) return undefined;
    return { save: () => ({ slot: applied, data: sync.save!() }), restore: data => sync.restore!(data) };
  };
  let pendingResume = !!batch && !!options.resume;
  let current: Connection<C> | null = null;
  let attempt: Attempt | null = null;
  let phase: 'live' | 'over' | 'closed' = 'live';
  /** Slots the world has actually executed: the exact point a snapshot or a retained resume describes. */
  let applied = 0;
  /** False while the world cannot be continued from `applied`: diverged, half stepped or half restored. */
  let trusted = !options.resume && !batch;
  /** The slot a batch reaches that was sent on an ended connection and is not known to be answered. */
  let unanswered: number | null = null;
  /** Restores run one at a time, so one that outlives its connection cannot overwrite the next one's world. */
  let restoring: Promise<void> = Promise.resolve();

  function canReconnect(): boolean {
    if (!batch) return true;
    if (!batch.ready) return false;
    try {
      batch.check();
      return true;
    } catch {
      trusted = false;
      batch.detach(true);
      return false;
    }
  }

  const match = {
    /** Read `stage` again on every call. May run synchronously. */
    onStatus: () => {},
    onEvent: (_event: MatchEvent) => {},

    get stage(): MatchStage {
      if (phase !== 'live') return phase;
      if (attempt) return 'connecting';
      if (!current) return 'offline';
      if (pendingResume) return 'restoring';
      const s = current.scheduler;
      if (batch && !batch.ready) return 'loading';
      if (!s.recovering) return s.phase === 'loading' ? 'loading' : 'playing';
      if (s.phase === 'loading') return 'restoring';
      // The host's live roster excludes this peer until its return is ordered. Before that marker the history is incomplete.
      return s.members.has(s.self) || s.available() > catchupSlots(s.options) ? 'catching-up' : 'verifying';
    },
    /** A channel is attached. Says nothing about who controls the seat. */
    get connected(): boolean { return !!current; },
    /** Next slot of the local world, kept while offline. */
    get slot(): number { return batch && phase === 'live' ? batch.slot : applied; },
    /** Time left over for interpolation in milliseconds. */
    get accMs(): number { return current?.acc ?? 0; },
    /**
     * Can the offline world be continued without replacing it? Also true while the simulation still owes the answer to
     * a batch: `reconnect` waits for it, and resolves false if it does not come.
     */
    get retained(): boolean { return trusted; },
    /** The current connection's scheduler, for waiting lists and other details. Null while offline. */
    get scheduler(): Lockstep | null { return current?.scheduler ?? null; },

    /** Issue a local command. False when this peer does not control its seat. */
    submit(command: C): boolean {
      if (match.stage !== 'playing') return false;
      current!.queue.submit(command);
      return true;
    },

    visibility(hidden: boolean): void { current?.scheduler.visibility(hidden); },

    /**
     * Open a replacement channel and start recovering. Resolves true once connected, which is before the seat is
     * returned: watch `stage` and the `returned` event. A newer call supersedes a pending one, whose `cancel` runs
     * and whose late channel is closed. Resolves false when superseded, already connected, over or closed. Rejects
     * if opening or attaching the channel fails, leaving the match offline for another try.
     *
     * A batched simulation that was still working when the connection ended gets a few seconds to finish before the
     * new channel is used. Resolves false if it fails or stays busy, after which `retained` is false. Also resolves
     * false if the new channel closes meanwhile, which leaves `retained` true for another try.
     */
    async reconnect(open: () => Promise<MatchChannel>, cancel?: () => void): Promise<boolean> {
      if (phase !== 'live' || current) return false;
      if (!canReconnect()) {
        match.disconnect();
        return false;
      }
      const mine: Attempt = { cancel };
      const older = attempt;
      attempt = mine;
      let channel: MatchChannel;
      try {
        abandon(older);
        if (attempt !== mine) return false;
        match.onStatus();
        if (attempt !== mine) return false;
        channel = await open();
      } catch (error) {
        if (attempt !== mine) return false;
        attempt = null;
        match.onStatus();
        throw error;
      }
      const usable = attempt !== mine || unanswered === null || await answered(channel, mine);
      if (attempt !== mine) {
        channel.close();
        channel.session.leave();
        return false;
      }
      attempt = null;
      if (!canReconnect() || !usable) {
        channel.close();
        channel.session.leave();
        match.onStatus();
        return false;
      }
      try {
        attach(channel, true);
      } catch (error) {
        failedAttachment(channel);
        throw error;
      }
      return match.connected;
    },

    /** Give up the current connection or attempt, keeping the world for a later `reconnect`. */
    disconnect(): void {
      if (attempt) {
        cancelAttempt();
        if (match.stage === 'offline') match.onStatus();
      } else if (current) detach(current, 'left');
    },

    /** The match ended for this peer. The channel stays open so others can finish. */
    finish(): void {
      if (phase !== 'live') return;
      applied = match.slot;
      batch?.detach(true);
      phase = 'over';
      cancelAttempt();
      current?.scheduler.finish();
      match.onStatus();
    },

    /** Stop for good and close the channel. The room session stays open, for example to go back to its lobby. */
    dispose(): void {
      if (phase === 'closed') return;
      applied = match.slot;
      batch?.detach(true);
      phase = 'closed';
      cancelAttempt();
      const c = current;
      current = null;
      c?.scheduler.close();
      c?.channel.close();
      match.onStatus();
    },
  };

  function ready(simulation?: MatchSimulation): void {
    const c = current;
    if (!c || phase !== 'live') return;
    if (!batch) return c.scheduler.ready();
    if (!simulation) throw new TypeError('ready requires a simulation');
    if (batch.ready) throw new Error('the simulation is already attached');
    try {
      batch.start(simulation);
      batch.bind(c.scheduler);
      if (pendingResume) {
        pendingResume = false;
        return requestResume(c);
      }
      trusted = true;
      c.scheduler.ready();
    } catch (error) {
      if (current === c) batch.detach(true);
      detach(c, 'desync');
      throw error;
    }
  }

  function advance(elapsedMs: number): number {
    const c = current;
    if (!c || phase !== 'live' || pendingResume) return 0;
    const s = c.scheduler;
    let count = 0;
    try {
      batch?.check();
      s.update();
      if (current !== c || phase !== 'live') return 0;
      const o = s.options;
      const { steps, acc } = frameSteps(c.acc + elapsedMs, o.turnMs / o.turnTicks, batch?.busy ? 0 : s.available(), o);
      c.acc = acc;
      for (; count < steps && current === c && phase === 'live'; count++) {
        if (batch) {
          if (!batch.step(c.queue)) break;
        } else {
          const commands = c.queue.take();
          if (!commands) break;
          sync!.step(commands);
          applied++;
        }
        if (current !== c || phase !== 'live') return 0;
        const turn = s.stepped();
        if (current !== c || phase !== 'live') return 0;
        if (turn !== null && s.isCheckTurn(turn)) {
          if (batch) batch.checkpoint(turn);
          else s.checksum(turn, sync!.checksum());
        }
      }
      if (current !== c || phase !== 'live') return 0;
      if (count) batch?.flush();
      return count;
    } catch (error) {
      if (current === c) batch?.detach(true);
      detach(c, 'desync');
      throw error;
    }
  }

  function failedAttachment(channel: MatchChannel): void {
    if (current?.channel === channel) {
      const c = current;
      current = null;
      batch?.detach();
      c.scheduler.close();
    }
    channel.close();
    channel.session.leave();
    match.onStatus();
  }

  function abandon(pending: Attempt | null): void {
    try {
      pending?.cancel?.();
    } finally {
      pending?.stop?.();
    }
  }

  function cancelAttempt(): void {
    const pending = attempt;
    attempt = null;
    abandon(pending);
  }

  /** Wait for the unanswered batch before `channel` is attached. False if the channel cannot be used. */
  function answered(channel: MatchChannel, mine: Attempt): Promise<boolean> {
    return new Promise(resolve => {
      let waiting = true, waited = 0, last = options.now();
      const end = (usable: boolean) => {
        waiting = false;
        mine.stop = undefined;
        resolve(usable);
      };
      const poll = () => {
        if (!waiting) return;
        if (!canReconnect()) return end(false);
        if (batch!.slot === unanswered) {
          unanswered = null;
          return end(true);
        }
        const now = options.now();
        waited += Math.min(now - last, BATCH_GAP_MS);
        last = now;
        if (waited >= BATCH_WAIT_MS) {
          trusted = false;
          unanswered = null;
          return end(false);
        }
        setTimeout(poll, BATCH_POLL_MS);
      };
      mine.stop = () => end(false);
      channel.onClosed = () => end(false);
      poll();
    });
  }

  function detach(c: Connection<C>, reason: SelfDropReason | 'link', failure?: ResumeFailure): void {
    if (current !== c) return;
    // Slots taken but never sent are lost to the simulation.
    if (batch && (!batch.ready || batch.partial)) trusted = false;
    const { slot } = c.scheduler;
    const behind = !!batch && c.scheduler.phase === 'running' && match.slot !== slot;
    batch?.detach();
    current = null;
    // A departing host may have run turns that nobody else received.
    if (c.scheduler.isHost) trusted = false;
    if (reason === 'desync' || failure === 'desync' || (failure === 'history' && snapshot())) trusted = false;
    if (batch?.ready) canReconnect();
    // The batch still changes the world after this channel has gone away: its answer tells where the world stands.
    unanswered = trusted && behind ? slot : null;
    c.scheduler.close();
    c.channel.close();
    c.channel.session.leave();
    match.onEvent(failure ? { type: 'resume-failed', reason: failure } : { type: 'disconnected', reason });
    match.onStatus();
  }

  function snapshots(live: () => boolean): SnapshotProvider | undefined {
    const provider = snapshot();
    if (!provider) return undefined;
    return {
      save: () => {
        if (!trusted) throw new Error('the world is incomplete');
        return provider.save();
      },
      restore: (data, slot) => {
        const run = restoring.then(async () => {
          if (!live()) return;
          trusted = false;
          await provider.restore(data, slot);
          if (!live()) return;
          batch?.restored(slot);
          applied = slot;
          trusted = true;
        });
        restoring = run.catch(() => {});
        return run;
      },
    };
  }

  function attach(channel: MatchChannel, resume: boolean): void {
    const session = channel.session;
    const live = () => current === c;
    const scheduler = new Lockstep({
      self: session.self, host: session.host, members, now: options.now, options: options.lockstep,
      canAdvance: () => session.canAdvance(),
      mayReturn: options.mayReturn,
      authorize: (from, data) => control.authorize(from, data),
      dropCommands: (id, reason) => control.dropCommands?.(id, reason) ?? [],
      returnCommands: id => control.returnCommands?.(id) ?? [],
      get snapshot() { return snapshots(() => live() && phase === 'live'); },
    }, {
      send: (to, msg) => channel.send(to, msg),
      dropped(member, reason, gone) {
        if (!gone) session.drop(member);
        if (live()) match.onEvent({ type: 'dropped', member, reason });
      },
      returned(member) {
        session.confirmReturn(member);
        if (live()) match.onEvent({ type: 'returned', member });
      },
      dropHost: () => session.drop(session.host),
      selfDropped: reason => detach(c, reason),
      resumeFailed: reason => detach(c, 'left', reason),
      checked(member, turn, matches) {
        if (live()) match.onEvent({ type: 'checked', member, turn, matches });
      },
      status: () => {
        if (live()) match.onStatus();
      },
    });
    const c: Connection<C> = { channel, scheduler, queue: new LockstepQueue(scheduler, game), acc: 0 };
    current = c;
    if (batch?.ready) batch.bind(scheduler);
    channel.onMessage = (from, msg) => {
      if (live() && !pendingResume) scheduler.receive(from, msg as LockstepMsg);
    };
    channel.onMember = (id, joined) => {
      if (live() && !joined && id !== scheduler.host) scheduler.memberLost(id);
    };
    channel.onHost = id => {
      if (!live() || id === scheduler.host) return;
      if (pendingResume) return detach(c, 'left', 'host-changed');
      scheduler.hostChanged(id);
      if (live()) match.onEvent({ type: 'host', member: id });
    };
    channel.onClosed = reason => detach(c, reason);
    if (resume && !pendingResume) requestResume(c);
  }

  function requestResume(c: Connection<C>): void {
    const { scheduler } = c;
    const live = () => current === c;
    const from = trusted ? 'retained' : 'snapshot';
    scheduler.resume(trusted ? match.slot : undefined);
    if (live()) match.onEvent({ type: 'connected', from });
    if (live()) match.onStatus();
  }

  try {
    attach(first, !!options.resume);
  } catch (error) {
    failedAttachment(first);
    throw error;
  }
  return { match, ready, advance, take: () => batch?.take() ?? null };
}

type Lifecycle<C> = ReturnType<typeof createMatch<C>>['match'];

export type Match<C> = Omit<Lifecycle<C>, 'accMs' | 'retained'> & {
  ready(): void;
  /** Step the world every frame. An error disconnects this peer as diverged and propagates to the caller. */
  frame(elapsedMs: number): void;
};

export type AsyncMatch<C> = Lifecycle<C> & {
  /** Supply the match itself as the command source. Only the simulation calls take, once inside each step. */
  take(): C[] | null;
  /** Call once the simulation is ready. Starts recovery instead of ordinary loading when resume is set. */
  ready(simulation: MatchSimulation): void;
  /**
   * Poll even when busy. Returns slots submitted, not necessarily executed. Simulation errors disconnect and throw.
   * After a terminal error start a fresh simulation and match with resume: true. reconnect() returns false.
   */
  frame(elapsedMs: number): number;
};
