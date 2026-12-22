/**
 * Signaling core, independent of any runtime: the input is "a connection opened / sent a message / closed", the
 * output is "send these messages to these connections, close these connections" ({@link Effect}).
 * The runtime entries (node/server.ts, worker/index.ts) send, receive and close the real connections.
 *
 * One core serves one game. Every piece of state hangs off a connection ({@link ConnState}, JSON-serializable):
 * a room lives as long as its host's connection and is not stored elsewhere. The Workers entry writes it into
 * each WebSocket's attachment; when the object is evicted and woken again, `restore()` rebuilds the room table and
 * indexes from those attachments. So after every event the entry must write back the states listed by
 * `takeDirty()`.
 */
import {
  CLOSE,
  CODE_ALPHABET,
  CODE_LEN,
  DEFAULT_GAME_LIMITS,
  LIMITS,
  type ClientMsg,
  type GameLimits,
  type RefuseReason,
  type RoomInfo,
  type RoomState,
  type ServerMsg,
  isText,
  validHostText,
  validJoinText,
  validRoomSize,
  validUpdate,
} from '@pocketrts/net/protocol';
import { Matches, type Binding } from './matches.js';
import { sha256, utf8 } from './sha256.js';

/** The room registered on a host's connection. */
export interface HostedRoom {
  room: string;
  code: string;
  name: string;
  hostName: string;
  max: number;
  /** Places taken (as reported by the host); the member count until the host reports one. */
  players: number;
  /** Places offered as reported by the host; `max` when absent. */
  seats?: number;
  state: RoomState;
  /** Password hash (sha256(salt + password)); absent without a password. */
  pw?: string;
  salt?: string;
}

/** The whole state of one connection. */
export interface ConnState {
  id: string;
  /** Network key (see netKey.ts). */
  net: string;
  version?: string;
  watching?: boolean;
  binding?: Binding;
  room?: HostedRoom;
  /** The room being joined and its host's connection id. */
  joining?: { room: string; host: string };
  /** Consecutive wrong passwords. */
  tries?: number;
  /** Rate limit token bucket: tokens left and the time of the last refill (milliseconds). */
  tokens: number;
  at: number;
}

export type Effect = { to: string; msg: ServerMsg } | { close: string; code: number; reason: string };

export interface CoreOptions {
  /** Random number in [0, 1); tests may replace it with a fixed sequence. */
  rand?: () => number;
  /** Current time (milliseconds). */
  now?: () => number;
  /** Limits of the game this core serves; missing fields fall back to {@link DEFAULT_GAME_LIMITS}. */
  limits?: Partial<GameLimits>;
}

const ID_ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';

/** Fill missing (or `undefined`) fields from {@link DEFAULT_GAME_LIMITS}. */
export function resolveLimits(limits: Partial<GameLimits> = {}): GameLimits {
  return {
    maxPlayers: limits.maxPlayers ?? DEFAULT_GAME_LIMITS.maxPlayers,
    minPlayers: limits.minPlayers ?? DEFAULT_GAME_LIMITS.minPlayers,
    roomsPerNet: limits.roomsPerNet ?? DEFAULT_GAME_LIMITS.roomsPerNet,
  };
}

export class SignalCore {
  /** The limits this core applies. */
  readonly limits: Readonly<GameLimits>;
  private readonly conns = new Map<string, ConnState>();
  /** Network key → connections on that network. */
  private readonly nets = new Map<string, Set<string>>();
  /** Room id → host connection id. */
  private readonly rooms = new Map<string, string>();
  /** Room code → host connection id. */
  private readonly codes = new Map<string, string>();
  private readonly dirty = new Set<string>();
  private readonly matches = new Matches(this.dirty);
  private readonly rand: () => number;
  private readonly now: () => number;

  constructor(opts: CoreOptions = {}) {
    this.rand = opts.rand ?? Math.random;
    this.now = opts.now ?? Date.now;
    this.limits = Object.freeze(resolveLimits(opts.limits));
  }

  /** A new connection opened; returns the id assigned to it. */
  open(net: string): string {
    let id: string;
    do id = this.randomText(ID_ALPHABET, 12);
    while (this.conns.has(id));
    this.add({ id, net, tokens: LIMITS.burst, at: this.now() });
    this.dirty.add(id);
    return id;
  }

