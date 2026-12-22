/**
 * Wire protocol between the signaling service and browsers (WebSocket text frames carrying JSON), plus limits.
 * Shared by the signaling service (`apps/signal`) and the client in this package. Dependency-free types, constants
 * and pure validation functions: no runtime dependencies, no environment access.
 *
 * Game identity is not part of any message: a client connects to `${signalUrl}/${game}`, and the service
 * keeps every game in its own lobby with its own {@link GameLimits}.
 */

export const SIGNAL_TICKET_PROTOCOL = 'pocketrts-signal-v1';

/** Room state: waiting in the lobby, or playing (a playing room accepts no more joins). */
export type RoomState = 'lobby' | 'playing';

/** One entry of the room list for a network. */
export interface RoomInfo {
  room: string;
  name: string;
  hostName: string;
  players: number;
  max: number;
  state: RoomState;
  version: string;
  locked: boolean;
}

/**
 * Why the service refused a request.
 * - `no-hello`: the connection has not sent `hello` yet
 * - `no-room`: no such room (or it was closed)
 * - `full`: the room is full
 * - `playing`: the room is playing
 * - `password`: wrong password
 * - `version`: the room runs a different version
 * - `rooms`: the network already has as many rooms as allowed (hosting refused, connection kept)
 * - `limits`: the room size asked for when hosting is outside this game's {@link GameLimits} (hosting refused,
 *   connection kept)
 * - `text`: a text field of `hello`, `host` or `join` (version, room name, host name, password, room id, room code)
 *   is empty where it must not be or longer than {@link LIMITS}.textLen (request refused, connection kept)
 */
export type RefuseReason = 'no-hello' | 'no-room' | 'full' | 'playing' | 'password' | 'version' | 'rooms' | 'limits' | 'text';

/** The service grants a lease on receipt. Clients count from sending, with a safety margin. */
export const MATCH_LEASE_MS = 12_000;
export const MATCH_MAX_SEATS = 12;

export interface ResumeTicket {
  match: string;
  self: number;
  token: string;
}

export type ResumeReason = 'expired' | 'duplicate' | 'version' | 'unavailable' | 'link' | 'timeout' | 'game' | 'cancelled';

export type MatchRequest =
  | { t: 'start-match'; self: number; ids: number[] }
  | { t: 'bind-match' | 'resume-match'; ticket: ResumeTicket }
  | { t: 'lease'; term: number; serial: number }
  | { t: 'claim'; term: number; serial: number }
  | { t: 'vacate' | 'activate'; id: number; peer?: string };

export type MatchReply =
  | { t: 'started'; tickets: ResumeTicket[] }
  | { t: 'bound'; ticket: ResumeTicket; host: number; term: number }
  | { t: 'returning'; peer: string; id: number }
  | { t: 'resuming'; peer: string; host: number; term: number }
  | { t: 'authority'; host: number; term: number; serial: number }
  | { t: 'match-error'; reason: ResumeReason };

/** Client → service. */
export type ClientMsg =
  | MatchRequest
  | { t: 'hello'; version: string }
  | { t: 'host'; name: string; hostName: string; max: number; password?: string }
  /**
   * players: how many places are taken; seats: how many places are offered (capacity). The list shows `seats`
   * as the maximum and treats the room as full when `players >= seats`; without `seats` the `max` given when
   * hosting is used.
   */
  | { t: 'update'; players: number; state: RoomState; seats?: number }
  | { t: 'watch' }
  | { t: 'unwatch' }
  | { t: 'join'; room?: string; code?: string; password?: string }
  | { t: 'signal'; to: string; data: unknown };

/** Service → client. */
export type ServerMsg =
  | MatchReply
  | { t: 'hosted'; room: string; code: string }
  | { t: 'rooms'; list: RoomInfo[] }
  | { t: 'peer'; peer: string }
  | { t: 'joining'; room: string; peer: string }
  | { t: 'refused'; reason: RefuseReason }
  /** This game's limits, sent in answer to every `hello` (older clients ignore it). */
  | { t: 'limits'; limits: GameLimits }
  | { t: 'signal'; from: string; data: unknown }
  /** The room was withdrawn (its host disconnected); sent to joiners still handshaking with that host. */
  | { t: 'gone'; room: string };

