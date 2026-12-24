/**
 * Room session: members are linked pairwise (full mesh); upwards it only offers "reliable, ordered messages
 * between room members" (RoomSession).
 *
 * Joining: the joiner links to the host through the signaling service → sends hello (name, version); the host
 * checks version, capacity and state itself (it does not trust the service) → the host answers welcome (the new
 * member id, the member list, the room settings) and tells existing members `incoming` → the joiner handshakes
 * with every other member, the host relaying the handshake data over existing links (not through the service)
 * → once linked to everybody the joiner sends ready and the host announces `joined` to all. If the joiner cannot
 * link with any member the join fails and every link it opened is closed.
 * The host handles joins one at a time: while someone is handshaking, later hellos queue (two people
 * handshaking at once do not know each other, and the mesh would miss a link).
 * The joiner side of the flow lives in Joiner and is handed to Room on success.
 *
 * The host's ruling decides the member list: when a link between two members breaks they do not remove each
 * other — in the room phase they report it to the host, who removes the later joiner; in a match the game's
 * scheduler rules (`drop`).
 * Host change: when the host's link breaks, the remaining member with the smallest id becomes host; every peer
 * reaches the same conclusion independently by the same rule. In the room phase a peer whose link to that member is
 * already down waits until the others confirm it is gone (then the next id takes over) or it rules this peer out;
 * see Room.migrate. Broken links reported to the old host and not yet ruled are reported to the new host again.
 * A new host in the room phase registers the room with the signaling service again (the room code changes); in a
 * match it does not.
 */
import { MatchControl, ResumeError } from './match.js';
import type { ResumeTicket, ResumeReason, RoomState } from './protocol.js';
import { RefusedError, SignalClient, type HostOptions, type SignalReason } from './signalClient.js';
import type { Link, LinkFactory } from './transport.js';

export interface MemberInfo {
  name: string;
  /** Round-trip time in ms: 0 for yourself, -1 until measured. */
  rtt: number;
}

/**
 * Why `createRoom` / `joinRoom` failed (`JoinError.reason`):
 * - a {@link SignalReason}: refused by the service (`no-hello`, `no-room`, `full`, `playing`, `password`,
 *   `version`, `rooms`, `limits`, `text`), or `disconnected`, `timeout`, `game` (and `limits`, `text`) from the
 *   signaling client
 * - `full`, `playing`, `version` also come from the host's own check
 * - `closed`: the signaling client was closed, or a newer request replaced this one
 * - `link`: no direct link could be made with the host or a member (`JoinError.member` names the member;
 *   absent for the host before its welcome arrived) — NAT type or client isolation on the router
 * - `host-left`: the link to the host closed during the join
 * - `cancelled`: the host cancelled the join (it did not complete in time on the host's side), or the caller aborted it
 * - `join-timeout`: the whole join did not complete within {@link JOIN_MS}
 */
export type JoinReason = SignalReason | 'closed' | 'link' | 'host-left' | 'cancelled' | 'join-timeout';

/**
 * Why a session closed (`RoomSession.onClosed`):
 * - `left`: you called `leave()`
 * - `link`: you lost the room in the room phase — your links broke, the host removed you after a broken link, or
 *   after the host left, the successor you could not reach removed you or nobody answered within about 30 s
 */
export type CloseReason = 'left' | 'link';

export interface RoomSession {
  /** Your member id; ids grow in join order. */
  readonly self: number;
  /** The current host's member id. */
  readonly host: number;
  /** All members including you, ordered by id. */
  readonly members: ReadonlyMap<number, MemberInfo>;
  /**
   * The current room code: set while you are host and registered with the service; it keeps the last code while the
   * signaling connection is down and during a match, when the room is not listed.
   */
  readonly code: string | null;
  /**
   * The room's member limit, as given in `HostOptions.max` when the room was created; the same on every member and
   * after host changes. It bounds `capacity` in `setOccupancy`.
   */
  readonly max: number;
  send(to: number | 'all', msg: unknown): void;
  onMessage: (from: number, msg: unknown) => void;
  onMember: (id: number, joined: boolean) => void;
  /** The host changed. */
  onHost: (id: number) => void;
  /** You left or lost the room. Fires once. */
  onClosed: (reason: CloseReason) => void;
  /**
   * You are host and the room code changed: a new code after registering again, or `null` when the room lost its
   * code (registering again started after `backToRoom`, a re-registration was refused, or the service stopped serving
   * the game). Always the new value of `code`; it does not fire for the code `createRoom` resolves with.
   */
  onCode: (code: string | null) => void;
  /**
   * You are host and registering the room again (after a host change, `backToRoom`, or by the signaling client
   * itself after it reconnected) failed: the room is unlisted and has no code (`code` is `null`) while the session
   * keeps working. `reason` is the signaling client's reason (for example `rooms`, `timeout`, `disconnected`).
   * Registration is retried every {@link REGISTER_RETRY_MS} while you stay host in the room phase, except after
   * `game`, `limits` or `text` (your name as host is empty or too long), which cannot clear up; the event fires on
   * the first failure and again only when the reason changes. When a later attempt succeeds, `onCode` fires as usual.
   * It also fires with `game` (once, `code` turning `null`) when the service closes the signaling connection with
   * `CLOSE.game` while you are host in the room phase, registered or not.
   */
  onRegisterFailed: (reason: SignalReason) => void;
  /**
   * Start the match: the host marks the room as playing, and everybody disconnects from the signaling service
   * (the room leaves the list). Existing links are unaffected.
   */
  enterMatch(): void;
  /** Start with private signaling and a per-member bearer ticket. Failure closes this session. */
  enterResumableMatch(): Promise<ResumeTicket>;
  /** Check before ordering or consuming slots. False while awaiting an election or after losing authority. */
  canAdvance(): boolean;
  /** Host: allow this reconnected peer to succeed the host once its state has been verified. */
  confirmReturn(id: number): void;
  /**
   * Back to the room after a match: hand the session a new signaling client (the old one was closed by
   * `enterMatch`). The host registers the room with it (the code changes); other members keep it in case they
   * take over as host.
   */
  backToRoom(signal: SignalClient): void;
  /**
   * Host: report how many places are taken and how many are offered. The room list shows `capacity` as the
   * maximum, and the room counts as full when `players >= capacity`: the service refuses joins with `full`, and
   * so does the host's own join check. Without it the member count is reported against the `max` given when
   * hosting. Both must be integers with `1 <= players <= capacity <= max` (`max` as given when hosting);
   * anything else throws a `RangeError` and nothing is reported.
   */
  setOccupancy(players: number, capacity: number): void;
  /**
   * Close the link to a member and remove it from the member list (in a match by the host's ruling, or when the
   * host is judged gone); removing the host migrates. In a match, a broken link between members does not remove
   * anybody by itself (the host rules); a broken link to the host migrates as usual.
   */
  drop(id: number): void;
  /**
   * Override the heartbeat timeout (ms); `null` restores the default. For example while a game freezes the page
   * for a few seconds to build its world.
   */
  setLinkTimeout(ms: number | null): void;
  leave(): void;
}

export interface RoomDeps {
  /**
   * The signaling client, owned by the session from now on: the session closes it when the room is left or the
   * match starts (the room goes with the connection); create a new one to use it again.
   */
  signal: SignalClient;
  links: LinkFactory;
  version: string;
}

