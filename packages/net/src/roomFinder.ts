/**
 * Everything between opening an online lobby and holding a `RoomSession`: the room list, the connection to the
 * signaling service with its access tickets, and one attempt at a time to create or join a room.
 *
 * A finder uses a single signaling connection at a time, so a protected service verifies the player once for the list
 * and the room together. On success the session takes that connection over and the finder is finished: closing it
 * afterwards touches nothing. Until then every connection is the finder's to close.
 *
 * The service answers requests in order without naming them, and a host may still be shaking hands with an attempt that
 * was given up here. Such a connection is never used for another attempt; the finder opens a new one.
 */
import type { NetConfig } from './config.js';
import type { GameLimits, RoomInfo } from './protocol.js';
import { JoinError, createRoom, joinRoom, type JoinReason, type RoomSession } from './room.js';
import { SignalClient, type HostOptions } from './signalClient.js';
import type { LinkFactory, SocketFactory, SocketLike } from './transport.js';

/**
 * - `verifying`: waiting for `NetConfig.getSignalTicket`, possibly for the player
 * - `connecting`: opening the connection
 * - `online`: connected
 * - `offline`: no connection, see `problem`. Tries again by itself except after `game`
 * - `closed`: a room took over, or `close()` was called. Final
 */
export type FinderStage = 'verifying' | 'connecting' | 'online' | 'offline' | 'closed';

/**
 * Why there is no connection. `verification`: no access ticket. `unreachable`: the service could not be reached.
 * `disconnected`: an established connection dropped. `game`: the service does not serve this game.
 */
export type FinderProblem = 'verification' | 'unreachable' | 'disconnected' | 'game';

/**
 * Why an attempt failed: a {@link JoinReason}, a {@link FinderProblem} when it was still waiting for the connection, or
 * `error` for an unexpected exception.
 */
export type EntryFailureReason = JoinReason | FinderProblem | 'error';

export type RoomRequest =
  | { kind: 'create'; room: HostOptions }
  | { kind: 'join'; target: { room: string } | { code: string }; name: string; password?: string };

export interface EntryFailure {
  reason: EntryFailureReason;
  /** The attempt that failed, for example to repeat it with a password. */
  request: RoomRequest;
  /** For `link`: the member that could not be reached, if known. */
  member?: string;
  /** What was thrown, if anything. */
  error?: unknown;
}

export interface RoomFinderOptions {
  config: NetConfig;
  /** `webSocketFactory` in browsers. */
  socket: SocketFactory;
  /** `rtcLinkFactory(config.iceServers)` in browsers. */
  links: LinkFactory;
  /**
   * In a room. The session and its signaling connection belong to the game from this call on: open its channels before
   * awaiting anything. The finder is `closed` and reports nothing more.
   */
  entered(session: RoomSession, request: RoomRequest): void;
  /**
   * The attempt failed; another can start right away. Not called after `cancel` or `close`, nor when `onStatus` already
   * closed the finder.
   */
  failed(failure: EntryFailure): void;
  /**
   * Longest time (ms) to open a connection before reporting `unreachable`, not counting verification. The connection is
   * not given up and can still succeed. Default 10000.
   */
  connectMs?: number;
}

interface Attempt {
  request: RoomRequest;
  abort: AbortController;
  /** False while it waits for the connection. */
  sent: boolean;
}

/** Failures that can leave an answer or a handshake of the attempt under way on its connection. */
const UNSETTLED: readonly EntryFailureReason[] = ['timeout', 'closed', 'link', 'host-left', 'join-timeout', 'error'];

export class RoomFinder {
  /** `stage`, `problem`, `pending`, `listed` or `limits` changed. May run synchronously. */
  onStatus = (): void => {};
  /** A room list arrived. */
  onRooms = (): void => {};

