/**
 * Three clients of `@pocketrts/net` on a `MemoryNetwork`: a room with readiness and chat, then a private match whose
 * seats are covered while a client is away and returned after a check. No DOM.
 */
import {
  JoinError, MatchRecovery, ResumeError, SignalClient, channels, createRoom, joinRoom, resumeMatch,
  type Channel, type RecoveryFailure, type RoomDeps, type RoomSession,
} from '@pocketrts/net';
import { ChatGate, seatOf, startBlocker, type Lobby, type LobbyRules } from '@pocketrts/net/lobby/core';
import { connectLobby, connectSeats, type ReturnRefusal } from '@pocketrts/net/lobby/kit';
import { advance, checksum, isRace, tick, type Race } from './race.js';
import { MemoryNetwork } from './memoryNetwork.js';

const VERSION = 'simulated';
const CHAT_MAX = 80;
/** Failed attempts before a client gives up its seat, with growing waits: about 45 seconds. */
const MAX_FAILURES = 8;
/** Pace of the host's simulation (ms). */
const FRAME_MS = 250;
type Action = 'advance';

export type LogKind = 'action' | 'info' | 'good' | 'bad';
export interface LogEntry { at: number; kind: LogKind; text: string }

export const name = (i: number): string => `Client ${'ABC'[i]}`;