/** Maximum encoded bytes of one message; exceeding it is a caller error (throws). */
export const MAX_MSG_BYTES = 64 * 1024;
/** Time limit for the handshake with one member. */
export const HANDSHAKE_MS = 15_000;
/** After a registration fails for a reason that can clear up, retry after this long. */
export const REGISTER_RETRY_MS = 5000;
/** Time limit for the whole join on the joiner's side (link to host, handshake with every member, announcement). */
export const JOIN_MS = HANDSHAKE_MS * 3;
/** Heartbeat interval; this many missed heartbeats in a row count as a lost link. */
export const PING_MS = 1000;
export const PING_MISSES = 5;
/**
 * In a match the heartbeat timeout is relaxed to this many: starting a match can freeze a page for seconds, longer on
 * phones. `@pocketrts/lockstep` assumes this timeout is at least its `silentMs` (10 s by default) when it decides that a
 * frozen peer may have been dropped (docs/product/netplay-lockstep.md, "Leaving after a freeze").
 */
export const PLAY_PING_MISSES = 10;
/**
 * While waiting on an unreachable successor (see Room.migrate), ask the other members again this often whether it is
 * gone: a host that took over meanwhile answers the question, also one running an earlier version of this package.
 */
const AWAIT_ASK_MS = PING_MS * PING_MISSES;
/**
 * Asks without an answer after which a waiting member gives up and leaves with `link` (about 30 s), so a stall nobody
 * resolves cannot keep it waiting forever.
 */
const AWAIT_ASKS = 6;

/** Registration failures that cannot clear up by themselves: reported through onRegisterFailed, never retried. */
const PERMANENT_REGISTER_FAILURES: readonly SignalReason[] = ['game', 'limits', 'text'];

/** `createRoom` / `joinRoom` failed. */
export class JoinError extends Error {
  constructor(
    readonly reason: JoinReason,
    /** For `link`: the name of the member that could not be reached (absent for the host before its welcome). */
    readonly member?: string,
  ) {
    super(member === undefined ? reason : `${reason}: ${member}`);
    this.name = 'JoinError';
  }
}

/** Signaling client errors as join reasons: refusals keep their reason; anything else (client closed, request replaced) is `closed`. */
const failReason = (e: unknown): JoinReason => (e instanceof RefusedError ? e.reason : 'closed');

/** Join failure reasons the host sends to a joiner (wire values; validated on receipt). */
type HostReason = 'version' | 'playing' | 'full' | 'cancelled';
const HOST_REASONS: readonly string[] = ['version', 'playing', 'full', 'cancelled'] satisfies HostReason[];

/** Internal messages on links. */
type Wire =
  | { t: 'hello'; name: string; version: string }
  | { t: 'invite'; ticket: ResumeTicket }
  | { t: 'welcome'; roster?: [number, string][]; id: number; host: number; members: [number, string][]; nextId: number; room: HostOptions }
  | { t: 'reject'; reason: HostReason }
  | { t: 'incoming'; id: number; name: string }
  | { t: 'relay'; to?: number; from?: number; data: unknown }
  | { t: 'ready' }
  /** Host → joiner: someone else is joining, you are queued. */
  | { t: 'queued' }
  | { t: 'abort' }
  | { t: 'cancel'; id: number; reason?: HostReason }
  /**
   * Member → host: my link to `id` broke (room phase; awaiting the host's ruling). Also member → members while
   * waiting on `id` as the unreachable successor (see Room.migrate).
   */
  | { t: 'lost'; id: number }
  /**
   * Host → all: remove `id` from the room (room-phase link ruling); if it is you, leave. Also a member's answer to a
   * `lost` about a member it no longer lists, or has removed since.
   */
  | { t: 'gone'; id: number }
  | { t: 'joined'; id: number; name: string; nextId: number }
  | { t: 'bye' }
  /** Member → all: I went back to the room phase after a match (see Peer.inMatch). */
  | { t: 'room' }
  | { t: 'ping'; s: number }
  | { t: 'pong'; s: number }
  | { t: 'app'; d: unknown };

interface Peer {
  id: number;
  name: string;
  link: Link;
  open: boolean;
  /** Formally a member (its `joined` was announced). */
  joined: boolean;
  rtt: number;
  lastSeen: number;
  /**
   * In the match phase as far as we know: set for everyone when we enter the match, cleared by its `room` message
   * when it goes back. Its heartbeat is judged by the match limit meanwhile, even after we went back ourselves.
   */
  inMatch?: boolean;
  returningPeer?: string;
  /** Another link may carry the host's joined verdict later than this link carries app data. */
  early?: unknown[];
  /** The host may admit us before our local link opens, or after it has already ended. */
  outbound?: string[];
  ended?: 'bye' | 'lost';
}

function holdMessage(p: Peer, data: unknown): boolean {
  const queue = p.early ??= [];
  if (queue.length >= 64) return false;
  queue.push(data);
  return true;
}

/** Host side: someone joining (handshake through the signaling service). */
interface Incoming {
  link: Link;
  id?: number;
  returning?: number;
  timer: ReturnType<typeof setTimeout>;
}

class Room implements RoomSession {
  self = -1;
  host = -1;
  code: string | null = null;
  readonly members = new Map<number, MemberInfo>();
  onMessage: (from: number, msg: unknown) => void = () => {};
  onMember: (id: number, joined: boolean) => void = () => {};
  onHost: (id: number) => void = () => {};
  onClosed: (reason: CloseReason) => void = () => {};
  onCode: (code: string | null) => void = () => {};
  onRegisterFailed: (reason: SignalReason) => void = () => {};

  private readonly peers = new Map<number, Peer>();
  private match?: MatchControl;
  private invitation?: ResumeTicket;
  private roster = new Map<number, string>();
  private nextId = 0;
  private name = '';
  private opts: HostOptions | null = null;
  private state: RoomState = 'lobby';
  private occupancy: { players: number; capacity: number } | null = null;
  private linkTimeout: number | null = null;
  private closed = false;
  private signalOn = true;
  /** Host: joiners arriving through the service, by their connection id on the service. */
  private readonly incoming = new Map<string, Incoming>();
  /** Host: joiners with a member id that have not sent ready yet → timeout timer (only one at a time, see queue). */
  private readonly pendingTimers = new Map<number, ReturnType<typeof setTimeout>>();
  /**
   * Host: people who sent hello and wait for the previous join to finish. Joins go one at a time: two people
   * handshaking at once do not know each other, and the mesh would miss a link.
   */
  private readonly queue: { peer: string; inc: Incoming; m: Extract<Wire, { t: 'hello' }> }[] = [];
  /** Host: the room is registered with the service (an update before that counts as no room, so it is only remembered). */
  private registered = false;
  private registerTimer: ReturnType<typeof setTimeout> | undefined;
  /** Host: the reason last reported through onRegisterFailed in the current run of failed registrations. */
  private registerFailure: SignalReason | null = null;
  /** Host: broken-link reports received during a match (members went back to the room first), ruled when the host goes back. */
  private heldLost: [number, number][] = [];
  /**
   * Not host: `lost` reports other members sent us about a member we still list (id → reporters). They reach a
   * member that is not (yet) host when a host change is under way; a new host rules on them, and the reporters are
   * told `gone` when we remove that member.
   */
  private readonly reported = new Map<number, Set<number>>();
  /** Room phase: the successor we wait on after the host left, because our link to it is down (see migrate). */
  private awaiting: number | null = null;
  private awaitTimer: ReturnType<typeof setInterval> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;

