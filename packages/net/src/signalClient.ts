/**
 * Signaling client: the connection to the signaling service, reconnects (only needed in the lobby and room phases),
 * the messages of `protocol.ts`, and room list updates. At most one host or join request awaits an answer at a time.
 */
import {
  CLOSE, GAME_ID, PING, PONG, SIGNAL_TICKET_PROTOCOL, isText, validHostText, validJoinText, validRoomSize, validUpdate,
  type MatchRequest, type MatchReply, type ClientMsg, type GameLimits, type RefuseReason, type RoomInfo, type RoomState, type ServerMsg,
} from './protocol.js';
import { signalEndpoint, type NetConfig } from './config.js';
import type { SocketFactory, SocketLike } from './transport.js';

export interface HostOptions {
  name: string;
  hostName: string;
  max: number;
  password?: string;
}

export interface SignalClientOptions {
  socket: SocketFactory;
  /** Reconnect automatically after a disconnect (default true). */
  reconnect?: boolean;
}

/** Heartbeat interval and answer timeout (ms); reconnect backoff doubles from 1 s to 10 s. */
const PING_MS = 25_000;
const PONG_WAIT_MS = 10_000;
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 10_000;

/** Time limit for a host or join request, including waiting for the connection; on expiry it rejects with `RefusedError('timeout')`. */
export const REQUEST_MS = 12_000;
const TICKET_REQUEST_MS = 90_000;

/**
 * Why a host or join request failed: a {@link RefuseReason} from the service, or
 * - `disconnected`: the connection dropped while the request was pending
 * - `timeout`: no answer within {@link REQUEST_MS} (including waiting for the connection)
 * - `game`: the game is not served: the configured id is not a valid {@link GAME_ID} (no connection is attempted),
 *   or the service closed the connection with `CLOSE.game` because the game is not registered there. The client
 *   then stops reconnecting, and every later request fails with `game` too.
 *
 * The service's `text` refusal is checked locally before anything is sent: `host()` and `join()` fail with `text`
 * when the configured version, a name, the password, the room id or the code is empty where it must not be or longer
 * than `LIMITS.textLen`; with such a version the client does not send `hello` at all.
 *
 * The service's `limits` refusal is also checked locally: `host()` fails with `limits` without sending anything
 * when `max` is not an integer, or lies outside the game's {@link GameLimits} once they are known.
 */
export type SignalReason = RefuseReason | 'disconnected' | 'timeout' | 'game';

/** The service refused the request or it did not complete. */
export class RefusedError extends Error {
  constructor(readonly reason: SignalReason) {
    super(reason);
    this.name = 'RefusedError';
  }
}

export class SignalClient {
  /** The room list of this network changed (after `watch()`). */
  onRooms: ((list: RoomInfo[]) => void) | null = null;
  /** Connected to / disconnected from the service. */
  onStatus: ((connected: boolean) => void) | null = null;
  /** Verification failed before opening the socket. Automatic reconnect can try again. */
  onTicketError: (() => void) | null = null;
  /** Host side: someone asks to join; `peer` is their connection id on the service. */
  onPeer: ((peer: string) => void) | null = null;
  onMatch: ((message: MatchReply) => void) | null = null;

  /** A private match replaces public hosting, including any automatic re-registration. */
  match(message: MatchRequest): void {
    this.hosting = null;
    this.send(message);
  }

  onSignal: ((from: string, data: unknown) => void) | null = null;
  /** Joiner side: the room being joined was withdrawn (its host disconnected). */
  onGone: ((room: string) => void) | null = null;
  /** The room was registered (also after re-registering on reconnect; the code changes). */
  onHosted: ((room: string, code: string) => void) | null = null;
  /**
   * The room registered again automatically after a reconnect was refused (for example `rooms`: the network filled
   * up meanwhile). The client no longer remembers the room; register it again with `host()` when you want it listed.
   * Without this the room would just be missing from the list.
   */
  onRehostRefused: ((reason: RefuseReason) => void) | null = null;
  /** The service told this game's limits (after every connect). */
  onLimits: ((limits: GameLimits) => void) | null = null;
  /**
   * The service closed the connection with `CLOSE.game`: it does not serve this game. Fires once; the client stops
   * reconnecting and {@link gameRefused} is `true` from then on. Lets a lobby that only `watch()`es (and so never sees
   * a request fail with `game`) tell the player.
   */
  onGameRefused: (() => void) | null = null;