  /** Rebuild from the states saved on each connection (called after the object was evicted and woken). */
  restore(states: Iterable<ConnState>): void {
    for (const s of states) this.add(s);
    for (const s of this.conns.values()) {
      if (s.joining && this.rooms.get(s.joining.room) !== s.joining.host) s.joining = undefined;
    }
  }

  state(id: string): ConnState | undefined {
    return this.conns.get(id);
  }

  get size(): number {
    return this.conns.size;
  }

  /** Take the connections whose state changed since the last call (closed ones excluded). */
  takeDirty(): string[] {
    const out = [...this.dirty].filter(id => this.conns.has(id));
    this.dirty.clear();
    return out;
  }

  /** A connection sent a text message. */
  message(id: string, raw: string): Effect[] {
    const c = this.conns.get(id);
    if (!c) return [];
    const out: Effect[] = [];
    this.dirty.add(id);
    // Rate and size
    const now = this.now();
    c.tokens = Math.min(LIMITS.burst, c.tokens + ((now - c.at) / 1000) * LIMITS.perSecond);
    c.at = now;
    if (c.tokens < 1 || byteLength(raw) > LIMITS.msgBytes) return this.kick(id, CLOSE.limit, 'limit', out);
    c.tokens -= 1;
    const m = parse(raw);
    if (!m) return this.kick(id, CLOSE.protocol, 'protocol', out);
    if (c.binding && (m.t === 'host' || m.t === 'join' || m.t === 'hello')) {
      return [{ to: id, msg: { t: 'match-error', reason: 'unavailable' } }];
    }
    switch (m.t) {
      case 'start-match':
      case 'bind-match':
      case 'resume-match':
      case 'lease':
      case 'claim':
      case 'vacate':
      case 'activate':
        return this.matches.handle(c, m, now, out, () => {
          this.unhost(c, out);
          delete c.joining;
        });
      case 'hello':
        if (!isText(m.version, 1)) {
          // Refuse rather than disconnect (the client would reconnect and say the same hello again); the connection is
          // left without a version, even if an earlier hello gave one
          c.version = undefined;
          out.push({ to: id, msg: { t: 'refused', reason: 'text' } });
          break;
        }
        c.version = m.version;
        // Tell the client this game's limits so it can check a room size before hosting
        out.push({ to: id, msg: { t: 'limits', limits: { ...this.limits } } });
        break;
      case 'watch':
        c.watching = true;
        out.push({ to: id, msg: { t: 'rooms', list: this.list(c.net) } });
        break;
      case 'unwatch':
        c.watching = false;
        break;
      case 'host':
        return this.host(c, m, out);
      case 'update':
        // Reported before hosting (or right after re-hosting, before the echo): ignore rather than treat it as malformed
        if (!c.room) break;
        // Out-of-range values are dropped, not disconnected: update has no answer, and a disconnect would make the
        // client reconnect and report the same values again
        if (!validUpdate(m, c.room.max)) break;
        if (c.room.players !== m.players || c.room.state !== m.state || c.room.seats !== m.seats) {
          c.room.players = m.players;
          c.room.state = m.state;
          c.room.seats = m.seats;
          this.pushList(c.net, out);
        }
        break;
      case 'join':
        return this.join(c, m, out);
      case 'signal':
        return this.signal(c, m.to, m.data, out);
    }
    return out;
  }

  /** A connection closed. */
  close(id: string): Effect[] {
    return this.drop(id, []);
  }