/** Heartbeat: the client sends PING periodically and the service answers PONG verbatim. The Workers entry answers it with an auto-response without waking the object. */
export const PING = 'ping';
export const PONG = 'pong';

/** Global transport safety limits, the same for every game. */
export const LIMITS = {
  /** Maximum bytes of one message (a handshake message holds one session description or one candidate; a few KB is enough). */
  msgBytes: 16 * 1024,
  /** Message rate per connection: token bucket capacity and refill per second; exceeding it disconnects. */
  burst: 40,
  perSecond: 10,
  /** Consecutive wrong passwords allowed per connection before it is disconnected. */
  passwordTries: 5,
  /** Maximum length of text fields (room name, host name, version, password, room id, room code), in UTF-16 code units. */
  textLen: 32,
} as const;

/** Per-game limits, configured on the signaling service for each game. */
export interface GameLimits {
  /** Largest room size a host may ask for. */
  maxPlayers: number;
  /** Smallest room size a host may ask for. */
  minPlayers: number;
  /** Rooms allowed per network key. */
  roomsPerNet: number;
}

export const DEFAULT_GAME_LIMITS: Readonly<GameLimits> = Object.freeze({
  maxPlayers: 8,
  minPlayers: 2,
  roomsPerNet: 8,
});

/** Valid game id: the last path segment of the signaling URL. */
export const GAME_ID = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Close codes used when the service disconnects a client (4000–4999 is the application range). */
export const CLOSE = {
  /** Malformed message. */
  protocol: 4000,
  /** Rate or size limit exceeded. */
  limit: 4001,
  /** Too many wrong passwords. */
  password: 4002,
  /**
   * The game named by the connection's path is not served here: the upgrade is accepted and closed at once, so a
   * browser can tell this apart from a network failure. Clients must not reconnect.
   */
  game: 4003,
} as const;

/** Room code: 6 characters, without the easily confused 0 O 1 I L. */
export const CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
export const CODE_LEN = 6;

/*
 * Content checks shared by the signaling service and the client, so both apply the same rules: the service refuses
 * (or, for `update`, drops) what fails them, and the client checks first and never sends it.
 */

/** Text the service accepts: a string of `min` to {@link LIMITS}.textLen UTF-16 code units. */
export function isText(v: unknown, min = 0): v is string {
  return typeof v === 'string' && v.length >= min && v.length <= LIMITS.textLen;
}

/** The text fields of a `host` the service accepts: a room name and host name that are not empty, an optional password. */
export function validHostText(m: { name: unknown; hostName: unknown; password?: unknown }): boolean {
  return isText(m.name, 1) && isText(m.hostName, 1) && isText(m.password ?? '');
}

/** The text fields of a `join` the service accepts (a missing field counts as empty). */
export function validJoinText(m: { room?: unknown; code?: unknown; password?: unknown }): boolean {
  return isText(m.room ?? '') && isText(m.code ?? '') && isText(m.password ?? '');
}

/**
 * A room size the service accepts when hosting: an integer within the game's limits. With `limits` `null` (not
 * known yet) only the integer check applies.
 */
export function validRoomSize(max: number, limits: Readonly<GameLimits> | null): boolean {
  return Number.isInteger(max) && (limits === null || (max >= limits.minPlayers && max <= limits.maxPlayers));
}

/** An `update` the service accepts: whole numbers of at least 1 within the hosted `max`, and a known room state. */
export function validUpdate(u: { players: number; state: string; seats?: number }, max: number): boolean {
  const count = (n: number): boolean => Number.isInteger(n) && n >= 1 && n <= max;
  return count(u.players) && (u.seats === undefined || count(u.seats)) && (u.state === 'lobby' || u.state === 'playing');
}
