/**
 * One peer's way back into a resumable match across every connection it needs. `resumeMatch` makes a single attempt and
 * a scheduler brings the world up to date over a single connection. This decides what follows each of them: when to try
 * again, from which state, and when to stop. It only ever holds one connection and never touches game state. The host
 * alone gives a seat back, so a connection counts as a success only once the game reports `returned`.
 */
import { ResumeError } from './match.js';
import type { ResumeReason, ResumeTicket } from './protocol.js';
import type { RoomSession } from './room.js';

/** Continue the world this peer kept, or rebuild it from the match's current state. */
export type RecoverySource = 'retained' | 'snapshot';

/**
 * - `idle`: no match to return to
 * - `active`: the seat is this peer's
 * - `waiting`: the next attempt starts in `retryInMs`
 * - `connecting`: an attempt is opening a session
 * - `restoring`: connected, not yet verified by the host
 * - `failed`: given up. `resume` or `track` starts over
 */
export type RecoveryStage = 'idle' | 'active' | 'waiting' | 'connecting' | 'restoring' | 'failed';

/**
 * `expired`, `version` and `game` come from the attempt (`ResumeReason`). `exhausted`: `maxFailures` reached.
 * `unrecoverable`: the state could not be restored and no other source is left. `error`: a callback threw or `open`
 * failed with something else than a `ResumeError`.
 */
export type RecoveryFailure = 'expired' | 'version' | 'game' | 'exhausted' | 'unrecoverable' | 'error';

export interface Loss {
  /** The local world can still be continued. Default false. */
  retained?: boolean;
  /** The same recovery may work on another connection. False when the state itself was refused. Default true. */
  transient?: boolean;
}

export interface RecoveryOptions {
  /** One attempt with fresh dependencies: `resumeMatch(browserRoomDeps(config), ticket, signal)`. */
  open(ticket: ResumeTicket, signal: AbortSignal): Promise<RoomSession>;
  /**
   * Take over a new session: open its channels before awaiting anything, then restore from `source`. Resolving says
   * nothing about the seat. Resolve false if `source` cannot be used. A throw ends the recovery. Once the session was
   * verified, lost or replaced, neither has an effect.
   */
  attach(session: RoomSession, source: RecoverySource): boolean | void | Promise<boolean | void>;
  /**
   * Given up for good. Called once, after the last session is closed. Not called for `cancel` or `finish`, nor when
   * `onStatus` already moved on from the `failed` stage.
   */
  failed(reason: RecoveryFailure, error?: unknown): void;
  /** The game can rebuild its world from the match. Without it only a retained world can return. Default true. */
  snapshot?: boolean;
  /** Wait before the second attempt (ms), doubled after each further failure. Default 500. */
  retryMs?: number;
  /** Longest wait between attempts (ms). Default 15000. */
  maxRetryMs?: number;
  /** Shortest time from a connection to the attempt after it (ms), so an unstable one is not reopened in a loop. Default 1000. */
  minGapMs?: number;
  /** Give up after this many failures in a row without a return. Default Infinity. */
  maxFailures?: number;
}

const FINAL: readonly ResumeReason[] = ['expired', 'version', 'game'];

export class MatchRecovery {
  /** Read `stage` again on every call. May run synchronously. */
  onStatus = (): void => {};

  private current: RecoveryStage = 'idle';
  private from: RecoverySource = 'snapshot';
  private count = 0;
  private last: ResumeReason | null = null;
  private ticket: ResumeTicket | null = null;
  private session: RoomSession | null = null;
  /** Identifies the attempt whose results still count. */
  private round: AbortController | null = null;
  /** Changes whenever the match is replaced or forgotten: a callback can do either while a call is under way. */
  private epoch = 0;
  private timer?: ReturnType<typeof setTimeout>;
  private dueAt = 0;
  /** When this recovery last connected. */
  private openedAt = -Infinity;
  private readonly retryMs: number;
  private readonly maxRetryMs: number;
  private readonly minGapMs: number;
  private readonly maxFailures: number;

  constructor(private readonly options: RecoveryOptions) {
    const { retryMs = 500, maxRetryMs = 15_000, minGapMs = 1000, maxFailures = Infinity } = options;
    if (!Number.isFinite(retryMs) || retryMs <= 0) throw new RangeError('retryMs must be finite and positive');
    if (!Number.isFinite(maxRetryMs) || maxRetryMs < retryMs) throw new RangeError('maxRetryMs must be finite and at least retryMs');
    if (!Number.isFinite(minGapMs) || minGapMs < 0) throw new RangeError('minGapMs must be finite and not negative');
    if (maxFailures !== Infinity && (!Number.isSafeInteger(maxFailures) || maxFailures < 1)) {
      throw new RangeError('maxFailures must be a positive integer or Infinity');
    }
    this.retryMs = retryMs;
    this.maxRetryMs = maxRetryMs;
    this.minGapMs = minGapMs;
    this.maxFailures = maxFailures;
  }

  get stage(): RecoveryStage { return this.current; }
  /** What the current or next attempt restores from. */
  get source(): RecoverySource { return this.from; }
  /** Failures in a row since this peer last held its seat. */
  get failures(): number { return this.count; }
  /** Why the latest attempt could not connect. Null after a connection. */
  get reason(): ResumeReason | null { return this.last; }
  /** Time until the next attempt (ms). 0 unless `waiting`. */
  get retryInMs(): number { return this.current === 'waiting' ? Math.max(0, this.dueAt - performance.now()) : 0; }

