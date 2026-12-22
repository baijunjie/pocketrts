import type { Channel } from './channels.js';
import { HostState } from './hostState.js';

export type LobbySeat =
  | { kind: 'open' | 'closed' }
  | { kind: 'human'; member: number; color: number; alliance: number; ready: boolean }
  | { kind: 'ai'; color: number; alliance: number; profile: string };

export interface Lobby<S> {
  seats: LobbySeat[];
  spectators: number[];
  revision: number;
  settings: S;
  phase: 'room' | 'playing' | 'results';
}

export interface LobbyRules<S> {
  capacity: number;
  settings: S;
  isSettings(value: unknown): value is S;
  /** Default accepts any nonempty profile. */
  isProfile?(profile: string): boolean;
  /** Extra game restrictions, default none. */
  canStart?(state: Lobby<S>): boolean;
}

export type LobbyRequest<S> =
  | { type: 'seat'; index: number }
  | { type: 'spectate' | 'start' | 'finish' | 'back' }
  | { type: 'ready'; ready: boolean; host: number; revision: number }
  | { type: 'team'; index: number; color: number; alliance: number }
  | { type: 'ai'; index: number; profile: string }
  | { type: 'open' | 'close'; index: number }
  | { type: 'settings'; settings: S };

function occupied(seat: LobbySeat): seat is Extract<LobbySeat, { color: number }> {
  return seat.kind === 'human' || seat.kind === 'ai';
}

const id = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

function valid<S>(state: Lobby<S>, rules: LobbyRules<S>): boolean {
  if (!state || !id(state.revision) || !Array.isArray(state.seats) || state.seats.length !== rules.capacity ||
      !Array.isArray(state.spectators) || !state.spectators.every(id) ||
      !['room', 'playing', 'results'].includes(state.phase) || !rules.isSettings(state.settings)) return false;
  const members = new Set(state.spectators), colors = new Set<number>();
  if (members.size !== state.spectators.length) return false;
  for (const seat of state.seats) {
    if (!seat) return false;
    if (seat.kind === 'open' || seat.kind === 'closed') continue;
    if (!occupied(seat) || !id(seat.color) || seat.color >= rules.capacity || colors.has(seat.color) || !id(seat.alliance)) return false;
    colors.add(seat.color);
    if (seat.kind === 'ai') {
      if (typeof seat.profile !== 'string' || !seat.profile || (rules.isProfile && !rules.isProfile(seat.profile))) return false;
    } else {
      if (!id(seat.member) || members.has(seat.member) || typeof seat.ready !== 'boolean') return false;
      members.add(seat.member);
    }
  }
  return true;
}

function clearReady<S>(state: Lobby<S>): Lobby<S> {
  return { ...state, revision: state.revision + 1, seats: state.seats.map(s => s.kind === 'human' ? { ...s, ready: false } : s) };
}

function freeColor(seats: LobbySeat[]): number {
  const used = new Set(seats.filter(occupied).map(s => s.color));
  let color = 0;
  while (used.has(color)) color++;
  return color;
}

export function seatOf<S>(state: Lobby<S>, member: number): number {
  return state.seats.findIndex(s => s.kind === 'human' && s.member === member);
}

/** Reconcile only in the room. A match keeps its original roster through disconnections. */
export function reconcileLobby<S>(state: Lobby<S>, members: Iterable<number>): Lobby<S> {
  if (state.phase !== 'room') return state;
  const present = new Set(members);
  const seats = state.seats.map((s): LobbySeat =>
    s.kind === 'human' && !present.has(s.member) ? { kind: 'open' } : s);
  const spectators = state.spectators.filter(m => present.has(m));
  const known = new Set(spectators);
  for (const seat of seats) if (seat.kind === 'human') known.add(seat.member);
  for (const member of present) {
    if (known.has(member)) continue;
    const i = seats.findIndex(s => s.kind === 'open');
    if (i < 0) spectators.push(member);
    else seats[i] = { kind: 'human', member, color: freeColor(seats), alliance: i, ready: false };
  }
  const changed = seats.some((s, i) => s !== state.seats[i]) || spectators.length !== state.spectators.length
    || spectators.some((m, i) => m !== state.spectators[i]);
  return changed ? clearReady({ ...state, seats, spectators }) : state;
}

