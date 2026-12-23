/**
 * One player's part in a lockstep match, across every connection it uses. `connectMatch` wires a scheduler to a room
 * channel, steps the simulation, reports checksums and, after a lost connection, brings the same world back through a
 * replacement channel. Being connected again does not give the player its seat back: `stage` stays short of `playing`
 * until the host has compared a live checksum and announced the return in an ordered turn.
 *
 * The simulation must run synchronously in this thread. Drive the core `Lockstep` directly for a worker.
 */
import { Lockstep, catchupSlots, frameSteps, type DropReason, type LockstepMsg, type LockstepOptions, type SelfDropReason } from './lockstep.js';
import { LockstepQueue, type CommandCodec } from './queue.js';
import type { ResumeFailure, SnapshotProvider } from './recovery.js';

/** A reliable, ordered channel to the other members and the room it belongs to. A `Channel` of `@pocketrts/net` fits. */
export interface MatchChannel {
  readonly session: {
    readonly self: number;
    readonly host: number;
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

export function connectMatch<C>(first: MatchChannel, game: MatchGame<C>, options: MatchOptions) {
  const members = [...options.members];
  const canSnapshot = !!game.save && !!game.restore;
  let current: Connection<C> | null = null;
  let attempt: { cancel?(): void } | null = null;
  let phase: 'live' | 'over' | 'closed' = 'live';
  /** Slots the world has actually executed: the exact point a snapshot or a retained resume describes. */
  let applied = 0;
  /** False while the world cannot be continued from `applied`: diverged, half stepped or half restored. */
  let trusted = !options.resume;
  /** Restores run one at a time, so one that outlives its connection cannot overwrite the next one's world. */
  let restoring: Promise<void> = Promise.resolve();

  const match = {
    /** Read `stage` again on every call. May run synchronously. */
    onStatus: () => {},
    onEvent: (_event: MatchEvent) => {},

    get stage(): MatchStage {
      if (phase !== 'live') return phase;
      if (attempt) return 'connecting';
      if (!current) return 'offline';
      const s = current.scheduler;
      if (!s.recovering) return s.phase === 'loading' ? 'loading' : 'playing';
      if (s.phase === 'loading') return 'restoring';
      // The host's live roster excludes this peer until its return is ordered. Before that marker the history is incomplete.
      return s.members.has(s.self) || s.available() > catchupSlots(s.options) ? 'catching-up' : 'verifying';
    },
    /** A channel is attached. Says nothing about who controls the seat. */
    get connected(): boolean { return !!current; },
    /** Next slot of the local world, kept while offline. */
    get slot(): number { return applied; },
    /** The current connection's scheduler, for waiting lists and other details. Null while offline. */
    get scheduler(): Lockstep | null { return current?.scheduler ?? null; },

    ready(): void { current?.scheduler.ready(); },

    /**
     * Call every frame, and on a timer while no frames run. Steps the world as far as the received turns allow. An
     * error thrown by `step` disconnects this peer as diverged and is passed on.
     */
    frame(elapsedMs: number): void {
      const c = current;
      if (!c) return;
      c.scheduler.update();
      if (current !== c) return;
      const o = c.scheduler.options;
      const { steps, acc } = frameSteps(c.acc + elapsedMs, o.turnMs / o.turnTicks, c.scheduler.available(), o);
      c.acc = acc;
      for (let i = 0; i < steps && current === c; i++) {
        const commands = c.queue.take();
        if (!commands) break;
        try {
          game.step(commands);
        } catch (error) {
          // The world is half stepped and can only be replaced
          detach(c, 'desync');
          throw error;
        }
        applied++;
        const turn = c.scheduler.stepped();
        if (turn !== null && c.scheduler.isCheckTurn(turn)) c.scheduler.checksum(turn, game.checksum());
      }
    },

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
     */
    async reconnect(open: () => Promise<MatchChannel>, cancel?: () => void): Promise<boolean> {
      if (phase !== 'live' || current) return false;
      const mine = { cancel };
      const older = attempt;
      attempt = mine;
      let channel: MatchChannel;
      try {
        older?.cancel?.();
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
      if (attempt !== mine) {
        channel.close();
        channel.session.leave();
        return false;
      }
      attempt = null;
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
      phase = 'over';
      cancelAttempt();
      current?.scheduler.finish();
      match.onStatus();
    },

    /** Stop for good and close the channel. The room session stays open, for example to go back to its lobby. */
    dispose(): void {
      if (phase === 'closed') return;
      phase = 'closed';
      cancelAttempt();
      const c = current;
      current = null;
      c?.scheduler.close();
      c?.channel.close();
      match.onStatus();
    },
  };

  function failedAttachment(channel: MatchChannel): void {
    if (current?.channel === channel) {
      const c = current;
      current = null;
      c.scheduler.close();
    }
    channel.close();
    channel.session.leave();
    match.onStatus();
  }

  function cancelAttempt(): void {
    const pending = attempt;
    attempt = null;
    pending?.cancel?.();
  }

  function detach(c: Connection<C>, reason: SelfDropReason | 'link', failure?: ResumeFailure): void {
    if (current !== c) return;
    current = null;
    // A departing host may have run turns that nobody else received.
    if (c.scheduler.isHost) trusted = false;
    if (reason === 'desync' || failure === 'desync' || (failure === 'history' && canSnapshot)) trusted = false;
    c.scheduler.close();
    c.channel.close();
    c.channel.session.leave();
    match.onEvent(failure ? { type: 'resume-failed', reason: failure } : { type: 'disconnected', reason });
    match.onStatus();
  }

  function snapshots(live: () => boolean): SnapshotProvider | undefined {
    if (!canSnapshot) return undefined;
    return {
      save: () => {
        if (!trusted) throw new Error('the world is incomplete');
        return { slot: applied, data: game.save!() };
      },
      restore: (data, slot) => {
        const run = restoring.then(async () => {
          if (!live()) return;
          trusted = false;
          await game.restore!(data);
          if (!live()) return;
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
      authorize(from, data) {
        const command = game.decode(data);
        return command !== null && game.authorize(from, command);
      },
      dropCommands: (id, reason) => (game.takeover?.(id, reason) ?? []).map(x => game.encode(x)),
      returnCommands: id => (game.handback?.(id) ?? []).map(x => game.encode(x)),
      snapshot: snapshots(() => live()),
    }, {
      send: (to, msg) => channel.send(to, msg),
      dropped(member, reason) {
        session.drop(member);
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
    channel.onMessage = (from, msg) => scheduler.receive(from, msg as LockstepMsg);
    channel.onMember = (id, joined) => {
      if (!joined && id !== scheduler.host) scheduler.memberLost(id);
    };
    channel.onHost = id => {
      scheduler.hostChanged(id);
      if (live()) match.onEvent({ type: 'host', member: id });
    };
    channel.onClosed = reason => detach(c, reason);
    if (!resume) return;
    const from = trusted ? 'retained' : 'snapshot';
    scheduler.resume(trusted ? applied : undefined);
    if (live()) match.onEvent({ type: 'connected', from });
    if (live()) match.onStatus();
  }

  attach(first, !!options.resume);
  return match;
}

export type Match<C> = ReturnType<typeof connectMatch<C>>;