  private host(c: ConnState, m: Extract<ClientMsg, { t: 'host' }>, out: Effect[]): Effect[] {
    // A new host request replaces the connection's room whatever its outcome: the old room is withdrawn first, so a
    // refused request leaves the connection with no room (the client forgets its room on a refusal too). Its own old
    // room therefore never counts against the network's room limit below
    if (c.room) this.unhost(c, out);
    if (c.version === undefined) {
      out.push({ to: c.id, msg: { t: 'refused', reason: 'no-hello' } });
      return out;
    }
    if (!validHostText(m)) {
      out.push({ to: c.id, msg: { t: 'refused', reason: 'text' } });
      return out;
    }
    if (!validRoomSize(m.max, this.limits)) {
      // Refuse rather than disconnect: a closed connection would make the client reconnect and register the same room again
      out.push({ to: c.id, msg: { t: 'refused', reason: 'limits' } });
      return out;
    }
    const others = [...(this.nets.get(c.net) ?? [])].filter(id => this.conns.get(id)?.room).length;
    if (others >= this.limits.roomsPerNet) {
      // Refuse this hosting only, keep the connection: it may host once the network has fewer rooms, and can still watch and join
      out.push({ to: c.id, msg: { t: 'refused', reason: 'rooms' } });
      return out;
    }
    let room: string;
    do room = this.randomText(ID_ALPHABET, 10);
    while (this.rooms.has(room));
    let code: string;
    do code = this.randomText(CODE_ALPHABET, CODE_LEN);
    while (this.codes.has(code));
    const r: HostedRoom = { room, code, name: m.name, hostName: m.hostName, max: m.max, players: 1, state: 'lobby' };
    if (m.password) {
      r.salt = this.randomText(ID_ALPHABET, 8);
      r.pw = sha256(r.salt + m.password);
    }
    c.room = r;
    this.rooms.set(room, c.id);
    this.codes.set(code, c.id);
    out.push({ to: c.id, msg: { t: 'hosted', room, code } });
    this.pushList(c.net, out);
    return out;
  }

  private join(c: ConnState, m: Extract<ClientMsg, { t: 'join' }>, out: Effect[]): Effect[] {
    const refuse = (reason: RefuseReason): Effect[] => {
      out.push({ to: c.id, msg: { t: 'refused', reason } });
      return out;
    };
    if (c.version === undefined) return refuse('no-hello');
    if (!validJoinText(m)) return refuse('text');
    const hostId = m.room !== undefined ? this.rooms.get(m.room) : this.codes.get(normalizeCode(m.code ?? ''));
    const h = hostId !== undefined ? this.conns.get(hostId) : undefined;
    if (!h?.room || h.id === c.id) return refuse('no-room');
    const r = h.room;
    if (h.version !== c.version) return refuse('version');
    if (r.state !== 'lobby') return refuse('playing');
    if (r.players >= (r.seats ?? r.max)) return refuse('full');
    if (r.pw && sha256(r.salt + (m.password ?? '')) !== r.pw) {
      c.tries = (c.tries ?? 0) + 1;
      if (c.tries >= LIMITS.passwordTries) return this.kick(c.id, CLOSE.password, 'password', out);
      return refuse('password');
    }
    c.tries = 0;
    c.joining = { room: r.room, host: h.id };
    out.push({ to: h.id, msg: { t: 'peer', peer: c.id } });
    out.push({ to: c.id, msg: { t: 'joining', room: r.room, peer: h.id } });
    return out;
  }

  /** Forward only between a host and a connection joining its room; drop anything else silently (the other side may have just left). */
  private signal(c: ConnState, to: string, data: unknown, out: Effect[]): Effect[] {
    const t = this.conns.get(to);
    if (!t) return out;
    const ok = this.matches.canSignal(c, t) || this.matches.canSignal(t, c) ||
      (c.joining !== undefined && c.joining.host === to) ||
      (c.room !== undefined && t.joining !== undefined && t.joining.room === c.room.room && t.joining.host === c.id);
    if (ok) out.push({ to, msg: { t: 'signal', from: c.id, data } });
    return out;
  }

  private kick(id: string, code: number, reason: string, out: Effect[]): Effect[] {
    out.push({ close: id, code, reason });
    return this.drop(id, out);
  }

  private drop(id: string, out: Effect[]): Effect[] {
    const c = this.conns.get(id);
    if (!c) return out;
    if (c.room) this.unhost(c, out);
    this.matches.detach(c);
    this.conns.delete(id);
    this.dirty.delete(id);
    const set = this.nets.get(c.net);
    set?.delete(id);
    if (set?.size === 0) this.nets.delete(c.net);
    return out;
  }

  /** Withdraw the room registered by c: tell joiners still handshaking, refresh the network's list. */
  private unhost(c: ConnState, out: Effect[]): void {
    const r = c.room!;
    c.room = undefined;
    this.rooms.delete(r.room);
    this.codes.delete(r.code);
    for (const o of this.conns.values()) {
      if (o.joining?.room === r.room) {
        o.joining = undefined;
        this.dirty.add(o.id);
        out.push({ to: o.id, msg: { t: 'gone', room: r.room } });
      }
    }
    this.pushList(c.net, out);
  }