  constructor(private deps: RoomDeps) {}

  get max(): number {
    return this.opts!.max;
  }

  // ---------- Hosting ----------

  async create(opts: HostOptions): Promise<void> {
    this.opts = opts;
    this.name = opts.hostName;
    this.self = 0;
    this.host = 0;
    this.nextId = 1;
    this.setMember(0, { name: opts.hostName, rtt: 0 });
    const r = await this.deps.signal.host(opts, false);
    this.bindSignal();
    this.code = r.code;
    this.markRegistered();
    this.startPing();
  }

  /** Registered: send the occupancy remembered before registration. */
  private markRegistered(): void {
    if (this.registered) return;
    this.registered = true;
    this.reportPlayers();
  }

  private bindSignal(): void {
    const sig = this.deps.signal;
    this.bindGameRefused();
    sig.onPeer = peer => this.acceptPeer(peer);
    sig.onSignal = (from, data) => this.incoming.get(from)?.link.signal(data);
    // The signaling client registered the room again by itself after a reconnect, and the service refused it: the
    // room is unlisted now, so handle it like any failed registration
    sig.onRehostRefused = reason => {
      if (this.host !== this.self) return;
      this.registered = false;
      this.setCode(null);
      this.registerFailed(sig, reason);
    };
    sig.onHosted = (_room, code) => {
      if (this.host !== this.self) return;
      this.registerFailure = null;
      this.setCode(code);
      this.markRegistered();
    };
  }

  /** Host: change the room code, telling the game when it changes. */
  private setCode(code: string | null): void {
    if (this.code === code) return;
    this.code = code;
    this.onCode(code);
  }

  /**
   * The service closed the connection because it does not serve this game: the room is unlisted and the client
   * stops reconnecting. Covers a registered room losing its connection and a retry that waited for the client's own
   * re-registration (rehostPending) when the close arrived instead of an answer; a pending host() request also fails
   * with `game`, which registerFailed reports only once.
   */
  private bindGameRefused(): void {
    const sig = this.deps.signal;
    sig.onGameRefused = () => {
      if (this.host !== this.self || this.state !== 'lobby') return;
      this.registered = false;
      this.setCode(null);
      this.registerFailed(sig, 'game');
    };
  }

  /** Host: the service forwards a join request; open a link and wait for hello. */
  private acceptPeer(peer: string, returning?: number): void {
    if (this.host !== this.self || this.closed) return;
    // The same person came again: drop the previous attempt first (timer, queue entry and link)
    this.dropIncoming(peer);
    const link = this.deps.links(true);
    const inc: Incoming = {
      returning,
      link,
      timer: setTimeout(() => this.dropIncoming(peer), HANDSHAKE_MS),
    };
    this.incoming.set(peer, inc);
    link.onsignal = data => this.deps.signal.signal(peer, data);
    link.onclose = () => this.dropIncoming(peer);
    link.onmessage = text => {
      const m = decode(text);
      if (m?.t === 'hello' && inc.id === undefined) this.hello(peer, inc, m);
    };
  }

  private dropIncoming(peer: string): void {
    const inc = this.incoming.get(peer);
    if (!inc) return;
    this.incoming.delete(peer);
    clearTimeout(inc.timer);
    inc.link.close();
    const q = this.queue.findIndex(e => e.peer === peer);
    if (q >= 0) this.queue.splice(q, 1);
    if (inc.id !== undefined && inc.id >= 0) this.cancelPending(inc.id);
  }

  /** Host: check version, capacity and state again, then assign a member id and tell everybody. */
  private hello(peer: string, inc: Incoming, m: Extract<Wire, { t: 'hello' }>): void {
    // Someone is joining: queue until it is ready or cancelled; the handshake limit does not run while queued
    if (this.pendingTimers.size) {
      if (this.queue.some(e => e.inc === inc)) return;
      clearTimeout(inc.timer);
      this.queue.push({ peer, inc, m });
      // Tell it that it is queued: it stops its "link to host" timer and waits only for the overall join limit
      inc.link.send(encode({ t: 'queued' }));
      return;
    }
    const reject = (reason: HostReason): void => {
      inc.link.send(encode({ t: 'reject', reason }));
      // Close a little later so the reason arrives first
      inc.id = -1;
      clearTimeout(inc.timer);
      inc.timer = setTimeout(() => this.dropIncoming(peer), 1000);
    };
    if (m.version !== this.deps.version) return reject('version');
    if (inc.returning !== undefined) {
      if (!this.match?.canAdvance() || !this.roster.has(inc.returning) || this.peers.has(inc.returning)) return reject('cancelled');
    } else {
      if (this.state !== 'lobby') return reject('playing');
      if (this.isFull()) return reject('full');
    }
    const id = inc.returning ?? this.nextId++;
    inc.id = id;
    clearTimeout(inc.timer);
    this.incoming.delete(peer);
    const p: Peer = { id, name: this.roster.get(id) ?? String(m.name).slice(0, 32), link: inc.link, returningPeer: inc.returning === undefined ? undefined : peer, open: true, joined: false, rtt: -1, lastSeen: Date.now() };
    this.peers.set(id, p);
    this.wirePeer(p);
    this.pendingTimers.set(id, setTimeout(() => this.cancelPending(id), HANDSHAKE_MS * 2));
    const members: [number, string][] = [...this.members].map(([mid, info]) => [mid, info.name]);
    this.sendTo(p, { t: 'welcome', roster: this.match ? [...this.roster] : undefined, id, host: this.self, members, nextId: this.nextId, room: this.opts! });
    for (const q of this.peers.values()) if (q.joined) this.sendTo(q, { t: 'incoming', id, name: p.name });
  }

  /** Host: a joiner failed or timed out. Drop it (telling it why), tell the members that got `incoming`, then take the next in the queue. */
  private cancelPending(id: number, reason: HostReason = 'cancelled'): void {
    const t = this.pendingTimers.get(id);
    if (t === undefined) return;
    clearTimeout(t);
    this.pendingTimers.delete(id);
    const p = this.peers.get(id);
    if (p && !p.joined) {
      this.peers.delete(id);
      // Tell it why first and close a little later (so the reason arrives); if it gave up itself (link closed) it will not receive it
      if (p.open) this.sendTo(p, { t: 'cancel', id, reason });
      p.link.onclose = null;
      setTimeout(() => p.link.close(), 1000);
    }
    for (const q of this.peers.values()) if (q.joined) this.sendTo(q, { t: 'cancel', id });
    this.nextJoin();
  }

  /** Host: the previous join ended (success or cancel); take the next in the queue. */
  private nextJoin(): void {
    while (!this.pendingTimers.size && this.queue.length && !this.closed) {
      const e = this.queue.shift()!;
      if (this.incoming.get(e.peer) !== e.inc) continue;
      this.hello(e.peer, e.inc, e.m);
    }
  }

  // ---------- Joining ----------

