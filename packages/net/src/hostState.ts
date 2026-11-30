/**
 * Host-authoritative state sync over one channel.
 *
 * The host holds the whole state `S`. Members send requests `R`; the host applies
 * `reduce(state, from, req)` and broadcasts the whole new state. Members apply only the host's broadcasts:
 * their own changes take effect when the broadcast comes back.
 *
 * Host migration: when the room session elects a new host, the new host adopts the last state it received,
 * reconciles it with the current member list and broadcasts it; the other members ask the new host for a fresh
 * copy.
 *
 * Requests are applied at most once and survive a host migration: each member numbers its requests, the host
 * records the last number it handled from each member and broadcasts those numbers with the state, so they
 * travel to the next host with it. A member keeps its requests until a broadcast (or an `ack` for a rejected
 * request) shows them handled; after a host change it holds new requests until the new host's first broadcast,
 * then sends every request still unhandled, in order. The new host skips numbers it has already handled. If you
 * become host yourself, your own unhandled requests are applied on top of the adopted state.
 *
 * The host can also change the state directly with `set` / `update` (still broadcast whole). A `reconcile` hook
 * that returns `null` keeps a new host from broadcasting when it takes over (for example while a match runs).
 *
 * Every hook must be a pure function of its arguments with no side effects: a hook can run on any peer that is
 * or becomes host, and the same transition can be computed again after a host change.
 *
 * Each member's instance lives as long as the room session; do not replace it midway (start over with `resync()`,
 * or `set()` / `update()` on the host). Request numbers and the handled numbers (`acks`) exist only in the
 * instance: a new one would number from 1 again, so the host would skip its requests as already handled, and a
 * new host instance would forget which requests it handled.
 */
import type { Channel } from './channels.js';
import type { MemberInfo } from './room.js';

/**
 * The game's rules for the shared state. Every hook must be a pure function without side effects (no sending,
 * no UI, no timers, no mutation of its arguments): hooks run only on whoever is host at the time, and after a host
 * change the new host computes transitions again from the last state it received. React to changes in
 * `onChange` instead.
 */
export interface HostStateHooks<S, R> {
  /** The state a host starts from: when the session is created by this peer, or when it becomes host without having received any state. */
  initial(): S;
  /**
   * Apply a request from member `from` (the host's own requests have `from === session.host`). Return the new
   * state, the same state for no change, or `null` to reject. Requests come from other peers: validate them.
   * Do not mutate `state`.
   */
  reduce(state: S, from: number, req: R): S | null;
  /** Host: a member joined. Defaults to no change. */
  memberJoined?(state: S, id: number): S;
  /** Host: a member left. Defaults to no change. */
  memberLeft?(state: S, id: number): S;
  /**
   * Host: align the state with the current member list, after this peer became host (members may have joined
   * or left while the host was changing) and on `resync()`. Defaults to no change.
   *
   * After a host change the new host broadcasts the result. Return `null` to keep the adopted state as it is and
   * not broadcast (for example while a match runs and the room state must stay quiet); members then keep holding
   * their requests until the host's next broadcast (any change, or `resync()`). Own unhandled requests that change
   * the state are still applied and broadcast. On `resync()` and when the host creates the state, `null` means no
   * change and the state is broadcast anyway.
   */
  reconcile?(state: S, members: ReadonlyMap<number, MemberInfo>): S | null;
  /** Validate a broadcast; anything that fails is ignored (do not trust peers). */
  isState(value: unknown): value is S;
}

/** Requests a member keeps while waiting for the host to handle them; beyond this the oldest is dropped. */
export const MAX_PENDING_REQUESTS = 64;

/** Messages on the state channel. */
type Wire =
  /** Member → host: request number `n`. */
  | { t: 'req'; n: number; r: unknown }
  /** Host → member: request `n` was rejected (handled without a state change). */
  | { t: 'ack'; n: number }
  /** Host → members: the whole state and the last request number handled per member. */
  | { t: 'state'; s: unknown; a: [number, number][] }
  /** Member → host: send me the state. */
  | { t: 'sync' };

export class HostState<S, R> {
  /** The current state; `null` on a member until the first broadcast arrives. */
  state: S | null = null;
  /** The state changed (host commit or accepted broadcast). */
  onChange: (state: S) => void = () => {};

  /** Last request number handled per member, as of the current state. */
  private acks = new Map<number, number>();
  /** Member: requests sent (or held) and not yet handled. */
  private pending: { n: number; r: R }[] = [];
  private seq = 0;
  /** Member: hold requests until the current host's first broadcast. */
  private awaiting: boolean;

  /** Takes over the channel's callbacks: give HostState a channel of its own. */
  constructor(
    readonly channel: Channel,
    private readonly hooks: HostStateHooks<S, R>,
  ) {
    channel.onMessage = (from, msg) => this.receive(from, msg);
    channel.onMember = (id, joined) => this.member(id, joined);
    channel.onHost = id => this.hostChanged(id);
    this.awaiting = !this.isHost;
    if (this.isHost) this.takeOver(hooks.initial(), true);
    else this.send(channel.session.host, { t: 'sync' });
  }

  get isHost(): boolean {
    return this.channel.session.self === this.channel.session.host;
  }

  /** Ask for a change. The host applies it at once; a member sends it to the host and sees it when the broadcast returns. */
  request(req: R): void {
    const n = ++this.seq;
    if (this.isHost) {
      this.acks.set(this.channel.session.self, n);
      if (this.state === null) return;
      const next = this.hooks.reduce(this.state, this.channel.session.self, req);
      if (next !== null && next !== this.state) this.commit(next);
      return;
    }
    this.pending.push({ n, r: req });
    if (this.pending.length > MAX_PENDING_REQUESTS) this.pending.shift();
    if (!this.awaiting) this.send(this.channel.session.host, { t: 'req', n, r: req });
  }