  private current: FinderStage = 'connecting';
  private why: FinderProblem | null = null;
  private client: SignalClient | null = null;
  private list: readonly RoomInfo[] = [];
  private fresh = false;
  private known: GameLimits | null = null;
  private attempt: Attempt | null = null;
  private timer?: ReturnType<typeof setTimeout>;
  /** Identifies the connection whose events still count. */
  private round: object | null = null;
  private readonly connectMs: number;

  /** Connects at once. Set `onStatus` and `onRooms` right after; the first change arrives later. */
  constructor(private readonly options: RoomFinderOptions) {
    const { connectMs = 10_000 } = options;
    if (!Number.isFinite(connectMs) || connectMs <= 0) throw new RangeError('connectMs must be finite and positive');
    this.connectMs = connectMs;
    this.connect();
  }

  get stage(): FinderStage { return this.current; }
  /** Why the latest connection failed or ended. Kept during automatic tries, null once online or connecting on request. */
  get problem(): FinderProblem | null { return this.why; }
  /** The attempt under way. */
  get pending(): RoomRequest | null { return this.attempt?.request ?? null; }
  /** The last room list received. It can be outdated unless `listed`. */
  get rooms(): readonly RoomInfo[] { return this.list; }
  /** `rooms` comes from the present connection. */
  get listed(): boolean { return this.fresh; }
  /** This game's limits as last told by the service. */
  get limits(): GameLimits | null { return this.known; }

  /**
   * Create a room. False if an attempt is under way or the finder is closed. While connecting, the attempt waits for the
   * connection and fails with it. While offline it connects again first.
   */
  create(room: HostOptions): boolean {
    return this.start({ kind: 'create', room: { ...room } });
  }

  /** Join a listed room or one by its code. Starts under the same conditions as `create`. */
  join(target: { room: string } | { code: string }, name: string, password?: string): boolean {
    return this.start({ kind: 'join', target, name, password });
  }

  /**
   * Stop the attempt without reporting a failure; a room it still reaches is left at once. An attempt already sent takes
   * its connection with it, so the finder connects (and verifies) again. False if there is none.
   */
  cancel(): boolean {
    const { attempt } = this;
    if (!attempt) return false;
    this.attempt = null;
    if (attempt.sent) this.connect();
    attempt.abort.abort();
    this.onStatus();
    return true;
  }

  /** Connect now instead of waiting for the next automatic try. False unless `offline`, or during an attempt. */
  retry(): boolean {
    if (this.current !== 'offline' || this.attempt) return false;
    this.connect();
    this.onStatus();
    return true;
  }

  /** Leave the lobby: stop the attempt and disconnect. Without effect once a room was entered. */
  close(): void {
    if (this.current === 'closed') return;
    const { attempt } = this;
    this.attempt = null;
    this.current = 'closed';
    this.fresh = false;
    this.disconnect();
    attempt?.abort.abort();
  }

  private start(request: RoomRequest): boolean {
    if (this.current === 'closed' || this.attempt) return false;
    const attempt: Attempt = (this.attempt = { request, abort: new AbortController(), sent: false });
    // A client whose game is refused fails the request by itself, and a new one would be refused again
    if (this.current === 'online' || this.client!.gameRefused) void this.run(attempt);
    else if (this.current === 'offline') this.connect();
    this.onStatus();
    return true;
  }

  private async run(attempt: Attempt): Promise<void> {
    attempt.sent = true;
    const { request, abort } = attempt;
    const { config, links } = this.options;
    const deps = { signal: this.client!, links, version: config.version };
    let session: RoomSession;
    try {
      session = request.kind === 'create'
        ? await createRoom(deps, request.room)
        : await joinRoom(deps, request.target, request.name, request.password, abort.signal);
    } catch (error) {
      if (this.attempt === attempt) this.fail(attempt, error instanceof JoinError ? error.reason : 'error', error);
      return;
    }
    if (this.attempt !== attempt) return session.leave();
    this.attempt = null;
    this.current = 'closed';
    this.fresh = false;
    this.detach();
    this.options.entered(session, request);
  }

