/**
 * The experiment behind the page: several clients of one match, each with its own world and its own scheduler,
 * on one simulated room. No DOM and no timers, so the same actions at the same times always give the same run.
 */
import { connectAsyncMatch, connectMatch, type Match, type MatchChannel, type MatchEvent } from '@pocketrts/lockstep/kit';
import { Simulation } from './simulation.js';
import { Network } from './network.js';
import { FIELD_H, FIELD_W, World, codec, type Command } from './world.js';

/** Length of one lab step (ms). */
const TICK_MS = 20;
const AUTOPILOT_MS = 2000;
/** Shorter than the package defaults so every outcome shows within seconds. Every client uses the same values. */
export const OPTIONS = { stallMs: 5000, silentMs: 5000, migrateMs: 2000 };

export type LogKind = 'action' | 'info' | 'good' | 'bad';
export interface LogEntry { at: number; kind: LogKind; text: string }

export interface Client {
  readonly id: number;
  readonly world: World;
  readonly match: Omit<Match<Command>, 'ready'>;
  readonly simulation?: Simulation;
  frozen: boolean;
  /** The last comparison the host made of this client's checksum. Null for the host itself. */
  check: { turn: number; matches: boolean } | null;
  /** It has been out of the match at least once. */
  wasAway: boolean;
  /** Why its last return attempt failed, until the next one connects. */
  failure: string | null;
}

export const name = (id: number): string => `Client ${'ABCDEFGH'[id]}`;

const LEFT: Record<Extract<MatchEvent, { type: 'disconnected' }>['reason'], string> = {
  left: 'left the match',
  link: 'lost its connection',
  desync: 'was dropped: its checksum differs from the host',
  stall: 'was dropped for holding everyone up',
  load: 'did not load in time',
  isolated: 'could reach nobody after becoming host',
  hidden: 'was in the background too long',
  frozen: 'was frozen too long',
};
const FAILED: Record<Extract<MatchEvent, { type: 'resume-failed' }>['reason'], string> = {
  unavailable: 'the host does not admit it',
  history: 'the missed turns are no longer available',
  snapshot: 'the snapshot could not be used',
  desync: 'its checksum differs from the host. The next attempt loads a full snapshot',
  timeout: 'recovery took too long',
  'host-changed': 'the host changed meanwhile',
};

export class Lab {
  readonly net: Network;
  readonly clients: Client[];
  /** Newest first. */
  readonly log: LogEntry[] = [];
  autopilot = true;
  /** Clients the host must not readmit. Every client applies it, because any of them can become host. */
  readonly barred = new Set<number>();
  private rest = 0;
  private orders = 0;

  constructor(size = 3, asyncPeers: readonly number[] = []) {
    this.net = new Network(size);
    this.clients = this.net.open().map((channel, id) => this.join(id, channel, asyncPeers.includes(id)));
    this.note('info', `Match started. ${name(0)} is the host.`);
  }

  get now(): number { return this.net.now; }

  get host(): Client | null { return this.net.host === null ? null : this.clients[this.net.host]; }

  /** The match as the others see it: the host's world, or the most advanced one while there is no host. */
  get reference(): Client {
    return this.host ?? this.clients.reduce((a, b) => (b.match.slot > a.match.slot ? b : a));
  }

  /** Whoever steers this seat in the running match, whatever the client itself believes. */
  controller(id: number): 'player' | 'computer' {
    return this.reference.world.ships[id].ai ? 'computer' : 'player';
  }

  /** Slots this client still has to run to reach the running match. */
  behind(id: number): number {
    return Math.max(0, this.reference.match.slot - this.clients[id].match.slot);
  }

  advance(ms: number): void {
    for (this.rest += ms; this.rest >= TICK_MS; this.rest -= TICK_MS) {
      for (const c of this.clients) if (!c.frozen) c.simulation?.deliver();
      this.net.advance(TICK_MS);
      for (const c of this.clients) if (!c.frozen) c.match.frame(TICK_MS);
      if (this.autopilot && this.now % AUTOPILOT_MS === 0) this.patrol();
    }
  }

  move(id: number, x: number, y: number): boolean {
    return !this.clients[id].frozen && this.clients[id].match.submit({ kind: 'move', p: id, x, y });
  }

  cut(id: number): void {
    if (!this.net.connected(id)) return;
    this.note('action', `Cut the network of ${name(id)}.`);
    this.net.cut(id);
  }

  async reconnect(id: number): Promise<void> {
    const { match } = this.clients[id];
    if (match.stage !== 'offline') return;
    this.note('action', `Reconnect ${name(id)}.`);
    try {
      await match.reconnect(() => this.net.reconnect(id));
    } catch (e) {
      this.note('bad', `${name(id)} could not connect: ${(e as Error).message}.`);
    }
  }