const rules: LobbyRules<string> = {
  capacity: 3, settings: 'Simulated room',
  isSettings: (v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 40,
  canStart: s => s.seats.filter(seat => seat.kind === 'human').length > 1,
  invalidate: () => 'changed',
};

const REFUSED: Record<ReturnRefusal, string> = {
  mismatch: 'its rebuilt game does not match the host',
  denied: 'the host does not admit it',
  unavailable: 'the host has no authority right now',
};

type LobbyKit = ReturnType<typeof connectLobby<string>>;
type SeatsKit = ReturnType<typeof connectSeats<Race, Action, string>>;

/** `out`: in no room. `joining`: opening a connection. `offline`: cut off from a match it can return to. */
export type ClientStage = 'out' | 'joining' | 'room' | 'match' | 'results' | 'offline';

export class Client {
  session: RoomSession | null = null;
  lobby: LobbyKit | null = null;
  seats: SeatsKit | null = null;
  /** The game as this client rebuilt it. */
  race: Race | null = null;
  readonly chat: { from: string; text: string }[] = [];
  joining = false;
  /** Rebuild the game wrongly from now on. */
  spoiled = false;
  /** Why the host refused to give its seat back. */
  refused: ReturnRefusal | null = null;
  /** It has lost its connection during this match. */
  wasAway = false;
  private setup: Lobby<string> | null = null;
  readonly recovery: MatchRecovery;
  private chatChannel: Channel | null = null;
  private sequence = 0;
  private abort: AbortController | null = null;
  private gate = new ChatGate(5, 4000, CHAT_MAX);

  constructor(readonly index: number, private readonly sim: Simulation) {
    const recovery = (this.recovery = new MatchRecovery({
      maxFailures: MAX_FAILURES,
      // Without a network an attempt could only time out
      open: async (ticket, signal) => {
        if (sim.net.down.has(index)) throw new ResumeError('unavailable');
        return resumeMatch(this.deps(), ticket, signal);
      },
      attach: session => this.attach(session, this.setup!),
      failed: reason => {
        sim.note('bad', `${name(index)} cannot return: ${FAILURES[reason]}.`);
        this.forget();
        sim.changed();
      },
    }));
    recovery.onStatus = () => {
      if (recovery.stage === 'waiting' && recovery.reason && !sim.net.down.has(index)) {
        sim.note('bad', `${name(index)} could not connect: ${REASONS[recovery.reason] ?? recovery.reason}. It tries again.`);
      }
      sim.changed();
    };
  }

  get stage(): ClientStage {
    if (this.joining || this.recovery.stage === 'connecting') return 'joining';
    if (!this.session) return this.canReturn ? 'offline' : 'out';
    const phase = this.lobby?.state?.phase;
    return phase === 'playing' ? 'match' : phase === 'results' ? 'results' : 'room';
  }

  /** It holds the ticket for its seat. */
  get canReturn(): boolean { return this.recovery.stage !== 'idle' && this.recovery.stage !== 'failed'; }

  get isHost(): boolean { return !!this.session && this.session.self === this.session.host; }

  get ready(): boolean {
    const seat = this.session && this.lobby?.state?.seats[seatOf(this.lobby.state, this.session.self)];
    return seat?.kind === 'human' && seat.ready;
  }

  /** This client's lane in the running or interrupted match, also after it gave up its seat. */
  get lane(): number {
    const setup = this.setup ?? this.sim.reference?.setup, member = this.sim.memberOf(this.index);
    return setup && member !== undefined ? seatOf(setup, member) : -1;
  }

  checksum(): number { return checksum(this.race); }

  private deps(): RoomDeps {
    return { signal: this.sim.signal(this.index), links: this.sim.net.linksOf(this.index), version: VERSION };
  }

  async create(): Promise<void> {
    await this.connect(deps => createRoom(deps, { name: 'Simulated room', hostName: name(this.index), max: 3 }));
  }

  async join(): Promise<void> {
    const code = this.sim.code;
    if (!code) return this.sim.note('bad', `${name(this.index)} has no room to join.`);
    await this.connect(deps => joinRoom(deps, { code }, name(this.index)));
  }

  /** The network is back: try again without waiting. */
  resume(): void {
    this.sim.net.restore(this.index);
    if (this.recovery.retry()) this.sim.note('action', `Reconnect ${name(this.index)} with its private ticket.`);
  }

  /** Stop trying to return. The computer keeps the seat. */
  giveUp(): void {
    this.sim.note('action', `${name(this.index)} gives up its seat.`);
    this.leave();
    this.sim.changed();
  }

  private async connect(open: (deps: RoomDeps) => Promise<RoomSession>): Promise<void> {
    if (this.joining || this.session) return;
    const abort = (this.abort = new AbortController());
    const deps = this.deps();
    const close = () => deps.signal.close();
    abort.signal.addEventListener('abort', close, { once: true });
    this.joining = true;
    this.sim.changed();
    try {
      const session = await open(deps);
      if (abort.signal.aborted) return session.leave();
      this.joining = false;
      this.attach(session);
    } catch (e) {
      close();
      if (abort.signal.aborted) return;
      this.joining = false;
      const reason = e instanceof JoinError ? e.reason : String(e);
      this.sim.note('bad', `${name(this.index)} could not connect: ${REASONS[reason] ?? reason}.`);
    } finally {
      abort.signal.removeEventListener('abort', close);
      if (this.abort === abort) this.abort = null;
    }
    this.sim.changed();
  }

  /** Open every channel before anything is awaited. */
  private attach(session: RoomSession, resume?: Lobby<string>): void {
    this.session = session;
    const mux = channels(session);
    const chat = (this.chatChannel = mux.channel('chat'));
    this.sequence = 0;
    this.gate = new ChatGate(5, 4000, CHAT_MAX);
    chat.onMessage = (from, m) => {
      const { text, seq } = (m ?? {}) as { text?: unknown; seq?: unknown };
      if (typeof text === 'string' && typeof seq === 'number' && this.gate.accept(from, text, performance.now(), seq)) {
        this.hear(session.members.get(from)?.name ?? `member ${from}`, text);
      }
    };
    chat.onMember = (id, joined) => {
      // A return is reported once the seat is given back. The number restarts with the new connection
      if (joined) this.gate.restartSequence(id);
      this.sim.changed();
    };
    chat.onHost = id => {
      if (id === session.self) this.sim.note('info', `${name(this.index)} is the new host.`);
      this.sim.changed();
    };
    chat.onCode = () => this.sim.changed();
    chat.onClosed = reason => {
      this.session = this.lobby = this.seats = null;
      this.chatChannel = null;
      this.refused = null;
      if (reason === 'left') this.forget();
      else {
        this.wasAway = true;
        this.sim.note('bad', `${name(this.index)} lost its connection.`);
        if (!this.recovery.lost(session, { retained: true })) this.forget();
      }
      this.sim.changed();
    };

    const lobby = connectLobby(mux.channel('room'), rules, {
      resume,
      match: {
        resumable: true,
        signal: () => this.sim.signal(this.index),
        enter: (setup, ticket) => {
          this.wasAway = false;
          this.play(session, setup);
          // A failed ticket closes the session, which is reported there
          ticket?.then(t => {
            if (this.session !== session) return;
            this.recovery.track(session, t);
          }, () => {});
        },
      },
    });
    this.lobby = lobby;
    if (resume) this.play(session, resume);
    lobby.onChange = state => {
      if (state.phase === 'room') {
        this.seats?.dispose();
        this.seats = null;
        this.forget();
      }
      this.sim.changed();
    };
    lobby.onStatus = () => this.sim.changed();
  }

  private play(session: RoomSession, setup: Lobby<string>): void {
    this.setup = setup;
    this.refused = null;
    const seats = connectSeats<Race, Action, string>(channels(session).channel('seats'), setup, {
      initial: { frame: 0, lanes: [0, 0, 0] },
      isData: isRace,
      reduce: (race, member) => advance(race, seatOf(setup, member)),
      apply: race => {
        this.race = this.spoiled ? { ...race, lanes: race.lanes.map((n, i) => (i ? n : n + 1)) } : race;
      },
      checksum: () => this.checksum(),
    }, { mayReturn: member => !this.sim.barred.has(member) });
    this.seats = seats;
    seats.onChange = () => {
      if (seats.status(session.self) === 'active') this.refused = null;
      this.sim.changed();
    };
    seats.onEvent = e => {
      const who = 'member' in e ? this.sim.nameOf(e.member) : '';
      if (e.type === 'returned' && e.member === session.self) this.recovery.returned(session);
      if (e.type === 'refused') {
        this.refused = e.reason;
        this.sim.note('bad', `${name(this.index)} did not get its seat back: ${REFUSED[e.reason]}.`);
      } else if (!seats.isHost || !this.sim.rules(this.index)) return this.sim.changed();
      else if (e.type === 'away') this.sim.note('info', `The computer takes over the seat of ${who}.`);
      else if (e.type === 'checked') {
        this.sim.note(e.matches ? 'good' : 'bad', `Revision ${e.revision}: the checksum of ${who} ${e.matches ? 'matches' : 'does not match'}.`);
      } else this.sim.note('good', `${who} is verified. Control goes back to its player.`);
      this.sim.changed();
    };
  }

  /** Host: one frame of the match, moving for every seat without a player. */
  tick(): void {
    const { seats, setup } = this;
    if (!seats?.isHost || !setup || this.stage !== 'match') return;
    seats.update((race, away) => tick(race, away.map(member => seatOf(setup, member))));
  }

  toggleReady(ready = !this.ready): void {
    if (this.lobby?.canEdit) this.lobby.request({ type: 'ready', ready });
  }

  say(text: string): void {
    const clean = text.trim().slice(0, CHAT_MAX);
    if (!this.session || !this.chatChannel || !clean) return;
    const seq = this.sequence++;
    if (!this.gate.accept(this.session.self, clean, performance.now(), seq)) {
      return this.sim.note('bad', `${name(this.index)} is sending too many messages.`);
    }
    this.chatChannel.send('all', { text: clean, seq });
    this.hear(name(this.index), clean);
  }

  private hear(from: string, text: string): void {
    this.chat.push({ from, text });
    if (this.chat.length > 20) this.chat.shift();
    this.sim.changed();
  }

  leave(): void {
    this.abort?.abort();
    this.joining = false;
    this.sim.net.restore(this.index);
    this.recovery.cancel();
    this.session?.leave();
    this.forget();
  }

  /** The match is over for this client: nothing to return to. */
  private forget(): void {
    this.recovery.finish();
    this.setup = this.race = this.refused = null;
    this.wasAway = false;
  }
}

const FAILURES: Record<RecoveryFailure, string> = {
  expired: 'the match no longer exists',
  version: 'the match runs another version',
  game: 'the service does not know the game',
  exhausted: 'it has tried too often',
  unrecoverable: 'its game could not be restored',
  error: 'something went wrong',
};

const REASONS: Record<string, string> = {
  expired: 'the match no longer exists',
  duplicate: 'its old connection has not closed yet',
  unavailable: 'there is no host right now',
  timeout: 'nobody answered in time',
  link: 'the direct links could not be opened',
  'no-room': 'the room is gone',
  playing: 'the match has already started',
};

export class Simulation {
  readonly net = new MemoryNetwork(3);
  readonly clients = [0, 1, 2].map(i => new Client(i, this));
  /** Newest first. */
  readonly log: LogEntry[] = [];
  /** Members the host must not readmit. Every client applies it, because any of them can become host. */
  readonly barred = new Set<number>();
  onChange = (): void => {};
  private readonly began = performance.now();
  private readonly timer = setInterval(() => this.host?.tick(), FRAME_MS);
  private starting = false;
  private ended = false;
  /** The client whose connections are being cut. */
  private failing: number | null = null;
  /** Member ids of the running match by client. */
  private readonly members = new Map<number, number>();

  async open(): Promise<void> {
    await this.clients[0].create();
    for (const c of this.clients.slice(1)) {
      if (this.ended) return;
      await c.join();
    }
    if (!this.ended) this.note('info', `${name(0)} opened a room. ${name(1)} and ${name(2)} joined with its code.`);
  }

  signal(client: number): SignalClient {
    return new SignalClient({ signalUrl: 'ws://simulated', game: 'demo', version: VERSION }, { socket: this.net.socketsOf(client) });
  }

  /** The client in charge, if any has authority. */
  get host(): Client | null {
    return this.clients.find(c => c.isHost && c.session!.canAdvance()) ?? null;
  }

  get code(): string | null {
    return this.clients.find(c => c.isHost && c.session!.code)?.session!.code ?? null;
  }

  /** Whoever plays this client's seat in the running match, as its host sees it. */
  controller(client: Client): 'player' | 'computer' {
    const reference = this.reference?.seats?.state;
    const member = this.memberOf(client.index);
    return reference && member !== undefined && reference.away.includes(member) ? 'computer' : 'player';
  }

  /** The client whose copy of the match counts: the host, or during an election any verified one. */
  get reference(): Client | null {
    return this.host ?? this.clients.find(c => c.stage === 'match' && c.seats?.status(c.session!.self) === 'active') ?? null;
  }

  memberOf(client: number): number | undefined { return this.members.get(client); }

  nameOf(member: number): string {
    for (const [client, id] of this.members) if (id === member) return name(client);
    return `member ${member}`;
  }

  setBarred(client: number, barred: boolean): void {
    const member = this.memberOf(client);
    if (member === undefined) return;
    if (barred) this.barred.add(member);
    else this.barred.delete(member);
    this.note('action', `${name(client)} ${barred ? 'may no longer' : 'may'} take its seat back.`);
  }

  /** Every player holds its ticket. Losing the host earlier would end the match for those without one. */
  get canCut(): boolean {
    return this.clients.every(c => c.stage !== 'match' || c.canReturn);
  }

  cut(client: number): void {
    this.note('action', `Cut the network of ${name(client)}.`);
    this.failing = client;
    this.net.cut(client);
    this.failing = null;
  }

  /** Every guest gets ready and the host starts. */
  start(): void {
    this.starting = true;
    this.advanceStart();
  }

  private advanceStart(): void {
    if (!this.starting) return;
    const host = this.host, state = host?.lobby?.state;
    const present = this.clients.filter(c => c.stage === 'room');
    // A client that has just joined can only answer once it holds the room's state
    for (const c of present) if (!c.isHost && !c.ready && !c.lobby?.pending) c.toggleReady(true);
    if (!host || !state || present.some(c => seatOf(state, c.session!.self) < 0)) return;
    if (startBlocker(state, host.session!.self, rules)) return;
    this.starting = false;
    this.members.clear();
    this.barred.clear();
    for (const c of this.clients) if (c.session) this.members.set(c.index, c.session.self);
    this.note('action', `${name(host.index)} starts the match. Each client holds a private ticket for its own seat.`);
    host.lobby!.request({ type: 'start' });
  }

  finish(): void {
    this.host?.lobby?.request({ type: this.host.stage === 'match' ? 'finish' : 'back' });
  }

  /** What a host decides while its own connections break is void: nobody is left to follow it. */
  rules(client: number): boolean { return this.failing !== client; }

  note(kind: LogKind, text: string): void {
    if (this.ended) return;
    this.log.unshift({ at: performance.now() - this.began, kind, text });
    if (this.log.length > 60) this.log.pop();
    this.onChange();
  }

  changed(): void {
    if (this.ended) return;
    this.advanceStart();
    this.onChange();
  }

  dispose(): void {
    this.ended = true;
    clearInterval(this.timer);
    for (const c of this.clients) c.leave();
    this.net.stop();
  }
}