  async join(target: { room: string } | { code: string }, name: string, password?: string, abort?: AbortSignal): Promise<void> {
    this.name = name;
    let joiner: Joiner | undefined;
    const cancel = (): void => {
      this.deps.signal.close();
      joiner?.cancel();
    };
    if (abort?.aborted) cancel();
    else abort?.addEventListener('abort', cancel, { once: true });
    try {
      const { peer } = await this.deps.signal.join(target, password).catch(e => {
        throw new JoinError(failReason(e));
      });
      if (!abort?.aborted) {
        await new Promise<void>((resolve, reject) => {
          joiner = new Joiner(this.deps, peer, name, (j, joinedNext) => {
            this.adopt(j, name, joinedNext);
            resolve();
          }, reject);
          joiner.start();
        });
      }
    } catch (e) {
      if (!abort?.aborted) throw e;
    } finally {
      abort?.removeEventListener('abort', cancel);
    }
    if (!abort?.aborted) return;
    // It can be aborted between being admitted and the caller hearing of it
    this.leave();
    throw new JoinError('cancelled');
  }

  /** Joined: take over the links and member list the joiner built. */
  adopt(j: Joiner, name: string, joinedNext: number): void {
    const w = j.welcome!;
    this.self = w.id;
    this.host = w.host;
    this.nextId = Math.max(w.nextId, joinedNext);
    this.opts = w.room;
    if (w.roster && this.match) {
      this.roster = new Map(w.roster);
      this.name = name = this.roster.get(w.id) ?? name;
    }
    this.setMember(w.id, { name, rtt: 0 });
    const now = Date.now();
    for (const p of j.peers.values()) {
      p.lastSeen = now;
      this.peers.set(p.id, p);
      this.setMember(p.id, { name: p.name, rtt: -1 });
      this.wirePeer(p);
      // Let the join promise resolve and the game install its message handler first.
      if (p.early) setTimeout(() => this.deliverEarly(p), 0);
    }
    this.bindSignal();
    this.startPing();
  }

  // ---------- Between members ----------

  /** Attach the regular handlers to a member's link (closing means leaving). */
  private wirePeer(p: Peer): void {
    p.link.onmessage = text => {
      if (this.peers.get(p.id) === p) this.fromPeer(p.id, decode(text));
    };
    p.link.onclose = () => {
      if (this.peers.get(p.id) !== p) return;
      if (p.joined) this.deliverEarly(p);
      this.linkLost(p.id);
    };
    p.link.onopen = () => {
      p.open = true;
      p.lastSeen = Date.now();
      const outbound = p.outbound;
      p.outbound = undefined;
      if (outbound) for (const text of outbound) p.link.send(text);
    };
  }

  private fromPeer(from: number, m: Wire | null): void {
    const p = this.peers.get(from);
    if (!p || !m || this.closed) return;
    p.lastSeen = Date.now();
    const fromHost = from === this.host;
    switch (m.t) {
      case 'invite':
        if (fromHost && p.joined && m.ticket?.self === this.self) {
          if (this.match) this.match.bind(m.ticket);
          else if (this.state === 'lobby') this.invitation = m.ticket;
        }
        break;
      case 'ping':
        this.sendTo(p, { t: 'pong', s: m.s });
        break;
      case 'pong':
        p.rtt = Math.max(0, Date.now() - m.s);
        if (p.joined) this.setMember(p.id, { name: p.name, rtt: p.rtt });
        break;
      case 'app':
        if (p.joined && !p.early) this.onMessage(from, m.d);
        else if (!p.joined && this.host === this.self) this.cancelPending(from);
        else if (!holdMessage(p, m.d)) {
          // Keep the host and the rest of the mesh alive on a flooded handshake.
          p.early = undefined;
          if (p.joined) this.linkLost(from);
          else {
            p.open = false;
            p.ended = 'lost';
            p.link.close();
          }
        }
        break;
      case 'relay':
        if (this.host === this.self && m.to !== undefined) {
          // Host relays handshake data between a joiner and a member
          const t = this.peers.get(m.to);
          if (t) this.sendTo(t, { t: 'relay', from, data: m.data });
        } else if (fromHost && m.from !== undefined) {
          this.peers.get(m.from)?.link.signal(m.data);
        }
        break;
      case 'incoming':
        if (fromHost && this.match && this.roster.has(m.id) && m.id !== this.self && m.id !== this.host) {
          // A previous attempt may have lost its link before it ever entered the scheduler's roster.
          this.removePeer(m.id);
        }
        if (fromHost && !this.peers.has(m.id)) this.expect(m.id, m.name);
        break;
      case 'cancel':
        if (fromHost) {
          const q = this.peers.get(m.id);
          if (q && !q.joined) {
            this.peers.delete(m.id);
            q.link.close();
          }
        }
        break;
      case 'joined':
        if (fromHost) this.admit(m.id, m.name, m.nextId);
        break;
      case 'ready':
        if (this.host === this.self && this.pendingTimers.has(from)) {
          clearTimeout(this.pendingTimers.get(from));
          this.pendingTimers.delete(from);
          this.nextId = Math.max(this.nextId, from + 1);
          const msg: Wire = { t: 'joined', id: from, name: p.name, nextId: this.nextId };
          for (const q of this.peers.values()) if (q.joined || q === p) this.sendTo(q, msg);
          this.admit(from, p.name, this.nextId);
          this.reportPlayers();
          this.nextJoin();
        }
        break;
      case 'lost':
        if (!Number.isInteger(m.id) || !p.joined) break;
        // Room phase, a link between two members broke: remove the later joiner (larger id); every peer follows
        // the host's announcement. If the host is still in the match (members went back first), hold the report
        // until the host goes back
        if (this.host === this.self) {
          if (this.state === 'lobby') this.judgeLost(from, m.id);
          else this.holdLost(from, m.id);
        } else if (!this.members.has(m.id)) {
          // A host change is under way and the reporter waits on a member we already removed: tell it
          this.sendTo(p, { t: 'gone', id: m.id });
        } else {
          let r = this.reported.get(m.id);
          if (!r) this.reported.set(m.id, (r = new Set()));
          r.add(from);
          this.checkAwaiting();
        }
        break;
      case 'gone':
        if (fromHost) {
          if (m.id === this.self) this.shutdown('link');
          else this.removePeer(m.id);
        } else if (m.id === this.awaiting && p.joined && p.open) {
          // A member we can reach no longer lists the successor we wait on
          this.removePeer(m.id);
        }
        break;
      case 'abort':
        if (this.host === this.self) this.cancelPending(from);
        break;
      case 'room':
        p.inMatch = false;
        break;
      case 'bye':
        if (!p.joined && this.host !== this.self) {
          p.ended = 'bye';
          break;
        }
        this.deliverEarly(p);
        this.removePeer(from);
        break;
    }
  }

  /** Existing member: the host says someone is joining; wait for it to start the handshake (relayed by the host). */
  private expect(id: number, name: string): void {
    const link = this.deps.links(false);
    const p: Peer = { id, name, link, open: false, joined: false, rtt: -1, lastSeen: Date.now() };
    this.peers.set(id, p);
    link.onsignal = data => {
      const h = this.peers.get(this.host);
      if (h) this.sendTo(h, { t: 'relay', to: id, data });
    };
    this.wirePeer(p);
    link.onclose = () => {
      if (this.peers.get(id) !== p) return;
      p.ended ??= 'lost';
    };
  }