  /**
   * Host only: replace the state and broadcast it whole (no request involved, for example a timer or a decision
   * the host makes by itself). Setting the current state object again does nothing. Throws on a member.
   */
  set(state: S): void {
    this.hostOnly('set');
    if (state !== this.state) this.commit(state);
  }

  /**
   * Host only: compute the next state from the current one and broadcast it whole. `fn` returns the new state,
   * the same state for no change, or `null` for no change; it must not mutate the state. Throws on a member.
   */
  update(fn: (state: S) => S | null): void {
    this.hostOnly('update');
    if (this.state === null) return;
    const next = fn(this.state);
    if (next !== null && next !== this.state) this.commit(next);
  }

  private hostOnly(what: string): void {
    if (!this.isHost) throw new Error(`HostState.${what}: only the host can change the state directly`);
  }

  /**
   * Host: reconcile the state with the current members and broadcast it to everybody (for example after the
   * session went back to the room from a match). Member: ask the host for a fresh copy.
   */
  resync(): void {
    if (this.isHost) {
      this.takeOver(this.state ?? this.hooks.initial(), true);
    } else {
      this.awaiting = true;
      this.send(this.channel.session.host, { t: 'sync' });
    }
  }

  private send(to: number | 'all', msg: Wire): void {
    this.channel.send(to, msg);
  }

  /** Host: commit a new state and broadcast it with the handled request numbers. */
  private commit(next: S, always = false): void {
    const changed = next !== this.state;
    this.state = next;
    this.send('all', this.stateMsg(next));
    if (changed || always) this.onChange(next);
  }

  private stateMsg(s: S): Wire {
    return { t: 'state', s, a: [...this.acks] };
  }

  /**
   * Became host (or resync, or created the state): reconcile, apply own unhandled requests, broadcast. Without
   * `always`, a `reconcile` returning `null` with no own request changing the state adopts the state silently.
   */
  private takeOver(base: S, always: boolean): void {
    const { self, members } = this.channel.session;
    const reconciled = this.hooks.reconcile ? this.hooks.reconcile(base, members) : base;
    let s = reconciled ?? base;
    for (const id of [...this.acks.keys()]) if (!members.has(id)) this.acks.delete(id);
    const done = this.acks.get(self) ?? 0;
    for (const p of this.pending) {
      if (p.n <= done) continue;
      const next = this.hooks.reduce(s, self, p.r);
      if (next !== null) s = next;
      this.acks.set(self, p.n);
    }
    this.pending = [];
    this.awaiting = false;
    if (reconciled === null && !always && s === base) {
      const prev = this.state;
      this.state = s;
      if (prev !== s) this.onChange(s);
      return;
    }
    this.commit(s, true);
  }

  private receive(from: number, msg: unknown): void {
    if (typeof msg !== 'object' || msg === null) return;
    const m = msg as Wire;
    const session = this.channel.session;
    const fromHost = from === session.host;
    switch (m.t) {
      case 'req': {
        // Only the host handles requests. A member sends to a new host only after its first broadcast, so a
        // request reaching a non-host was meant for a host that is gone from here; the sender resends it later
        if (!this.isHost || this.state === null || !Number.isSafeInteger(m.n)) return;
        if (m.n <= (this.acks.get(from) ?? 0)) return;
        this.acks.set(from, m.n);
        const next = this.hooks.reduce(this.state, from, m.r as R);
        if (next !== null && next !== this.state) this.commit(next);
        else this.send(from, { t: 'ack', n: m.n });
        return;
      }
      case 'ack':
        if (fromHost && !this.isHost && Number.isSafeInteger(m.n)) this.prune(m.n);
        return;
      case 'state':
        if (!fromHost || this.isHost || !this.hooks.isState(m.s)) return;
        this.state = m.s;
        this.acks = readAcks(m.a);
        this.prune(this.acks.get(session.self) ?? 0);
        if (this.awaiting) {
          this.awaiting = false;
          for (const p of this.pending) this.send(session.host, { t: 'req', n: p.n, r: p.r });
        }
        this.onChange(m.s);
        return;
      case 'sync':
        if (this.isHost && this.state !== null) this.send(from, this.stateMsg(this.state));
        return;
    }
  }

  /** Member: drop requests the host has handled. */
  private prune(handled: number): void {
    if (this.pending.length && this.pending[0].n <= handled) this.pending = this.pending.filter(p => p.n > handled);
  }

  private member(id: number, joined: boolean): void {
    if (!joined) this.acks.delete(id);
    // A departing host is handled by hostChanged; members do not touch the state
    if (!this.isHost || this.state === null) return;
    const hook = joined ? this.hooks.memberJoined : this.hooks.memberLeft;
    if (!hook) return;
    const next = hook.call(this.hooks, this.state, id);
    if (next !== this.state) this.commit(next);
  }

  private hostChanged(id: number): void {
    if (id === this.channel.session.self) {
      this.takeOver(this.state ?? this.hooks.initial(), false);
      return;
    }
    this.awaiting = true;
    this.send(id, { t: 'sync' });
  }
}

function readAcks(v: unknown): Map<number, number> {
  const out = new Map<number, number>();
  if (!Array.isArray(v)) return out;
  for (const e of v) {
    if (Array.isArray(e) && Number.isSafeInteger(e[0]) && Number.isSafeInteger(e[1])) out.set(e[0], e[1]);
  }
  return out;
}
