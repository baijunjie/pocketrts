import type { Channel } from './channels.js';
import { HostState } from './hostState.js';

export type LobbySeat<D = never> =
  | { kind: 'open' | 'closed' }
  | { kind: 'human'; data?: D; member: number; color: number; alliance: number; ready: boolean }
  | { kind: 'ai'; data?: D; color: number; alliance: number; profile: string };

export interface Lobby<S, D = never> {
  seats: LobbySeat<D>[];
  spectators: number[];
  revision: number;
  settings: S;
  phase: 'room' | 'playing' | 'results';
}

export interface LobbyRules<S, D = never> {
  capacity: number;
  settings: S;
  isSettings(value: unknown): value is S;
  /** Allow a seated player to switch to watching. Defaults to true. Overflow still joins as spectators. */
  allowSpectate?: boolean;
  /** Default accepts any nonempty profile. */
  isProfile?(profile: string): boolean;
  /** Optional game data for occupied seats. Omit to forbid data on requests and broadcasts. */
  seatData?: {
    initial(index: number, member: number | null): D;
    valid(value: unknown, index: number, member: number | null): value is D;
  };
  /** Adapt settings when occupants change. Default leaves settings untouched. */
  fitSettings?(settings: S, occupied: number): S;
  /** Default clears everyone. Changed clears new, moved or edited seats only. */
  invalidate?(before: Lobby<S, D>, after: Lobby<S, D>, reason: 'members' | LobbyRequest<unknown, unknown>['type']): 'all' | 'changed';
  /** Additional cross-field validation. Defaults to accepting every structurally valid setup. */
  validate?(state: Lobby<S, D>): boolean;
  /** Extra game restrictions, default none. */
  canStart?(state: Lobby<S, D>): boolean;
}

export type LobbyRequest<S, D = never> =
  | { type: 'seat'; index: number }
  | { type: 'spectate' | 'start' | 'finish' | 'back' }
  | { type: 'ready'; ready: boolean; host: number; revision: number }
  | ([D] extends [never] ? never : { type: 'data'; index: number; data: D })
  | { type: 'team'; index: number; color: number; alliance: number }
  | { type: 'ai'; index: number; profile: string }
  | { type: 'open' | 'close'; index: number }
  | { type: 'settings'; settings: S };

function occupied<D>(seat: LobbySeat<D>): seat is Extract<LobbySeat<D>, { color: number }> {
  return seat.kind === 'human' || seat.kind === 'ai';
}

const id = (n: number): boolean => Number.isSafeInteger(n) && n >= 0;

export function isLobby<S, D = never>(value: unknown, rules: LobbyRules<S, D>): value is Lobby<S, D> {
  const state = value as Lobby<S, D>;
  if (!state || !id(state.revision) || !Array.isArray(state.seats) || state.seats.length !== rules.capacity ||
      !Array.isArray(state.spectators) || !state.spectators.every(id) ||
      !['room', 'playing', 'results'].includes(state.phase) || !rules.isSettings(state.settings)) return false;
  const members = new Set(state.spectators), colors = new Set<number>();
  if (members.size !== state.spectators.length) return false;
  for (const [i, seat] of state.seats.entries()) {
    if (!seat || typeof seat !== 'object' || (seat.kind !== 'human' && 'member' in seat)) return false;
    if (!occupied(seat) && 'data' in seat) return false;
    if (seat.kind === 'open' || seat.kind === 'closed') continue;
    if (!occupied(seat) || !id(seat.color) || seat.color >= rules.capacity || colors.has(seat.color) || !id(seat.alliance)) return false;
    colors.add(seat.color);
    if (seat.kind === 'human' && !id(seat.member)) return false;
    if (rules.seatData ? !rules.seatData.valid(seat.data, i, seat.kind === 'human' ? seat.member : null)
      : 'data' in seat) return false;
    if (seat.kind === 'ai') {
      if (typeof seat.profile !== 'string' || !seat.profile || (rules.isProfile && !rules.isProfile(seat.profile))) return false;
    } else {
      if (members.has(seat.member) || typeof seat.ready !== 'boolean') return false;
      members.add(seat.member);
    }
  }
  return rules.validate?.(state) ?? true;
}

function initialData<S, D>(rules: LobbyRules<S, D> | undefined, index: number, member: number | null) {
  return rules?.seatData ? { data: rules.seatData.initial(index, member) } : {};
}