  private admit(id: number, name: string, nextId: number): void {
    this.nextId = Math.max(this.nextId, nextId);
    const p = this.peers.get(id);
    if (!p || p.joined) return;
    if (!p.open && !p.ended) {
      // The far end is connected. Count this member in elections immediately
      // and hold sends until this end receives its open event.
      p.open = true;
      p.lastSeen = Date.now();
      p.outbound = [];
    }
    p.joined = true;
    this.wirePeer(p);
    this.setMember(id, { name, rtt: p.rtt });
    this.onMember(id, true);
    this.deliverEarly(p);
    if (this.closed || this.peers.get(id) !== p) return;
    if (p.ended === 'bye') this.removePeer(id);
    else if (p.ended === 'lost') {
      p.open = false;
      const host = this.peers.get(this.host);
      if (host) this.sendTo(host, { t: 'lost', id });
    }
  }

  private deliverEarly(p: Peer): void {
    const messages = p.early;
    if (!messages) return;
    p.early = undefined;
    for (const data of messages) {
      if (this.closed || this.peers.get(p.id) !== p) return;
      this.onMessage(p.id, data);
    }
  }

  /**
   * A link broke. A broken link between two members does not remove either of them; the host rules (so every
   * member list agrees): in the room phase report it to the host, who removes the later joiner; in a match the
   * game's scheduler rules (see drop). A broken link to the host is handled as the host leaving.
   */
  private linkLost(id: number): void {
    const p = this.peers.get(id);
    if (p?.joined && id !== this.host && this.self !== this.host) {
      if (!p.open) return;
      p.open = false;
      p.link.close();
      if (this.state === 'lobby') {
        const h = this.peers.get(this.host);
        if (h) this.sendTo(h, { t: 'lost', id });
      }
      this.checkIsolated();
      this.checkAwaiting();
      return;
    }
    // Lost the host while every other link is already down too (only marked down, still listed): we are the ones
    // offline. Leave instead of electing someone we cannot reach
    if (id === this.host && this.self !== this.host && p?.joined && this.state === 'lobby'
      && ![...this.peers.values()].some(q => q.id !== id && q.joined && q.open)
      && [...this.members.keys()].some(m => m !== this.self && m !== id)) return this.shutdown('link');
    this.removePeer(id);
    this.checkIsolated();
    this.checkAwaiting();
  }

  /** No open link left while the member list still has others: we lost the room; leave. */
  private checkIsolated(): void {
    // Room phase only: in a match the game's scheduler decides who dropped
    if (this.closed || this.state !== 'lobby' || this.members.size <= 1) return;
    if (![...this.peers.values()].some(q => q.joined && q.open)) this.shutdown('link');
  }

  /** Host in a match: keep a report "the link between from and id broke" until going back to the room. */
  private holdLost(from: number, id: number): void {
    if (!this.heldLost.some(([f, i]) => f === from && i === id)) this.heldLost.push([from, id]);
  }

  /** Host: rule on a report "the link between from and id broke" (room phase). */
  private judgeLost(from: number, id: number): void {
    const p = this.peers.get(from);
    if (!p?.joined) return;
    if (this.peers.get(id)?.joined) this.evict(Math.max(from, id));
    // The other one is already gone on the host's side (the host noticed first): tell the reporter to remove it
    else if (!this.members.has(id)) this.sendTo(p, { t: 'gone', id });
  }

  /** Host: remove id from the room (room-phase link ruling), announcing it to everybody first (including it). */
  private evict(id: number): void {
    if (id === this.self || !this.peers.get(id)?.joined) return;
    for (const q of this.peers.values()) if (q.joined && q.open) this.sendTo(q, { t: 'gone', id });
    const p = this.peers.get(id)!;
    // Let it receive the announcement before closing
    p.link.onclose = null;
    p.link.onmessage = null;
    setTimeout(() => p.link.close(), 1000);
    this.peers.delete(id);
    if (this.pendingTimers.has(id)) return this.cancelPending(id);
    this.members.delete(id);
    this.onMember(id, false);
    this.reportPlayers();
  }

  drop(id: number): void {
    if (id !== this.self) this.removePeer(id);
  }

  setLinkTimeout(ms: number | null): void {
    this.linkTimeout = ms;
  }

  private removePeer(id: number, elect = true): void {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.link.close();
    if (this.pendingTimers.has(id)) {
      this.cancelPending(id);
      return;
    }
    if (!p.joined || this.closed) return;
    this.members.delete(id);
    if (this.match && this.host === this.self) this.deps.signal.match({ t: 'vacate', id, peer: p.returningPeer });
    const reporters = this.reported.get(id);
    this.reported.delete(id);
    for (const r of this.reported.values()) r.delete(id);
    // In the room phase the host announces every removal (goodbye, broken link, heartbeat timeout) to the others:
    // members do not remove each other on their own (the host rules), so without it they would keep this one
    if (this.host === this.self && this.state === 'lobby') this.announceGone(id);
    else if (reporters) {
      // Members that asked us about it while waiting on it as successor learn it is gone
      for (const r of reporters) {
        const q = this.peers.get(r);
        if (q?.joined && q.open) this.sendTo(q, { t: 'gone', id });
      }
    }
    this.onMember(id, false);
    if (this.closed) return;
    if (elect && (id === this.host || id === this.awaiting)) this.migrate();
    else {
      this.reportPlayers();
      this.checkAwaiting();
    }
  }

  /** Host: tell the other joined members that id was removed. */
  private announceGone(id: number): void {
    for (const q of this.peers.values()) if (q.joined && q.open) this.sendTo(q, { t: 'gone', id });
  }

  /** The host left: the smallest member id takes over. */
  private migrate(elected?: number): void {
    if (this.closed) return;
    if (this.match && elected === undefined) return this.match.lostHost();
    this.stopAwaiting();
    // Pick the smallest id. In the room phase, if our link to it is already down (between members it is only
    // marked down while the host rules), we cannot tell whether it left too or only our link to it broke: wait (see
    // awaitSuccessor). In a match pick it anyway: the game's scheduler rules the member list, and its migration rules
    // handle a host we cannot reach (we drop out)
    const h = elected ?? Math.min(...this.members.keys());
    if (this.state === 'lobby' && h !== this.self && !this.peers.get(h)?.open) return this.awaitSuccessor(h);
    this.host = h;
    // Joins the old host had not completed are void
    for (const p of [...this.peers.values()]) {
      if (!p.joined) {
        this.peers.delete(p.id);
        p.link.close();
      }
    }
    // A previous recovery may have lost a link before ever joining the scheduler's roster. No drop
    // verdict will remove that link, and it must not block a fresh handshake with the new host.
    if (this.match && this.host === this.self) this.removeUnreachable();
    if (this.closed) return;
    this.onHost(this.host);
    if (this.closed) return;
    if (this.host === this.self && this.state === 'lobby') {
      this.removeUnreachable();
      if (this.closed) return;
    }
    if (this.host === this.self) {
      // Broken links members reported to us before we took over (they noticed the host change first): ours to rule
      const reported = [...this.reported].flatMap(([id, from]) => [...from].map(f => [f, id] as const));
      this.reported.clear();
      for (const [f, id] of reported) {
        if (this.state === 'lobby') this.judgeLost(f, id);
        else this.holdLost(f, id);
      }
    } else if (this.state === 'lobby') {
      // Broken links we reported to the old host and it never ruled on (it may have held them while still in the
      // match): report them to the new host
      const hp = this.peers.get(this.host);
      if (hp) for (const p of this.peers.values()) if (p.joined && !p.open) this.sendTo(hp, { t: 'lost', id: p.id });
    }
    if (this.host === this.self && this.state === 'lobby' && this.signalOn && this.opts) this.register();
  }