export function createLobby<S>(rules: LobbyRules<S>, members: Iterable<number>): Lobby<S> {
  if (!Number.isSafeInteger(rules.capacity) || rules.capacity < 1) throw new RangeError('capacity must be a positive integer');
  const state = reconcileLobby<S>({
    seats: Array.from({ length: rules.capacity }, () => ({ kind: 'open' })),
    phase: 'room', revision: 0, settings: rules.settings, spectators: [],
  }, members);
  if (!valid(state, rules)) throw new TypeError('initial settings and member ids must be valid');
  return state;
}

export type StartBlocker = 'in-match' | 'no-player' | 'not-ready' | 'game-rules';

export function startBlocker<S>(state: Lobby<S>, host: number, rules: LobbyRules<S>): StartBlocker | null {
  if (state.phase !== 'room') return 'in-match';
  if (!state.seats.some(occupied)) return 'no-player';
  if (state.seats.some(s => s.kind === 'human' && s.member !== host && !s.ready)) return 'not-ready';
  return rules.canStart && !rules.canStart(state) ? 'game-rules' : null;
}

/** Host and sender come from the channel. Never take either from the request. */
export function reduceLobby<S>(state: Lobby<S>, host: number, from: number,
  req: LobbyRequest<S>, rules: LobbyRules<S>): Lobby<S> | null {
  if (!req || typeof req !== 'object') return null;
  const own = seatOf(state, from), admin = from === host;
  if (own < 0 && !state.spectators.includes(from)) return null;
  if (state.phase === 'playing') return admin && req.type === 'finish' ? { ...state, phase: 'results' } : null;
  if (state.phase === 'results') return admin && req.type === 'back' ? clearReady({ ...state, phase: 'room' }) : null;
  const seats = state.seats.slice(), next = { ...state, seats };
  const index = 'index' in req && id(req.index) && req.index < seats.length ? req.index : -1;
  const target = seats[index], current = seats[own];
  switch (req.type) {
    case 'ready':
      if (current?.kind !== 'human' || typeof req.ready !== 'boolean' || req.host !== host || req.revision !== state.revision) return null;
      seats[own] = { ...current, ready: req.ready };
      return next;
    case 'seat':
      if (target?.kind !== 'open') return null;
      seats[index] = current?.kind === 'human' ? current
        : { kind: 'human', member: from, color: freeColor(seats), alliance: index, ready: false };
      if (own >= 0) seats[own] = { kind: 'open' };
      next.spectators = state.spectators.filter(m => m !== from);
      break;
    case 'spectate':
      if (own < 0) return null;
      seats[own] = { kind: 'open' };
      next.spectators = [...state.spectators, from];
      break;
    case 'team':
      if (!target || !occupied(target) || (target.kind === 'ai' ? !admin : own !== index)) return null;
      if (req.color === target.color && req.alliance === target.alliance) return null;
      seats[index] = { ...target, color: req.color, alliance: req.alliance };
      break;
    case 'ai':
      if (!admin || !target || (target.kind !== 'open' && target.kind !== 'ai')) return null;
      seats[index] = { kind: 'ai', profile: req.profile, color: target.kind === 'ai' ? target.color : freeColor(seats),
        alliance: target.kind === 'ai' ? target.alliance : index };
      break;
    case 'open': case 'close':
      if (!admin || !target || target.kind === 'human') return null;
      seats[index] = { kind: req.type === 'open' ? 'open' : 'closed' };
      break;
    case 'settings':
      if (!admin) return null;
      next.settings = req.settings;
      break;
    case 'start':
      return admin && !startBlocker(state, host, rules) ? { ...state, phase: 'playing' } : null;
    default: return null;
  }
  return valid(next, rules) ? clearReady(next) : null;
}

/** Keep one store for the channel's lifetime. On a fresh recovery session supply the original playing lobby. */
export function lobbyStore<S>(channel: Channel, rules: LobbyRules<S>, resume?: Lobby<S>): HostState<Lobby<S>, LobbyRequest<S>> {
  const session = channel.session;
  if (resume && (resume.phase !== 'playing' || !valid(resume, rules))) throw new TypeError('resume must be a valid playing lobby');
  const align = (s: Lobby<S>) => reconcileLobby(s, session.members.keys());
  return new HostState<Lobby<S>, LobbyRequest<S>>(channel, {
    initial: () => resume ?? createLobby(rules, session.members.keys()),
    memberJoined: align, memberLeft: align,
    reconcile: (s, members) => reconcileLobby(s, members.keys()),
    reduce(s, from, req) {
      const next = reduceLobby(s, session.host, from, req, rules);
      return next?.phase === 'room' && s.phase === 'results' ? align(next) : next;
    },
    isState: (value): value is Lobby<S> => valid(value as Lobby<S>, rules),
  });
}