function revise<S, D>(before: Lobby<S, D>, next: Lobby<S, D>, reason: 'members' | LobbyRequest<unknown, unknown>['type'],
  rules?: LobbyRules<S, D>): Lobby<S, D> {
  if (rules?.fitSettings && next.seats.filter(occupied).length !== before.seats.filter(occupied).length) {
    next.settings = rules.fitSettings(next.settings, next.seats.filter(occupied).length);
  }
  if (rules?.invalidate?.(before, next, reason) !== 'changed') return clearReady(next);
  return { ...next, revision: next.revision + 1, seats: next.seats.map((s, i) =>
    s.kind === 'human' && before.seats[i] !== s ? { ...s, ready: false } : s) };
}

function clearReady<S, D = never>(state: Lobby<S, D>): Lobby<S, D> {
  return { ...state, revision: state.revision + 1, seats: state.seats.map(s => s.kind === 'human' ? { ...s, ready: false } : s) };
}

function freeColor<D>(seats: LobbySeat<D>[]): number {
  const used = new Set(seats.filter(occupied).map(s => s.color));
  let color = 0;
  while (used.has(color)) color++;
  return color;
}

export function seatOf<S, D = never>(state: Lobby<S, D>, member: number): number {
  return state.seats.findIndex(s => s.kind === 'human' && s.member === member);
}

/** Reconcile only in the room. A match keeps its original roster through disconnections. */
export function reconcileLobby<S, D = never>(state: Lobby<S, D>, members: Iterable<number>, rules?: LobbyRules<S, D>): Lobby<S, D> {
  if (state.phase !== 'room') return state;
  const present = new Set(members);
  for (const member of present) if (!id(member)) throw new TypeError('members must be nonnegative safe integers');
  const seats = state.seats.map((s): LobbySeat<D> =>
    s.kind === 'human' && !present.has(s.member) ? { kind: 'open' } : s);
  const spectators = state.spectators.filter(m => present.has(m));
  const known = new Set(spectators);
  for (const seat of seats) if (seat.kind === 'human') known.add(seat.member);
  for (const member of present) {
    if (known.has(member)) continue;
    const i = seats.findIndex(s => s.kind === 'open');
    if (i < 0) spectators.push(member);
    else seats[i] = { ...initialData(rules, i, member), kind: 'human', member, color: freeColor(seats), alliance: i, ready: false };
  }
  const changed = seats.some((s, i) => s !== state.seats[i]) || spectators.length !== state.spectators.length
    || spectators.some((m, i) => m !== state.spectators[i]);
  if (!changed) return state;
  const next = revise(state, { ...state, seats, spectators }, 'members', rules);
  if (rules && !isLobby(next, rules)) throw new TypeError('membership changes must produce a valid lobby');
  return next;
}

export function createLobby<S, D = never>(rules: LobbyRules<S, D>, members: Iterable<number>): Lobby<S, D> {
  if (!Number.isSafeInteger(rules.capacity) || rules.capacity < 1) throw new RangeError('capacity must be a positive integer');
  const state = reconcileLobby<S, D>({
    seats: Array.from({ length: rules.capacity }, () => ({ kind: 'open' })),
    phase: 'room', revision: 0, settings: rules.settings, spectators: [],
  }, members, rules);
  if (!isLobby(state, rules)) throw new TypeError('initial settings and member ids must be valid');
  return state;
}

export type StartBlocker = 'in-match' | 'no-player' | 'not-ready' | 'game-rules';

export function startBlocker<S, D = never>(state: Lobby<S, D>, host: number, rules: LobbyRules<S, D>): StartBlocker | null {
  if (state.phase !== 'room') return 'in-match';
  if (!state.seats.some(occupied)) return 'no-player';
  if (state.seats.some(s => s.kind === 'human' && s.member !== host && !s.ready)) return 'not-ready';
  return rules.canStart && !rules.canStart(state) ? 'game-rules' : null;
}