  /**
   * Host in the room phase: members whose links to us broke while awaiting the old host's ruling (or the match
   * scheduler's, if we took over in a match) are ours to rule now — remove them and announce it to the others.
   */
  private removeUnreachable(): void {
    for (const p of [...this.peers.values()]) if (p.joined && !p.open) this.removePeer(p.id);
  }

  /**
   * Room phase: the successor `h` (smallest id) is a member our link to is already down. Either it left as well, or
   * only our link to it broke and the others accept it as host; electing someone else in the second case would put
   * two hosts in one room. So the host stays unchanged (no onHost) and we ask every member we can reach (`lost h`):
   * - a member that no longer lists `h`, or removes it later, answers `gone h`: remove `h` and elect again;
   * - when every member we can reach reports its link to `h` down too, nobody can reach it: remove it and elect again;
   * - if `h` is alive it rules us out as host (its link to us is down), the others remove us, and we end up with no
   *   open link and leave (as when no link is open);
   * - with no open link left we leave.
   * The question is repeated every AWAIT_ASK_MS for a host that took over meanwhile; after AWAIT_ASKS unanswered asks
   * we leave with `link`.
   */
  private awaitSuccessor(h: number): void {
    this.awaiting = h;
    const ask = (): void => {
      for (const q of this.peers.values()) if (q.joined && q.open && q.id !== h) this.sendTo(q, { t: 'lost', id: h });
    };
    ask();
    let asks = 1;
    this.awaitTimer = setInterval(() => {
      if (asks++ >= AWAIT_ASKS) return this.shutdown('link');
      ask();
    }, AWAIT_ASK_MS);
    this.checkAwaiting();
  }

  /** While waiting on a successor: leave when no link is open, remove it when every reachable member lost it too. */
  private checkAwaiting(): void {
    const h = this.awaiting;
    if (h === null || this.closed) return;
    const open = [...this.peers.values()].filter(q => q.joined && q.open && q.id !== h);
    if (!open.length) return this.shutdown('link');
    const r = this.reported.get(h);
    if (open.every(q => r?.has(q.id))) this.removePeer(h);
  }

  private stopAwaiting(): void {
    this.awaiting = null;
    clearInterval(this.awaitTimer);
  }

  /**
   * A new host (after migration or back from a match) registers the room again; occupancy reported before success
   * is sent afterwards. A failed registration is reported through onRegisterFailed and retried every
   * REGISTER_RETRY_MS while this peer stays host in the room phase.
   */
  private register(retry = false): void {
    const opts = { ...this.opts!, hostName: this.name };
    this.opts = opts;
    this.registered = false;
    if (!retry) this.registerFailure = null;
    clearTimeout(this.registerTimer);
    // Last of the state changes, so the game's handler sees them; a handler that leaves or enters the match closes the
    // client, and host() below then rejects at once (ignored)
    this.setCode(null);
    const sig = this.deps.signal;
    void sig.host(opts).then(
      r => {
        if (this.closed || sig !== this.deps.signal) return;
        this.registerFailure = null;
        // Usually onHosted reported it already
        this.setCode(r.code);
        this.markRegistered();
      },
      (e: unknown) => {
        // A newer request (superseded) or a closed client is not retried
        if (e instanceof RefusedError) this.registerFailed(sig, e.reason);
      },
    );
  }

  /** Registering is still wanted: same client, room phase, still host, not yet registered. */
  private registerWanted(sig: SignalClient): boolean {
    return !this.closed && !this.registered && this.signalOn && this.host === this.self && sig === this.deps.signal;
  }

  /**
   * A registration failed, whether requested by register() or sent by the signaling client itself after a reconnect.
   * An unserved game, a room size outside the game's limits and invalid text are reported and not retried (they
   * cannot clear up). Anything else (a disconnect, a timeout, or a refusal such as too many rooms on the network) is
   * reported once per reason and retried: it can clear up as rooms close.
   */
  private registerFailed(sig: SignalClient, reason: SignalReason): void {
    if (!this.registerWanted(sig)) return;
    if (PERMANENT_REGISTER_FAILURES.includes(reason)) {
      // Not retried, so a second report can only be the same failure arriving twice (the close and the request's
      // rejection for `game`)
      clearTimeout(this.registerTimer);
      if (this.registerFailure === reason) return;
      this.registerFailure = reason;
      this.onRegisterFailed(reason);
      return;
    }
    if (this.registerFailure !== reason) {
      this.registerFailure = reason;
      this.onRegisterFailed(reason);
    }
    clearTimeout(this.registerTimer);
    this.registerTimer = setTimeout(() => {
      if (!this.registerWanted(sig)) return;
      // The client is not connected and remembers the room: it registers it itself when it connects, so do not
      // send it again here (the same connection would register twice and the code change twice)
      if (!sig.connected && sig.rehosting) return;
      // The client has just registered it itself after reconnecting and awaits the answer, which comes through
      // onHosted or onRehostRefused (a refusal schedules the next retry): sending it again now would register it twice
      if (sig.rehostPending) return;
      this.register(true);
    }, REGISTER_RETRY_MS);
  }

  /** Keep the member list ordered by id. */
  private setMember(id: number, info: MemberInfo): void {
    const had = this.members.has(id);
    this.members.set(id, info);
    if (had) return;
    const sorted = [...this.members].sort((x, y) => x[0] - y[0]);
    this.members.clear();
    for (const [k, v] of sorted) this.members.set(k, v);
  }

  private reportPlayers(): void {
    if (this.host !== this.self || !this.signalOn || !this.registered) return;
    const o = this.occupancy;
    if (o) this.deps.signal.update(o.players, this.state, o.capacity);
    else this.deps.signal.update(this.members.size, this.state);
  }

  /** The room is full for a new joiner: the mesh is at `max`, or the occupancy set by the game says so. */
  private isFull(): boolean {
    if (this.members.size >= this.opts!.max) return true;
    const o = this.occupancy;
    return o !== null && o.players >= o.capacity;
  }

  setOccupancy(players: number, capacity: number): void {
    // The signaling client and the service silently drop such values, so the list would keep showing the old numbers:
    // throw here instead
    const max = this.opts?.max ?? Infinity;
    if (!Number.isInteger(players) || !Number.isInteger(capacity) || players < 1 || players > capacity || capacity > max) {
      throw new RangeError(`Invalid occupancy ${players}/${capacity}: need integers with 1 <= players <= capacity <= ${max}`);
    }
    if (this.occupancy?.players === players && this.occupancy.capacity === capacity) return;
    this.occupancy = { players, capacity };
    this.reportPlayers();
  }

  // ---------- Heartbeat ----------

  private startPing(): void {
    let lastRun = Date.now();
    this.pingTimer = setInterval(() => {
      const now = Date.now();
      // We were frozen (building a world, page in the background): after resuming, the timer can run before the
      // queued messages, so skip judging timeouts this round and let the messages in first
      const frozen = now - lastRun > PING_MS * 3;
      lastRun = now;
      if (frozen) for (const p of this.peers.values()) p.lastSeen = Math.max(p.lastSeen, now - PING_MS);
      for (const p of [...this.peers.values()]) {
        if (!p.open) continue;
        // A peer still in the match may freeze for seconds (building a world, a results screen under load) even
        // after we went back to the room: judge it by the match limit until it says it is back
        const limit = this.linkTimeout ?? PING_MS * (this.state === 'playing' || p.inMatch ? PLAY_PING_MISSES : PING_MISSES);
        if (now - p.lastSeen > limit) {
          this.linkLost(p.id);
          continue;
        }
        this.sendTo(p, { t: 'ping', s: now });
      }
    }, PING_MS);
  }