  rooms: RoomInfo[] = [];
  connected = false;
  /**
   * This game's limits as last told by the service (it answers each `hello` with them); `null` until the first
   * answer, or from a service too old to send them. Kept across reconnects.
   */
  limits: GameLimits | null = null;

  private sock: SocketLike | null = null;
  private closed = false;
  private retry = RETRY_MIN_MS;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private pingTimer: ReturnType<typeof setInterval> | undefined;
  private pongTimer: ReturnType<typeof setTimeout> | undefined;
  private watching = false;
  private hosting: HostOptions | null = null;
  /** The automatic re-registration sent on this connection and not answered yet; the next `hosted` or `refused` is its answer. */
  private rehost: HostOptions | null = null;
  private roomState: { players: number; state: RoomState; seats?: number } | null = null;
  private waitOpen: { resolve: () => void; reject: (e: Error) => void }[] = [];
  private pending: { kind: 'host' | 'join'; initial: boolean; resolve: (v: { room: string; peer: string; code: string }) => void; reject: (e: Error) => void } | null = null;

  private readonly url: string;
  private readonly getSignalTicket: NetConfig['getSignalTicket'];
  private ticketRequest: AbortController | undefined;
  private readonly version: string;
  /** The version is text the service accepts; otherwise `hello` is never sent and requests fail with `text`. */
  private readonly versionOk: boolean;
  /** The game id is invalid or the service does not serve it: never (re)connect, fail every request with `game`. */
  private badGame: boolean;

  constructor(
    config: NetConfig,
    private readonly opts: SignalClientOptions,
  ) {
    this.url = signalEndpoint(config);
    this.getSignalTicket = config.getSignalTicket;
    this.version = config.version;
    this.versionOk = isText(config.version, 1);
    this.badGame = !GAME_ID.test(config.game);
    if (!this.badGame) this.open();
  }

  /** Resolves once connected (immediately if connected); rejects after `close()`. */
  ready(): Promise<void> {
    if (this.connected) return Promise.resolve();
    if (this.closed) return Promise.reject(new Error('closed'));
    if (this.badGame) return Promise.reject(new RefusedError('game'));
    return new Promise((resolve, reject) => this.waitOpen.push({ resolve, reject }));
  }

  watch(): void {
    this.watching = true;
    this.send({ t: 'watch' });
  }

  unwatch(): void {
    this.watching = false;
    this.send({ t: 'unwatch' });
  }

  /** Host a room (or register another one instead); resolves with the room id and room code. */
  async host(opts: HostOptions, retryOnDisconnect = true): Promise<{ room: string; code: string }> {
    return this.timed(async live => {
      // Checked before connecting or remembering the room: the service would refuse it every time
      if (!this.versionOk || !validHostText(opts)) throw new RefusedError('text');
      await this.ready();
      live();
      // Checked before remembering the room, so a size the service would refuse is never registered again on reconnect
      if (!validRoomSize(opts.max, this.limits)) throw new RefusedError('limits');
      const registration = this.hosting = { ...opts };
      this.roomState = null;
      try {
        const r = await this.request('host', { t: 'host', ...opts }, !retryOnDisconnect);
        return { room: r.room, code: r.code };
      } catch (e) {
        // Only an existing room should survive a transient registration failure.
        const transient = e instanceof RefusedError && (e.reason === 'disconnected' || e.reason === 'timeout');
        if (this.hosting === registration && (!transient || !retryOnDisconnect)) {
          this.hosting = null;
          // A timed-out host request may already have registered on this socket.
          if (transient) this.disconnect();
        }
        throw e;
      }
    });
  }

  /** A room is remembered for registration (it is registered again automatically after a reconnect). */
  get rehosting(): boolean {
    return this.hosting !== null;
  }

  /**
   * The automatic re-registration sent after a reconnect has not been answered yet: its outcome arrives through
   * `onHosted` or `onRehostRefused`, so registering the room again meanwhile would register it twice.
   */
  get rehostPending(): boolean {
    return this.rehost !== null;
  }

  /**
   * This game is not served: the service closed the connection with `CLOSE.game` (see {@link onGameRefused}), or the
   * configured game id is not a valid {@link GAME_ID}. Requests fail with `game` and the client never reconnects.
   */
  get gameRefused(): boolean {
    return this.badGame;
  }