  private list(net: string): RoomInfo[] {
    const list: RoomInfo[] = [];
    for (const id of this.nets.get(net) ?? []) {
      const c = this.conns.get(id)!;
      const r = c.room;
      if (!r) continue;
      list.push({ room: r.room, name: r.name, hostName: r.hostName, players: r.players, max: r.seats ?? r.max, state: r.state, version: c.version ?? '', locked: !!r.pw });
    }
    return list;
  }

  private pushList(net: string, out: Effect[]): void {
    let list: RoomInfo[] | undefined;
    for (const id of this.nets.get(net) ?? []) {
      if (!this.conns.get(id)!.watching) continue;
      list ??= this.list(net);
      out.push({ to: id, msg: { t: 'rooms', list } });
    }
  }

  private add(s: ConnState): void {
    this.conns.set(s.id, s);
    if (s.binding) this.matches.attach(s, s.binding);
    let set = this.nets.get(s.net);
    if (!set) this.nets.set(s.net, (set = new Set()));
    set.add(s.id);
    if (s.room) {
      this.rooms.set(s.room.room, s.id);
      this.codes.set(s.room.code, s.id);
    }
  }

  private randomText(alphabet: string, n: number): string {
    let s = '';
    for (let i = 0; i < n; i++) s += alphabet[Math.floor(this.rand() * alphabet.length)];
    return s;
  }
}

/** Room codes ignore case, whitespace and hyphens. */
export function normalizeCode(code: string): string {
  return code.toUpperCase().replace(/[\s-]/g, '');
}

function byteLength(s: string): number {
  // At most 3 bytes per UTF-16 code unit; text too short to exceed the limit needs no encoding
  return s.length * 3 <= LIMITS.msgBytes ? s.length : utf8(s).length;
}

/**
 * Parse a client message; `null` when malformed (not JSON, unknown type, a field of the wrong type, or a structure
 * no client sends). Only types are checked here: content a client may get wrong (text lengths, room sizes, counts
 * out of range) is decided by the core, which refuses the request (`text`, `limits`) or drops an `update` instead of
 * disconnecting.
 */
export function parse(raw: string): ClientMsg | null {
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const m = v as Record<string, unknown>;
  const str = (x: unknown): x is string => typeof x === 'string';
  const optStr = (x: unknown): boolean => x === undefined || str(x);
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  const id = (x: unknown): x is number => num(x) && Number.isSafeInteger(x) && x >= 0;
  switch (m.t) {
    case 'start-match':
      return id(m.self) && Array.isArray(m.ids) && m.ids.every(id) ? { t: m.t, self: m.self, ids: m.ids } : null;
    case 'bind-match':
    case 'resume-match': {
      const ticket = m.ticket as Record<string, unknown> | undefined;
      if (!ticket || !str(ticket.match) || !id(ticket.self) || !str(ticket.token)) return null;
      return { t: m.t, ticket: { match: ticket.match, self: ticket.self, token: ticket.token } };
    }
    case 'claim':
    case 'lease':
      return id(m.term) && id(m.serial) ? { t: m.t, term: m.term, serial: m.serial } : null;
    case 'activate':
    case 'vacate':
      return id(m.id) && optStr(m.peer) ? { t: m.t, id: m.id, peer: m.peer as string | undefined } : null;
    case 'hello':
      return str(m.version) ? { t: 'hello', version: m.version } : null;
    case 'watch':
    case 'unwatch':
      return { t: m.t };
    case 'host':
      if (!str(m.name) || !str(m.hostName) || !optStr(m.password) || !num(m.max)) return null;
      return { t: 'host', name: m.name, hostName: m.hostName, max: m.max, password: (m.password as string) || undefined };
    case 'update':
      if (!num(m.players) || !str(m.state) || (m.seats !== undefined && !num(m.seats))) return null;
      return { t: 'update', players: m.players, state: m.state as RoomState, seats: m.seats as number | undefined };
    case 'join':
      if (!optStr(m.room) || !optStr(m.code) || !optStr(m.password) || (m.room === undefined) === (m.code === undefined)) return null;
      return { t: 'join', room: m.room as string | undefined, code: m.code as string | undefined, password: m.password as string | undefined };
    case 'signal':
      return isText(m.to, 1) && m.data !== undefined ? { t: 'signal', to: m.to, data: m.data } : null;
  }
  return null;
}