  // ---------- Public ----------

  send(to: number | 'all', msg: unknown): void {
    const text = encode({ t: 'app', d: msg });
    if (text.length * 3 > MAX_MSG_BYTES && new TextEncoder().encode(text).length > MAX_MSG_BYTES) {
      throw new RangeError(`Message exceeds ${MAX_MSG_BYTES} bytes`);
    }
    if (to === 'all') {
      for (const p of this.peers.values()) if (p.joined && p.open) this.sendText(p, text);
    } else {
      const p = this.peers.get(to);
      if (p?.joined && p.open) this.sendText(p, text);
    }
  }

  enterMatch(): void {
    this.beginMatch();
    this.deps.signal.close();
  }

  private beginMatch(): void {
    this.state = 'playing';
    for (const p of this.peers.values()) p.inMatch = true;
    clearTimeout(this.registerTimer);
    // Still waiting on an unreachable successor: the match rule applies (pick it anyway)
    if (this.awaiting !== null) this.migrate();
    // Joins still handshaking are void (telling them the match started); queued ones are then refused as playing in nextJoin
    for (const id of [...this.pendingTimers.keys()]) this.cancelPending(id, 'playing');
    this.nextJoin();
    this.reportPlayers();
    this.signalOn = false;
  }

  private control(failed: (reason: ResumeReason) => void, connect = (_peer: string, _host: number): void => {}): MatchControl {
    return new MatchControl(this.deps.signal, this.self, this.host, {
      failed, connect,
      invite: (id, ticket) => {
        const p = this.peers.get(id);
        if (p?.joined) this.sendTo(p, { t: 'invite', ticket });
      },
      returning: (peer, id) => this.acceptPeer(peer, id),
      elected: host => {
        if (host !== this.self && !this.peers.get(host)?.open) return this.shutdown('link');
        this.removePeer(this.host, false);
        this.migrate(host);
      },
    });
  }

  enterResumableMatch(): Promise<ResumeTicket> {
    if (this.closed || this.state !== 'lobby' || this.awaiting !== null) {
      this.shutdown('link');
      return Promise.reject(new ResumeError('unavailable'));
    }
    this.roster = new Map([...this.members].map(([id, m]) => [id, m.name]));
    this.match = this.control(() => this.shutdown('link'));
    this.beginMatch();
    const ready = this.match.start([...this.roster.keys()]);
    if (this.invitation) this.match.bind(this.invitation);
    this.invitation = undefined;
    return ready;
  }

  canAdvance(): boolean {
    return !this.closed && (this.match?.canAdvance() ?? true);
  }

  confirmReturn(id: number): void {
    if (this.match && this.self === this.host && this.members.has(id)) this.deps.signal.match({ t: 'activate', id, peer: this.peers.get(id)?.returningPeer });
  }

  resume(ticket: ResumeTicket, abort?: AbortSignal): Promise<void> {
    const sig = this.deps.signal;
    this.state = 'playing';
    this.signalOn = false;
    this.self = ticket.self;
    return new Promise((resolve, reject) => {
      let joined = false;
      let joiner: Joiner | undefined;
      const cancel = (): void => fail('cancelled');
      const timer = setTimeout(() => fail('timeout'), JOIN_MS + 90_000);
      const cleanup = (): void => {
        clearTimeout(timer);
        abort?.removeEventListener('abort', cancel);
      };
      const fail = (reason: ResumeReason): void => {
        if (this.closed) return;
        cleanup();
        this.shutdown('link');
        if (!joined) {
          joiner?.cancel();
          reject(new ResumeError(reason));
        }
      };
      this.match = this.control(fail, (peer, host) => {
        joiner = new Joiner(this.deps, peer, '', (j, next) => {
          cleanup();
          joined = true;
          this.adopt(j, '', next);
          resolve();
        }, e => fail(e.reason === 'join-timeout' ? 'timeout' : 'link'), { self: ticket.self, host });
        joiner.start();
      });
      if (abort?.aborted) return cancel();
      abort?.addEventListener('abort', cancel, { once: true });
      void sig.ready().then(() => {
        if (!this.closed) sig.match({ t: 'resume-match', ticket });
      }, () => fail(sig.gameRefused ? 'game' : 'unavailable'));
    });
  }

  backToRoom(signal: SignalClient): void {
    if (!this.canAdvance()) {
      signal.close();
      return this.shutdown('link');
    }
    this.match?.stop();
    this.match = undefined;
    this.roster.clear();
    this.invitation = undefined;
    for (const id of [...this.pendingTimers.keys()]) this.cancelPending(id);
    for (const peer of [...this.incoming.keys()]) this.dropIncoming(peer);
    this.deps.signal.close();
    this.deps = { ...this.deps, signal };
    this.state = 'lobby';
    this.signalOn = true;
    this.bindSignal();
    this.registered = false;
    for (const p of this.peers.values()) if (p.joined && p.open) this.sendTo(p, { t: 'room' });
    // Links between members that broke in the match are only marked down awaiting the scheduler; back in the room,
    // report them to the host by the room-phase rule, and the host removes the larger id
    if (this.host !== this.self) {
      const h = this.peers.get(this.host);
      for (const p of this.peers.values()) if (p.joined && !p.open && p.id !== this.host && h) this.sendTo(h, { t: 'lost', id: p.id });
      return;
    }
    // First: a held report may name a member we can no longer reach ourselves; ruling on it while we still list that
    // member would remove the reporter (the larger id) instead
    this.removeUnreachable();
    if (this.closed) return;
    // Broken links reported by members who went back before the host: rule on them now by the room-phase rule
    const held = this.heldLost;
    this.heldLost = [];
    for (const [from, id] of held) this.judgeLost(from, id);
    if (!this.opts) return;
    this.register();
  }

  leave(): void {
    if (this.closed) return;
    for (const p of this.peers.values()) if (p.open) this.sendTo(p, { t: 'bye' });
    this.shutdown('left');
  }

  private shutdown(reason: CloseReason): void {
    if (this.closed) return;
    this.match?.stop();
    this.closed = true;
    this.stopAwaiting();
    clearInterval(this.pingTimer);
    clearTimeout(this.registerTimer);
    for (const t of this.pendingTimers.values()) clearTimeout(t);
    for (const inc of this.incoming.values()) {
      clearTimeout(inc.timer);
      inc.link.close();
    }
    for (const p of this.peers.values()) p.link.close();
    this.peers.clear();
    this.incoming.clear();
    this.pendingTimers.clear();
    this.queue.length = 0;
    this.signalOn = false;
    this.deps.signal.close();
    this.onClosed(reason);
  }

  private sendTo(p: Peer, m: Wire): void {
    this.sendText(p, encode(m));
  }

  private sendText(p: Peer, text: string): void {
    if (!p.outbound) p.link.send(text);
    else if (p.outbound.length < 64) p.outbound.push(text);
    else this.linkLost(p.id);
  }
}

