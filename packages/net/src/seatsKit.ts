import type { Channel } from './channels.js';
import { HostState } from './hostState.js';
import type { Lobby } from './seats.js';

/** A game whose whole match state the host owns and broadcasts. `S` is plain JSON and never mutated in place. */
export interface SeatGame<S, A> {
  initial: S;
  /** Validate a broadcast. */
  isData(value: unknown): value is S;
  /** Host: apply a seated member's action. Pure. Return null to refuse it. */
  reduce(data: S, member: number, action: A): S | null;
  /** Rebuild the local game from accepted data. Runs on every peer and may run again for the same data. */
  apply(data: S): void;
  /** Integer digest of the game as rebuilt locally, not of the data it was built from. */
  checksum(): number;
}

export interface SeatOptions {
  /** Host policy for giving a seat back. Supply the same policy to every potential host. Default allows everyone. */
  mayReturn?(member: number): boolean;
}

export interface SeatState<S> {
  revision: number;
  data: S;
  /** Roster members without control of their seat: gone, or back but not verified yet. */
  away: number[];
  /** Those of `away` the host is connected to again. */
  connected: number[];
}

/** `verifying`: connected, but without control of the seat. */
export type SeatStatus = 'active' | 'offline' | 'verifying';

/** `mismatch`: the rebuilt game differs. `denied`: refused by `mayReturn`. `unavailable`: the host lacks authority now. */
export type ReturnRefusal = 'mismatch' | 'denied' | 'unavailable';

export type SeatEvent =
  | { type: 'away' | 'returned'; member: number }
  /** Host only: the outcome of comparing a returning member's digest. */
  | { type: 'checked'; member: number; revision: number; matches: boolean }
  /** This peer did not get its seat back. Call `retry()` for another try. */
  | { type: 'refused'; reason: ReturnRefusal };

/** Digests kept for comparison while broadcasts and claims cross on the way. */
const KEEP_REVISIONS = 64;

type Wire = { t: 'claim'; revision: number; sum: number } | { t: 'refused'; reason: ReturnRefusal | 'stale' };

/**
 * Host-authoritative match state with stand-ins and verified returns, for games that do not run in lockstep. Open one
 * dedicated channel per connection, on the original session and on every one from `resumeMatch`, always with the
 * playing setup the match started from. A member that disconnects is listed as `away` and the game may play for it.
 * A member that is connected again claims its seat with a digest of the game it rebuilt, and controls it only once
 * the host has compared that digest. The host then confirms the return with the session.
 */