/** Host and sender come from the channel. Never take either from the request. */
export function reduceLobby<S, D = never>(state: Lobby<S, D>, host: number, from: number,
  req: LobbyRequest<S, NoInfer<D>>, rules: LobbyRules<S, D>): Lobby<S, D> | null {
  if (!req || typeof req !== 'object' || !id(host) || !id(from)) return null;
  const own = seatOf(state, from), admin = from === host;
  if (own < 0 && !state.spectators.includes(from)) return null;
  const checked = (candidate: Lobby<S, D>) => isLobby(candidate, rules) ? candidate : null;
  if (state.phase === 'playing') return admin && req.type === 'finish' ? checked({ ...state, phase: 'results' }) : null;
  if (state.phase === 'results') return admin && req.type === 'back' ? checked(clearReady({ ...state, phase: 'room' })) : null;
  const seats = state.seats.slice(), next = { ...state, seats };
  const index = 'index' in req && id(req.index) && req.index < seats.length ? req.index : -1;
  const target = seats[index], current = seats[own];
  switch (req.type) {
    case 'ready':
      if (current?.kind !== 'human' || typeof req.ready !== 'boolean' || req.host !== host || req.revision !== state.revision) return null;
      seats[own] = { ...current, ready: req.ready };
      return checked(next);
    case 'seat':
      if (target?.kind !== 'open') return null;
      seats[index] = current?.kind === 'human' ? current
        : { ...initialData(rules, index, from), kind: 'human', member: from, color: freeColor(seats), alliance: index, ready: false };
      if (own >= 0) seats[own] = { kind: 'open' };
      next.spectators = state.spectators.filter(m => m !== from);
      break;
    case 'spectate':
      if (own < 0 || rules.allowSpectate === false) return null;
      seats[own] = { kind: 'open' };
      next.spectators = [...state.spectators, from];
      break;
    case 'data':
      if (!rules.seatData || !target || !occupied(target) || (target.kind === 'ai' ? !admin : own !== index)) return null;
      seats[index] = { ...target, data: req.data };
      break;
    case 'team':
      if (!target || !occupied(target) || (target.kind === 'ai' ? !admin : own !== index)) return null;
      if (req.color === target.color && req.alliance === target.alliance) return null;
      seats[index] = { ...target, color: req.color, alliance: req.alliance };
      break;
    case 'ai':
      if (!admin || !target || (target.kind !== 'open' && target.kind !== 'ai')) return null;
      seats[index] = { ...(target.kind === 'ai' ? target : initialData(rules, index, null)), kind: 'ai', profile: req.profile, color: target.kind === 'ai' ? target.color : freeColor(seats),
        alliance: target.kind === 'ai' ? target.alliance : index };
      break;
    case 'open': case 'close':
      if (!admin || !target || target.kind === 'human') return null;
      seats[index] = { kind: req.type === 'open' ? 'open' : 'closed' };
      break;
    case 'settings':
      if (!admin || !rules.isSettings(req.settings)) return null;
      next.settings = req.settings;
      break;
    case 'start':
      return admin && !startBlocker(state, host, rules) ? checked(structuredClone({ ...state, phase: 'playing' as const })) : null;
    default: return null;
  }
  if (req.type === 'data' && !rules.seatData!.valid(req.data, index, target.kind === 'human' ? target.member : null)) return null;
  const revised = revise(state, next, req.type, rules);
  return isLobby(revised, rules) ? revised : null;
}

/** Keep one store for the channel's lifetime. On a fresh recovery session supply the original playing lobby. */
export function lobbyStore<S, D = never>(channel: Channel, rules: LobbyRules<S, D>, resume?: Lobby<S, D>): HostState<Lobby<S, D>, LobbyRequest<S, D>> {
  return store(channel, rules, resume);
}

export function store<S, D>(channel: Channel, rules: LobbyRules<S, D>, resume: Lobby<S, D> | undefined,
  policy?: { eligible?(member: number): boolean; waiting(state: Lobby<S, D>): boolean }) {
  const session = channel.session;
  if (resume && (resume.phase !== 'playing' || !isLobby(resume, rules))) throw new TypeError('resume must be a valid playing lobby');
  const eligible = (id: number) => policy?.eligible?.(id) ?? true;
  const members = () => [...session.members.keys()].filter(eligible);
  const align = (s: Lobby<S, D>) => reconcileLobby(s, members(), rules);
  return new HostState<Lobby<S, D>, LobbyRequest<S, D>>(channel, {
    initial: () => resume ?? createLobby(rules, members()),
    memberJoined: align, memberLeft: align,
    reconcile: align,
    reduce(s, from, req) {
      if (policy && (!session.members.has(from) || !eligible(from) || !req || typeof req !== 'object' ||
          !('host' in req) || req.host !== session.host || !('revision' in req) || req.revision !== s.revision)) return null;
      // Starting a session includes every transport member, even those still processing a removal.
      if (policy && req.type === 'start' && (policy.waiting(s) || members().length !== session.members.size)) return null;
      const next = reduceLobby(s, session.host, from, req, rules);
      return next?.phase === 'room' && s.phase === 'results' ? align(next) : next;
    },
    isState: (value): value is Lobby<S, D> => isLobby(value, rules),
  });
}