/**
 * The joiner side of a join: link to the host through the service, send hello, receive welcome, then handshake
 * with every other member through the host's relay; once all links are open send ready and wait for `joined`.
 * It owns the timers and links of the handshake: on success they go to Room (adopt), on failure or timeout they
 * are all closed. The host queues joins one at a time (see Room.hello), so no other joiner gets in meanwhile.
 */
class Joiner {
  welcome: Extract<Wire, { t: 'welcome' }> | null = null;
  /** Links that completed the handshake (including the host's), by member id. */
  readonly peers = new Map<number, Peer>();
  private done = false;
  private readonly timers: ReturnType<typeof setTimeout>[] = [];
  private readonly hostLink: Link;
  /** Timer for linking with the host (stopped by welcome or by the queued notice). */
  private connectTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly deps: RoomDeps,
    private readonly hostPeer: string,
    private readonly name: string,
    private readonly onSuccess: (j: Joiner, joinedNext: number) => void,
    private readonly onFail: (e: JoinError) => void,
    private readonly expected?: { self: number; host: number },
  ) {
    this.hostLink = deps.links(false);
  }

  start(): void {
    const sig = this.deps.signal, link = this.hostLink;
    sig.onSignal = (from, data) => {
      if (from === this.hostPeer) link.signal(data);
    };
    sig.onGone = () => this.fail('no-room');
    link.onsignal = data => sig.signal(this.hostPeer, data);
    link.onclose = () => this.fail('host-left');
    link.onopen = () => link.send(encode({ t: 'hello', name: this.name, version: this.deps.version }));
    link.onmessage = text => this.fromHost(decode(text));
    // Time limit for linking with the host (each member's limit takes over after welcome), plus the overall join limit
    this.connectTimer = setTimeout(() => !this.welcome && this.fail('link'), HANDSHAKE_MS);
    this.timers.push(this.connectTimer);
    this.timers.push(setTimeout(() => this.fail('join-timeout'), JOIN_MS));
  }

  private fromHost(m: Wire | null): void {
    if (!m || this.done) return;
    const w = this.welcome;
    switch (m.t) {
      case 'ping':
        // Answer heartbeats during the handshake too, so the host does not judge a joiner as gone
        this.hostLink.send(encode({ t: 'pong', s: m.s }));
        return;
      case 'reject':
        return this.fail(hostReason(m.reason, 'cancelled'));
      case 'queued':
        // Linked with the host and queued: stop the "link to host" timer; only the overall join limit remains
        clearTimeout(this.connectTimer);
        return;
      case 'welcome':
        if (this.expected && (m.id !== this.expected.self || m.host !== this.expected.host || !Array.isArray(m.roster))) {
          return this.fail('cancelled');
        }
        if (!w) this.connectAll(m);
        return;
      case 'relay':
        if (w && m.from !== undefined) this.peers.get(m.from)?.link.signal(m.data);
        return;
      case 'cancel':
        if (w && m.id === w.id) this.fail(hostReason(m.reason, 'cancelled'));
        return;
      case 'joined':
        if (w && m.id === w.id) this.succeed(Number.isInteger(m.nextId) ? m.nextId : 0);
        return;
    }
  }

  /** On welcome: start a handshake with every member except the host (relayed by the host); send ready when all are open. */
  private connectAll(w: Extract<Wire, { t: 'welcome' }>): void {
    this.welcome = w;
    const names = new Map(w.members);
    const now = Date.now();
    this.peers.set(w.host, { id: w.host, name: names.get(w.host) ?? '', link: this.hostLink, open: true, joined: true, rtt: -1, lastSeen: now });
    const others = w.members.filter(([id]) => id !== w.host && id !== w.id);
    let left = others.length;
    const allOpen = (): void => {
      if (left === 0 && !this.done) this.hostLink.send(encode({ t: 'ready' }));
    };
    for (const [id, mname] of others) {
      const link = this.deps.links(true);
      const p: Peer = { id, name: mname, link, open: false, joined: true, rtt: -1, lastSeen: now };
      this.peers.set(id, p);
      link.onsignal = data => this.hostLink.send(encode({ t: 'relay', to: id, data }));
      link.onclose = () => this.fail('link', mname);
      // A member can learn of our admission before the host's verdict reaches us.
      link.onmessage = text => {
        const x = decode(text);
        if (x?.t === 'ping') link.send(encode({ t: 'pong', s: x.s }));
        else if (x?.t === 'app' && !holdMessage(p, x.d)) this.fail('link', mname);
      };
      link.onopen = () => {
        if (p.open) return;
        p.open = true;
        left--;
        allOpen();
      };
      this.timers.push(setTimeout(() => {
        if (p.open || this.done) return;
        this.hostLink.send(encode({ t: 'abort' }));
        this.fail('link', mname);
      }, HANDSHAKE_MS));
    }
    allOpen();
  }

  cancel(): void {
    this.fail('cancelled');
  }

  private finish(): void {
    this.done = true;
    this.timers.forEach(clearTimeout);
    const sig = this.deps.signal;
    sig.onSignal = null;
    sig.onGone = null;
  }

  private succeed(joinedNext: number): void {
    if (this.done) return;
    this.finish();
    this.onSuccess(this, joinedNext);
  }

  private fail(reason: JoinReason, member?: string): void {
    if (this.done) return;
    this.finish();
    for (const p of this.peers.values()) p.link.close();
    this.hostLink.close();
    this.onFail(new JoinError(reason, member));
  }
}

/** A reason received from the host, or `fallback` when it is missing or unknown. */
function hostReason(reason: unknown, fallback: HostReason): HostReason {
  return typeof reason === 'string' && HOST_REASONS.includes(reason) ? (reason as HostReason) : fallback;
}

function encode(m: Wire): string {
  return JSON.stringify(m);
}

function decode(text: string): Wire | null {
  try {
    const v = JSON.parse(text) as Wire;
    return typeof v === 'object' && v !== null && typeof v.t === 'string' ? v : null;
  } catch {
    return null;
  }
}

/** Host a room: registers with the service and resolves with a session where you are member 0 and host; rejects with `JoinError`. */
export async function createRoom(deps: RoomDeps, opts: HostOptions): Promise<RoomSession> {
  const r = new Room(deps);
  try {
    await r.create(opts);
  } catch (e) {
    throw new JoinError(failReason(e));
  }
  return r;
}

/**
 * Join a room: resolves with the session once linked to every member; rejects with `JoinError`. Aborting rejects with
 * `cancelled` and closes the links and the supplied signaling client, which any other failure leaves open.
 */
export async function joinRoom(deps: RoomDeps, target: { room: string } | { code: string }, name: string, password?: string, abort?: AbortSignal): Promise<RoomSession> {
  const r = new Room(deps);
  await r.join(target, name, password, abort);
  return r;
}

/** Restore the original member id on a fresh mesh. Failure or cancellation closes the supplied signaling client. */
export async function resumeMatch(deps: RoomDeps, ticket: ResumeTicket, abort?: AbortSignal): Promise<RoomSession> {
  if (!ticket || !Number.isSafeInteger(ticket.self) || ticket.self < 0 || typeof ticket.match !== 'string'
    || ticket.match.length !== 36 || typeof ticket.token !== 'string' || ticket.token.length !== 36) {
    deps.signal.close();
    throw new ResumeError('expired');
  }
  const room = new Room(deps);
  await room.resume(ticket, abort);
  return room;
}