  /**
   * This peer plays a match on `session` and holds `ticket` for it. Ends an earlier recovery and closes the session it
   * opened, but not one whose seat this peer already held.
   */
  track(session: RoomSession, ticket: ResumeTicket): void {
    const opened = this.current === 'restoring' ? this.session : null;
    const { round } = this;
    this.round = null;
    this.reset();
    const { epoch } = this;
    this.session = session;
    this.ticket = ticket;
    this.current = 'active';
    // Both can call back into this object, so the new match has to be in place
    round?.abort();
    if (opened !== this.session) opened?.leave();
    if (epoch === this.epoch) this.onStatus();
  }

  /** Return to a match without a local world, as after a page refresh. False while a match is tracked or recovering. */
  resume(ticket: ResumeTicket): boolean {
    if (this.ticket) return false;
    if (this.options.snapshot === false) throw new Error('resume requires snapshot support');
    this.reset();
    this.ticket = ticket;
    this.from = 'snapshot';
    this.connect();
    return true;
  }

  /**
   * `session` no longer serves the match: its connection ended or the state it restored was refused. Closes it and
   * tries again. Repeated reports and those about an older session are ignored and return false.
   *
   * A retained world gets one connection. If that ends before the return, the next attempt uses a snapshot, when
   * available. Failing to connect at all does not use up the retained world.
   */
  lost(session: RoomSession, { retained = false, transient = true }: Loss = {}): boolean {
    if (!this.session || session !== this.session) return false;
    const { epoch } = this;
    const held = this.current === 'active';
    const spent = !held && this.from === 'retained';
    const snapshot = this.options.snapshot !== false;
    this.round = null;
    this.session = null;
    session.leave();
    // Closing the session can make the game give up or start another match
    if (epoch !== this.epoch) return true;
    let next: RecoverySource | null;
    if (held) next = retained ? 'retained' : snapshot ? 'snapshot' : null;
    else if (spent) next = snapshot ? 'snapshot' : retained && transient ? 'retained' : null;
    else next = transient ? 'snapshot' : null;
    if (!next) {
      this.fail('unrecoverable');
      return true;
    }
    this.from = next;
    if (held) this.schedule(0);
    else this.again();
    return true;
  }

  /**
   * The host verified this peer on `session` and gave its seat back. Report it from the scheduler's ordered return,
   * never from a mere connection. True the first time for each session.
   */
  returned(session: RoomSession): boolean {
    if (!this.session || session !== this.session || this.current !== 'restoring') return false;
    this.round = null;
    this.count = 0;
    this.set('active');
    return true;
  }

  /** Start the next attempt now, for example when the browser is online again. False unless `waiting`. */
  retry(): boolean {
    if (this.current !== 'waiting') return false;
    this.connect();
    return true;
  }

  /**
   * The match is over for this peer: stop recovering and forget the ticket. A connected session, even one still
   * restoring, stays open and is the caller's to close.
   */
  finish(): void {
    if (this.reset() && !this.ticket) this.set('idle');
  }

  /**
   * Leave the match: like `finish`, and close its session too, whether tracked or recovered. One that is still being
   * opened is closed on arrival.
   */
  cancel(): void {
    const { session } = this;
    const changed = this.reset();
    const { epoch } = this;
    session?.leave();
    if (changed && epoch === this.epoch && !this.ticket) this.set('idle');
  }

  /** Forget the match. False if there was nothing to forget. */
  private reset(): boolean {
    const had = this.current !== 'idle';
    this.epoch++;
    const { round } = this;
    clearTimeout(this.timer);
    this.round = this.session = this.ticket = this.last = null;
    this.count = 0;
    this.openedAt = -Infinity;
    this.current = 'idle';
    round?.abort();
    return had;
  }

  private set(stage: RecoveryStage): void {
    this.current = stage;
    this.onStatus();
  }

  private fail(reason: RecoveryFailure, error?: unknown): void {
    this.reset();
    const { epoch } = this;
    if (this.ticket) return;
    this.set('failed');
    if (epoch === this.epoch) this.options.failed(reason, error);
  }

  /** Count a failure and wait, or give up. */
  private again(error?: unknown): void {
    if (++this.count >= this.maxFailures) return this.fail('exhausted', error);
    this.schedule(Math.min(this.maxRetryMs, this.retryMs * 2 ** (this.count - 1)));
  }

  private schedule(delay: number): void {
    const now = performance.now();
    const wait = Math.max(delay, this.openedAt + this.minGapMs - now);
    if (wait <= 0) return this.connect();
    this.dueAt = now + wait;
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.connect(), wait);
    this.set('waiting');
  }

  private connect(): void {
    clearTimeout(this.timer);
    void this.attempt(this.ticket!, (this.round = new AbortController()));
  }

  private async attempt(ticket: ResumeTicket, round: AbortController): Promise<void> {
    const stale = () => this.round !== round;
    this.set('connecting');
    if (stale()) return;
    let session: RoomSession;
    try {
      session = await this.options.open(ticket, round.signal);
    } catch (error) {
      if (stale()) return;
      this.round = null;
      if (!(error instanceof ResumeError) || error.reason === 'cancelled') return this.fail('error', error);
      if (FINAL.includes(error.reason)) return this.fail(error.reason as RecoveryFailure, error);
      this.last = error.reason;
      return this.again(error);
    }
    if (stale()) return session.leave();
    this.session = session;
    this.openedAt = performance.now();
    this.last = null;
    this.set('restoring');
    if (stale()) return;
    try {
      const usable = await this.options.attach(session, this.from);
      if (usable === false && !stale() && this.current === 'restoring') this.lost(session, { transient: false });
    } catch (error) {
      if (stale()) return;
      const { epoch } = this;
      this.round = this.session = null;
      session.leave();
      if (epoch === this.epoch) this.fail('error', error);
    }
  }
}