export function connectSeats<S, A, L = unknown, D = never>(channel: Channel, setup: Lobby<L, D>, game: SeatGame<S, A>,
  options: SeatOptions = {}) {
  if (setup.phase !== 'playing') throw new Error('connectSeats requires a playing lobby');
  const session = channel.session;
  const seated = new Set(setup.seats.flatMap(s => (s.kind === 'human' ? [s.member] : [])));
  const roster = new Set([...seated, ...setup.spectators]);
  const digests = new Map<number, number>();
  let away: readonly number[] | null = null;
  /** Claim the seat with the next state. */
  let claim = true;
  /** Claimed from the current host, which has not answered. */
  let claimed = false;

  const leave = (s: SeatState<S>, ids: number[]): SeatState<S> => {
    const gone = ids.filter(id => roster.has(id) && !s.away.includes(id));
    return gone.length ? { ...s, revision: s.revision + 1, away: [...s.away, ...gone] } : s;
  };
  /** Host: bring `connected` in line with the links it has. */
  const relink = (s: SeatState<S>): SeatState<S> => {
    const connected = s.away.filter(id => session.members.has(id));
    return connected.join() === s.connected.join() ? s : { ...s, revision: s.revision + 1, connected };
  };
  const missing = () => [...roster].filter(id => !session.members.has(id));
  const store = new HostState<SeatState<S>, A>(channel, {
    initial: () => ({ revision: 0, data: game.initial, away: missing(), connected: [] }),
    // A host has authority, so its own seat needs no check. A failing predecessor may have listed it at the last moment
    reconcile(s) {
      const own = s.away.includes(session.self);
      return relink(leave(own ? { ...s, revision: s.revision + 1, away: s.away.filter(id => id !== session.self) } : s, missing()));
    },
    memberLeft: (s, id) => relink(leave(s, [id])),
    // Only a replacement connection joins during a match
    memberJoined: (s, id) => relink(leave(s, [id])),
    reduce(s, from, action) {
      if (!session.canAdvance() || !seated.has(from) || s.away.includes(from)) return null;
      const data = game.reduce(s.data, from, action);
      return data === null || data === s.data ? null : { ...s, revision: s.revision + 1, data };
    },
    isState(value): value is SeatState<S> {
      const s = value as SeatState<S> | null;
      return !!s && typeof s === 'object' && Number.isSafeInteger(s.revision) && s.revision >= 0 && Array.isArray(s.away) &&
        new Set(s.away).size === s.away.length && s.away.every(id => roster.has(id)) &&
        Array.isArray(s.connected) && s.connected.every(id => s.away.includes(id)) && game.isData(s.data);
    },
  });

  const seats = {
    /** Null on a member until the first broadcast. */
    get state(): SeatState<S> | null { return store.state; },
    get isHost(): boolean { return store.isHost; },
    onChange: (_state: SeatState<S>) => {},
    onEvent: (_event: SeatEvent) => {},
    status(member: number): SeatStatus {
      const s = store.state;
      if (member === session.self) return !session.members.has(member) ? 'offline' : !s || s.away.includes(member) ? 'verifying' : 'active';
      // Only the host knows who is back: a member may keep a dead link to another one listed
      if (s?.away.includes(member)) return s.connected.includes(member) ? 'verifying' : 'offline';
      return !session.members.has(member) ? 'offline' : s ? 'active' : 'verifying';
    },
    /** This peer controls its seat and the match has an authority. */
    get canAct(): boolean {
      return !channel.closed && seated.has(session.self) && seats.status(session.self) === 'active' && session.canAdvance();
    },
    /** Act on the own seat. False without control. The host may still refuse the action. */
    request(action: A): boolean {
      if (!seats.canAct) return false;
      store.request(action);
      return true;
    },
    /** Host: advance the game, playing for the seats in `away`. False on a member or without authority. */
    update(next: (data: S, away: readonly number[]) => S | null): boolean {
      if (channel.closed || !store.isHost || !session.canAdvance()) return false;
      store.update(s => {
        const data = next(s.data, s.away);
        return data === null || data === s.data ? null : { ...s, revision: s.revision + 1, data };
      });
      return true;
    },
    /** After a refusal: fetch the state again, rebuild the game and claim the seat once more. */
    retry(): void {
      if (channel.closed || store.isHost || claimed) return;
      claim = true;
      store.resync();
    },
    /** Close the channel. The session stays open. */
    dispose(): void { channel.close(); },
  };

  function changed(s: SeatState<S>): void {
    game.apply(s.data);
    const sum = game.checksum();
    digests.set(s.revision, sum);
    for (const n of digests.keys()) if (n <= s.revision - KEEP_REVISIONS) digests.delete(n);
    const before = away;
    away = s.away;
    if (!s.away.includes(session.self)) {
      claimed = false;
      // Listed again later, the seat is claimed again
      claim = true;
    }
    else if (claim && !store.isHost) {
      claim = false;
      claimed = true;
      channel.send(session.host, { t: 'claim', revision: s.revision, sum } satisfies Wire);
    }
    if (before) {
      for (const member of s.away) {
        if (!before.includes(member)) seats.onEvent({ type: 'away', member });
      }
      for (const member of before) if (!s.away.includes(member)) seats.onEvent({ type: 'returned', member });
    }
    if (!channel.closed && store.state === s) seats.onChange(s);
  }

  function judge(from: number, m: Extract<Wire, { t: 'claim' }>): void {
    const s = store.state;
    if (!s?.away.includes(from) || !session.members.has(from)) return;
    const refuse = (reason: ReturnRefusal | 'stale') => channel.send(from, { t: 'refused', reason } satisfies Wire);
    if (!session.canAdvance()) return refuse('unavailable');
    if (options.mayReturn?.(from) === false) return refuse('denied');
    const mine = digests.get(m.revision);
    if (mine === undefined) return refuse('stale');
    const matches = mine === m.sum;
    seats.onEvent({ type: 'checked', member: from, revision: m.revision, matches });
    // The event can synchronously change eligibility, membership or the host.
    if (channel.closed || !store.isHost || !session.members.has(from) || !store.state?.away.includes(from)) return;
    if (!matches) return refuse('mismatch');
    if (!session.canAdvance()) return refuse('unavailable');
    if (options.mayReturn?.(from) === false) return refuse('denied');
    session.confirmReturn(from);
    store.update(now => ({ ...now, revision: now.revision + 1, away: now.away.filter(id => id !== from),
      connected: now.connected.filter(id => id !== from) }));
  }

  function refused(reason: ReturnRefusal | 'stale'): void {
    if (!claimed) return;
    claimed = false;
    if (reason === 'stale') seats.retry();
    else seats.onEvent({ type: 'refused', reason });
  }

  const receive = channel.onMessage, hostChanged = channel.onHost;
  channel.onMessage = (from, message) => {
    const m = message as Wire | null;
    if (m && typeof m === 'object' && m.t === 'claim') {
      if (store.isHost) judge(from, m);
    } else if (m && typeof m === 'object' && m.t === 'refused') {
      if (from === session.host) refused(m.reason);
    } else receive(from, message);
  };
  channel.onHost = id => {
    // The old host's answer will not come
    if (claimed) claim = true;
    claimed = false;
    hostChanged(id);
  };
  store.onChange = changed;
  if (store.state) changed(store.state);
  return seats;
}