  setFrozen(id: number, frozen: boolean): void {
    const c = this.clients[id];
    if (c.frozen === frozen) return;
    this.note('action', frozen ? `Freeze ${name(id)}, as a busy page.` : `${name(id)} runs again.`);
    c.frozen = frozen;
    this.net.freeze(id, frozen);
  }

  setLatency(id: number, ms: number): void {
    this.net.latency[id] = ms;
    this.note('action', `Latency of ${name(id)}: ${ms ? `+${ms} ms each way` : 'none'}.`);
  }

  setBarred(id: number, barred: boolean): void {
    if (barred) this.barred.add(id);
    else this.barred.delete(id);
    this.note('action', `${name(id)} ${barred ? 'may no longer' : 'may'} take its seat back.`);
  }

  /** Change a world behind the scheduler's back. Offline, it spoils what the client would resume from. */
  corrupt(id: number): void {
    const ship = this.clients[id].world.ships[id];
    ship.x = (ship.x + 7) % FIELD_W;
    ship.dist += 7;
    this.note('action', `Corrupt the world of ${name(id)}.`);
  }

  dispose(): void {
    for (const c of this.clients) c.match.dispose();
  }

  private patrol(): void {
    const id = this.orders++ % this.clients.length;
    const n = this.orders * 7919;
    this.move(id, 20 + (n % (FIELD_W - 40)), 20 + ((n >> 3) % (FIELD_H - 40)));
  }

  private note(kind: LogKind, text: string): void {
    this.log.unshift({ at: this.now, kind, text });
    if (this.log.length > 60) this.log.pop();
  }

  private join(id: number, channel: MatchChannel, asynchronous: boolean): Client {
    const world = new World(this.net.size);
    const rules = {
      ...codec,
      authorize: (from: number, c: Command) => c.kind === 'move' && c.p === from,
      takeover: (p: number): Command[] => [{ kind: 'takeover', p }],
      handback: (p: number): Command[] => [{ kind: 'handback', p }],
    };
    const options = {
      members: this.net.latency.map((_, i) => i),
      now: () => this.net.now,
      mayReturn: (p: number) => !this.barred.has(p),
      lockstep: OPTIONS,
    };
    const state = { id, world, frozen: false, check: null, wasAway: false, failure: null };
    let client: Client;
    if (asynchronous) {
      const match = connectAsyncMatch<Command>(channel, {
        ...rules,
        snapshot: { save: () => simulation.save(), restore: data => simulation.restore(data) },
      }, options);
      const simulation: Simulation = new Simulation(world, match);
      match.ready(simulation);
      client = { ...state, match, simulation };
    } else {
      const match = connectMatch<Command>(channel, {
        ...rules,
        step: commands => world.step(commands),
        checksum: () => world.checksum(),
        save: () => world.save(),
        restore: data => world.restore(data),
      }, options);
      match.ready();
      client = { ...state, match };
    }
    const { match } = client;
    match.onEvent = e => this.handle(client, e);
    return client;
  }

  private handle(c: Client, e: MatchEvent): void {
    const isHost = this.net.host === c.id;
    switch (e.type) {
      case 'disconnected':
        c.wasAway = true;
        c.failure = null;
        return this.note('bad', `${name(c.id)} ${LEFT[e.reason]}.`);
      case 'connected':
        c.check = null;
        c.failure = null;
        return this.note('info', `${name(c.id)} is connected, not in control. It resumes from ${e.from === 'retained' ? `frame ${c.match.slot}` : 'a full snapshot'}.`);
      case 'resume-failed':
        c.failure = FAILED[e.reason];
        return this.note('bad', `${name(c.id)} did not get its seat back: ${FAILED[e.reason]}.`);
      case 'dropped':
        if (isHost) this.note('info', `The computer takes over the seat of ${name(e.member)}.`);
        return;
      case 'returned':
        if (isHost) this.note('good', `${name(e.member)} is verified. Control goes back to its player.`);
        return;
      case 'host':
        if (e.member === c.id) this.note('info', `${name(c.id)} is the new host.`);
        return;
      case 'checked': {
        const target = this.clients[e.member];
        const recovering = target.match.stage !== 'playing';
        target.check = { turn: e.turn, matches: e.matches };
        if (!e.matches) this.note('bad', `Turn ${e.turn}: the checksum of ${name(e.member)} does not match.`);
        else if (recovering) this.note('good', `Turn ${e.turn}: the checksum of ${name(e.member)} matches.`);
      }
    }
  }
}