  /**
   * Host: update the room's player count and state; `seats` is the capacity (defaults to the `max` given when hosting).
   * Values the service would drop (not whole numbers of at least 1, above the hosted `max`, or an unknown state) are
   * ignored here too: neither sent nor remembered for re-registration.
   */
  update(players: number, state: RoomState, seats?: number): void {
    if (!validUpdate({ players, state, seats }, this.hosting?.max ?? Infinity)) return;
    this.roomState = { players, state, seats };
    this.send({ t: 'update', players, state, seats });
  }

  /** Ask to join; resolves with the room id and the host's connection id, rejects with `RefusedError`. */
  async join(target: { room: string } | { code: string }, password?: string): Promise<{ room: string; peer: string }> {
    return this.timed(async live => {
      const t = target as { room?: string; code?: string };
      if (!this.versionOk || !validJoinText({ ...t, password })) throw new RefusedError('text');
      await this.ready();
      live();
      const r = await this.request('join', { t: 'join', ...target, password: password || undefined });
      return { room: r.room, peer: r.peer };
    });
  }

  /**
   * Bound a host / join request by REQUEST_MS (plus time for a verification already in progress): on expiry drop the pending
   * request and reject with `RefusedError('timeout')`. `live()` is called after the connection wait: once expired,
   * the request is not sent.
   */
  private timed<T>(run: (live: () => void) => Promise<T>): Promise<T> {
    const timeoutMs = this.ticketRequest ? TICKET_REQUEST_MS + REQUEST_MS : REQUEST_MS;
    let expired = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const live = (): void => {
      if (expired) throw new RefusedError('timeout');
    };
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        expired = true;
        const p = this.pending;
        this.pending = null;
        p?.reject(new RefusedError('timeout'));
        reject(new RefusedError('timeout'));
      }, timeoutMs);
    });
    const work = run(live);
    // After expiry nobody listens to work's own rejection (the dropped request)
    work.catch(() => {});
    return Promise.race([work, deadline]).finally(() => clearTimeout(timer));
  }

  signal(to: string, data: unknown): void {
    this.send({ t: 'signal', to, data });
  }

  /** Disconnect for good (when the match starts or the room is left). */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.ticketRequest?.abort();
    clearTimeout(this.retryTimer);
    this.stopPing();
    this.sock?.close();
    this.sock = null;
    this.setConnected(false);
    this.failPending();
    for (const w of this.waitOpen.splice(0)) w.reject(new Error('closed'));
  }

  private request(kind: 'host' | 'join', msg: ClientMsg, initial = false): Promise<{ room: string; peer: string; code: string }> {
    this.pending?.reject(new Error('superseded'));
    if (this.pending && (this.pending.initial || initial)) {
      // A superseded registration can still succeed. The socket owns that listing.
      this.pending = null;
      if (kind === 'join') this.hosting = null;
      this.disconnect();
      if (this.opts.reconnect === false && !this.closed) this.open();
    }
    return new Promise((resolve, reject) => {
      const request = this.pending = { kind, initial, resolve, reject };
      if (this.connected) this.send(msg);
      else void this.ready().then(() => { if (this.pending === request) this.send(msg); }, reject);
    });
  }

  private send(msg: ClientMsg): void {
    if (this.connected) this.sock?.send(JSON.stringify(msg));
  }

  private open(): void {
    if (!this.getSignalTicket) this.openSocket(this.opts.socket(this.url));
    else void this.openTicketed(this.getSignalTicket);
  }

  private async openTicketed(getTicket: NonNullable<NetConfig['getSignalTicket']>): Promise<void> {
    const request = new AbortController();
    this.ticketRequest = request;
    const deadline = new Promise<never>((_, reject) => {
      request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
    });
    const timeout = setTimeout(() => request.abort(), TICKET_REQUEST_MS);
    try {
      const ticket = await Promise.race([getTicket(this.url, request.signal), deadline]);
      request.signal.throwIfAborted();
      this.openSocket(this.opts.socket(this.url, [SIGNAL_TICKET_PROTOCOL, ticket]));
    } catch (error) {
      if (this.closed) return;
      if (error instanceof RefusedError && error.reason === 'game') return this.refuseGame();
      this.onTicketError?.();
      this.scheduleRetry();
    } finally {
      clearTimeout(timeout);
      this.ticketRequest = undefined;
      request.abort();
    }
  }

  private scheduleRetry(): void {
    if (this.closed || this.opts.reconnect === false) return;
    this.retryTimer = setTimeout(() => this.open(), this.retry);
    this.retry = Math.min(RETRY_MAX_MS, this.retry * 2);
  }

  private openSocket(s: SocketLike): void {
    // Closed while the factory made the socket
    if (this.closed) return s.close();
    this.sock = s;
    s.onopen = () => {
      this.retry = RETRY_MIN_MS;
      this.setConnected(true);
      // `onStatus` closed the client
      if (this.sock !== s) return;
      if (this.versionOk) this.send({ t: 'hello', version: this.version });
      if (this.watching) this.send({ t: 'watch' });
      this.startPing();
      for (const w of this.waitOpen.splice(0)) w.resolve();
      // Register the room again after a reconnect (the code changes; reported through onHosted)
      if (this.hosting && !this.pending) {
        const st = this.roomState;
        this.rehost = this.hosting;
        this.send({ t: 'host', ...this.hosting });
        if (st) this.send({ t: 'update', ...st });
      }
    };
    s.onmessage = text => { if (this.sock === s) this.receive(text); };
    s.onclose = code => {
      if (this.sock !== s) return;
      this.sock = null;
      this.rehost = null;
      this.stopPing();
      if (code === CLOSE.game) this.badGame = true;
      this.setConnected(false);
      if (code === CLOSE.game) {
        this.refuseGame();
        return;
      }
      this.failPending();
      this.scheduleRetry();
    };
  }

  private refuseGame(): void {
    this.badGame = true;
    this.hosting = null;
    this.failPending('game');
    for (const w of this.waitOpen.splice(0)) w.reject(new RefusedError('game'));
    this.onGameRefused?.();
  }

  private receive(text: string): void {
    if (text === PONG) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
      return;
    }
    let m: ServerMsg;
    try {
      m = JSON.parse(text) as ServerMsg;
    } catch {
      return;
    }
    switch (m.t) {
      case 'started':
      case 'bound':
      case 'returning':
      case 'resuming':
      case 'authority':
      case 'match-error':
        this.onMatch?.(m);
        break;
      case 'limits':
        this.limits = m.limits;
        this.onLimits?.(m.limits);
        break;
      case 'rooms':
        this.rooms = m.list;
        this.onRooms?.(m.list);
        break;
      case 'hosted':
        // The service answers in order: while a re-registration is unanswered, this answer is its own
        if (this.rehost) this.rehost = null;
        else if (this.pending?.kind === 'host') {
          const p = this.pending;
          this.pending = null;
          p.resolve({ room: m.room, code: m.code, peer: '' });
        }
        this.onHosted?.(m.room, m.code);
        break;
      case 'joining':
        if (this.pending?.kind === 'join') {
          const p = this.pending;
          this.pending = null;
          p.resolve({ room: m.room, peer: m.peer, code: '' });
        }
        break;
      case 'refused':
        if (this.rehost) {
          // An explicit refusal: stop registering the room (as after a refused host()), unless a newer host() replaced it
          if (this.hosting === this.rehost) this.hosting = null;
          this.rehost = null;
          this.onRehostRefused?.(m.reason);
        } else if (this.pending) {
          const p = this.pending;
          this.pending = null;
          p.reject(new RefusedError(m.reason));
        }
        break;
      case 'peer':
        this.onPeer?.(m.peer);
        break;
      case 'signal':
        this.onSignal?.(m.from, m.data);
        break;
      case 'gone':
        this.onGone?.(m.room);
        break;
    }
  }

  private failPending(reason: SignalReason = 'disconnected'): void {
    const p = this.pending;
    this.pending = null;
    p?.reject(new RefusedError(reason));
  }

  private setConnected(v: boolean): void {
    if (this.connected === v) return;
    this.connected = v;
    this.onStatus?.(v);
  }

  private disconnect(): void {
    const s = this.sock;
    if (!s) return;
    const cb = s.onclose;
    s.onclose = null;
    s.close();
    cb?.();
  }

  private startPing(): void {
    this.stopPing();
    this.pingTimer = setInterval(() => {
      this.sock?.send(PING);
      if (this.pongTimer === undefined) {
        this.pongTimer = setTimeout(() => {
          // No answer for too long: treat it as a disconnect and reconnect
          this.disconnect();
        }, PONG_WAIT_MS);
      }
    }, PING_MS);
  }

  private stopPing(): void {
    clearInterval(this.pingTimer);
    clearTimeout(this.pongTimer);
    this.pingTimer = undefined;
    this.pongTimer = undefined;
  }
}