  private fail(attempt: Attempt, reason: EntryFailureReason, error?: unknown): void {
    this.attempt = null;
    if (attempt.sent && UNSETTLED.includes(reason)) this.connect();
    this.onStatus();
    if (this.stage === 'closed') return;
    this.options.failed({ reason, request: attempt.request, member: error instanceof JoinError ? error.member : undefined, error });
  }

  /** Replace the connection. Reports nothing itself. */
  private connect(): void {
    this.disconnect();
    this.why = null;
    this.fresh = false;
    const round = (this.round = {});
    const live = () => this.round === round;
    const { config, socket } = this.options;
    const getTicket = config.getSignalTicket;
    const client = new SignalClient({
      ...config,
      getSignalTicket: getTicket && ((endpoint, signal) => {
        if (live()) this.opening('verifying');
        // Closed by the status callback: a provider may listen only for a later abort
        return signal.aborted ? Promise.reject(signal.reason) : getTicket(endpoint, signal);
      }),
    }, {
      socket: (url, protocols) => {
        const inner = socket(url, protocols);
        let dropped = false;
        const outer: SocketLike = {
          send: text => inner.send(text),
          close: () => {
            dropped = true;
            inner.close();
          },
          onopen: null, onmessage: null, onclose: null,
        };
        inner.onopen = () => outer.onopen?.();
        inner.onmessage = text => outer.onmessage?.(text);
        inner.onclose = code => {
          outer.onclose?.(code);
          // The client reports only the end of a connection that had opened
          if (!dropped && live() && this.current === 'connecting') this.offline('unreachable');
        };
        if (live()) this.opening('connecting');
        return outer;
      },
    });
    this.client = client;
    if (client.gameRefused) {
      this.current = 'offline';
      this.why = 'game';
      return;
    }
    client.onStatus = connected => {
      if (connected) this.online();
      else this.offline(client.gameRefused ? 'game' : 'disconnected');
    };
    client.onTicketError = () => this.offline('verification');
    client.onGameRefused = () => this.offline('game');
    client.onLimits = limits => {
      this.known = limits;
      this.onStatus();
    };
    client.onRooms = list => {
      const first = !this.fresh;
      this.list = list;
      this.fresh = true;
      if (first) this.onStatus();
      if (live()) this.onRooms();
    };
    client.watch();
  }

  /** Stop listening to the connection without closing it. */
  private detach(): SignalClient | null {
    const { client } = this;
    clearTimeout(this.timer);
    this.round = this.client = null;
    if (!client) return null;
    // `onGameRefused` stays: a session that took the client over has set its own
    client.onStatus = client.onTicketError = client.onLimits = client.onRooms = null;
    client.unwatch();
    return client;
  }

  private disconnect(): void {
    const client = this.detach();
    if (!client) return;
    client.onGameRefused = null;
    client.close();
  }

  /** The connection starts a try, its first or a repeated one. */
  private opening(stage: 'verifying' | 'connecting'): void {
    clearTimeout(this.timer);
    this.current = stage;
    if (stage === 'connecting') this.timer = setTimeout(() => this.offline('unreachable'), this.connectMs);
    // Null while `connect` runs, whose caller reports
    if (this.client) this.onStatus();
  }

  private online(): void {
    clearTimeout(this.timer);
    this.current = 'online';
    this.why = null;
    if (this.attempt && !this.attempt.sent) void this.run(this.attempt);
    this.onStatus();
  }

  private offline(problem: FinderProblem): void {
    if (this.current === 'offline' && this.why === problem) return;
    clearTimeout(this.timer);
    this.current = 'offline';
    this.why = problem;
    this.fresh = false;
    const { attempt } = this;
    if (attempt && !attempt.sent) this.fail(attempt, problem);
    else this.onStatus();
  }
}
