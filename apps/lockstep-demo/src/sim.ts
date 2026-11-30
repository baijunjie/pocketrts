/**
 * Several peers of one match, all in this page. Each peer has its own `Lockstep`, its own world and its own view of
 * the room; they talk only through an in-memory network that delivers messages reliably and in order per pair,
 * after a delay. Nothing here imports `@pocketrts/net`: the scheduler needs only a `send` hook and to be told about
 * membership changes, which `Room` below plays the part of.
 *
 * The page can make a peer slow (latency), freeze it (it stops running and handling messages, as a page busy or in
 * the background), cut it off (its links close, as when the network drops), or corrupt its world (a desync).
 */
import { Lockstep, LockstepQueue, frameSteps, type DropReason, type LockstepMsg, type SelfDropReason } from '@pocketrts/lockstep';
import { FIELD_W, World, codec, type Command } from './world.js';

/** Simulation step (s); with the default turnTicks 3, one turn is 0.1 s (the default turnMs). */
const STEP = 1 / 30;
/** One-way delay every message takes before the peers' own latency is added. */
const BASE_MS = 20;
/** How long the room takes to notice a link closed (a connection layer's heartbeat timeout). */
const NOTICE_MS = 1500;
/**
 * Shorter than the package defaults so the demo shows the outcomes within seconds; every peer uses the same
 * values, as the scheduler requires.
 */
export const OPTIONS = { stallMs: 6000, silentMs: 6000, migrateMs: 3000 };

export interface Peer {
  readonly id: number;
  readonly ls: Lockstep;
  readonly world: World;
  /** The members this peer's room still lists, itself included. */
  readonly members: Set<number>;
  /** The host this peer's room believes in. */
  host: number;
  /** Extra one-way delay (ms) on every message to or from this peer. */
  latency: number;
  frozen: boolean;
  /** Cut off the network (its room notices shortly). */
  cut: boolean;
  /** Why this peer is out of the match (null while it plays). */
  out: string | null;
  readonly queue: LockstepQueue<Command>;
  /** Messages that arrived while frozen, handled when it thaws. */
  readonly inbox: [number, LockstepMsg][];
  /** Members whose links closed while frozen: its room notices when it thaws. */
  readonly lostWhileFrozen: number[];
  acc: number;
  /** The checksum this peer last reported to the host, with its turn. */
  lastCheck: { turn: number; value: number } | null;
}

export interface MatchHooks {
  /** Something a peer shows changed. */
  changed(): void;
  /** A line for the event log. */
  log(text: string): void;
}

export const dropText: Record<SelfDropReason, string> = {
  left: 'left or lost its connection',
  desync: 'was out of sync (checksum differed from the host\'s)',
  stall: 'held everyone up for too long',
  load: 'did not finish loading in time',
  isolated: 'took over as host, but nobody else reported, so it could not tell whether it was the one cut off',
  hidden: 'stayed in the background too long',
  frozen: 'froze for so long that the others may already have replaced or dropped it',
};

export class Match {
  readonly peers: Peer[] = [];
  /**
   * When each direction ("a>b") was closed, as a message sequence number: messages sent before that still arrive (a
   * transport flushes what it has already sent when it closes), later ones are discarded. A sequence number rather
   * than a time, because a scheduler sends a message and closes the link in the same millisecond (the host's
   * `kicked`, then the drop turn it applies at once). -Infinity when the network itself dropped them.
   */
  private readonly closedAt = new Map<string, number>();
  private sent = 0;
  /** Messages in flight per direction, in sending order. */
  private readonly inFlight = new Map<string, { seq: number; at: number; msg: LockstepMsg }[]>();
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();
  private ended = false;

  constructor(players: number, private readonly hooks: MatchHooks) {
    const ids = Array.from({ length: players }, (_, i) => i);
    for (const id of ids) this.peers.push(this.createPeer(id, ids));
    for (const p of this.peers) p.ls.ready(); // nothing to load in this world
  }

  private createPeer(id: number, ids: number[]): Peer {
    let peer!: Peer;
    const ls = new Lockstep(
      {
        self: id,
        host: 0,
        members: ids,
        // Players move only their own ship; system commands come from the host itself and are not authorized
        authorize: (from, data) => {
          const c = codec.decode(data);
          return c?.kind === 'move' && c.p === from;
        },
        // Runs on the host for every drop, and on a new host for the old host: no side effects here
        dropCommands: gone => [codec.encode({ kind: 'gone', id: gone })],
        now: () => performance.now(),
        options: OPTIONS,
      },
      {
        send: (to, msg) => {
          for (const t of to === 'all' ? [...peer.members].filter(m => m !== id) : [to]) this.send(id, t, msg);
        },
        dropped: (gone, reason: DropReason) => {
          // Only while it still reaches someone: a peer cut off alone also "drops" the members it lost
          if (peer.host === id && peer.members.size > 1) this.hooks.log(`Host ${name(id)}: ${name(gone)} ${dropText[reason]}; dropped.`);
          this.closeLink(id, gone, false);
        },
        selfDropped: reason => this.leave(peer, dropText[reason]),
        dropHost: () => {
          this.hooks.log(`${name(id)} stopped hearing from host ${name(peer.host)} and drops it.`);
          this.closeLink(id, peer.host, true);
        },
        status: () => this.hooks.changed(),
      },
    );
    peer = {
      id, ls, world: new World(ids.length), members: new Set(ids), host: 0, latency: 0, frozen: false, cut: false, out: null,
      queue: new LockstepQueue(ls, codec), inbox: [], lostWhileFrozen: [], acc: 0, lastCheck: null,
    };
    return peer;
  }

  private later(ms: number, fn: () => void): void {
    const t = setTimeout(() => {
      this.timers.delete(t);
      if (!this.ended) fn();
    }, ms);
    this.timers.add(t);
  }

  private send(from: number, to: number, msg: LockstepMsg): void {
    const key = `${from}>${to}`;
    if (this.closedAt.has(key)) return;
    const now = performance.now();
    let queue = this.inFlight.get(key);
    if (!queue) this.inFlight.set(key, (queue = []));
    // Never earlier than the message before it: lowering a latency must not let a message overtake older ones
    const at = Math.max(now + BASE_MS + this.peers[from].latency + this.peers[to].latency, queue.at(-1)?.at ?? 0);
    // Messages are plain JSON on a real transport: copy them, so no peer shares objects with another
    queue.push({ seq: this.sent++, at, msg: JSON.parse(JSON.stringify(msg)) as LockstepMsg });
    // Each timer delivers the head of the queue, not "its" message: timers due at the same moment may fire in any
    // order (browsers round delays to whole milliseconds), and the scheduler drops a turn that arrives out of order
    this.later(at - now, () => {
      const head = queue.shift();
      if (!head || head.seq >= (this.closedAt.get(key) ?? Infinity)) return;
      const p = this.peers[to];
      if (p.out) return;
      if (p.frozen) p.inbox.push([from, head.msg]);
      else p.ls.receive(from, head.msg);
    });
  }

  private close(a: number, b: number, at: number): void {
    for (const key of [`${a}>${b}`, `${b}>${a}`]) if (!this.closedAt.has(key)) this.closedAt.set(key, at);
  }

  /**
   * Close the link between a and b. The side that closed it already knows (`aKnows`: a dropped b by the scheduler's
   * verdict, or asked to drop its host); the other side's room notices after NOTICE_MS.
   */
  private closeLink(a: number, b: number, aKnows: boolean): void {
    this.close(a, b, this.sent);
    if (aKnows) this.lose(this.peers[a], b);
    else this.peers[a].members.delete(b);
    this.later(NOTICE_MS, () => this.lose(this.peers[b], a));
  }

  /** Peer p's room lost member `gone`: tell its scheduler, electing the smallest remaining id when it was the host. */
  private lose(p: Peer, gone: number): void {
    if (p.frozen) {
      p.lostWhileFrozen.push(gone);
      return;
    }
    if (p.out || !p.members.delete(gone)) return;
    if (gone === p.host) {
      p.host = Math.min(...p.members);
      this.hooks.log(`${name(p.id)} sees ${name(p.host)} as the new host.`);
      p.ls.hostChanged(p.host);
    } else {
      p.ls.memberLost(gone);
    }
    // Every other link closed: the scheduler would carry on as a match of one, which a game would end
    if (!p.out && p.members.size === 1) this.leave(p, 'can reach no other player, so it was cut off or dropped');
    this.hooks.changed();
  }

  /** This peer is out of the match: close all its links. */
  private leave(p: Peer, why: string): void {
    if (p.out) return;
    p.out = why;
    p.frozen = false;
    p.inbox.length = 0;
    p.lostWhileFrozen.length = 0;
    this.hooks.log(`${name(p.id)} is out: it ${why}.`);
    for (const m of [...p.members]) if (m !== p.id) this.closeLink(p.id, m, false);
    this.hooks.changed();
  }

  /** Cut a peer off the network: every link it has closes. */
  disconnect(p: Peer): void {
    if (p.out || p.cut) return;
    p.cut = true;
    this.hooks.log(`${name(p.id)} lost its connection.`);
    for (const m of [...p.members]) {
      if (m === p.id) continue;
      this.close(p.id, m, -Infinity);
      this.later(NOTICE_MS, () => {
        this.lose(this.peers[m], p.id);
        this.lose(p, m);
      });
    }
  }

  setFrozen(p: Peer, frozen: boolean): void {
    if (p.out || p.frozen === frozen) return;
    p.frozen = frozen;
    this.hooks.log(frozen ? `${name(p.id)} froze (busy page): it stops running and handling messages.` : `${name(p.id)} runs again.`);
    if (!frozen) {
      for (const [from, msg] of p.inbox.splice(0)) if (!p.out) p.ls.receive(from, msg);
      for (const gone of p.lostWhileFrozen.splice(0)) this.lose(p, gone);
    }
    this.hooks.changed();
  }

  /** Change this peer's world behind the scheduler's back: its next checksum differs from the host's. */
  corrupt(p: Peer): void {
    const ship = p.world.ships[p.id];
    if (p.out || !ship) return;
    ship.x = (ship.x + 7) % FIELD_W;
    ship.dist += 7;
    this.hooks.log(`${name(p.id)}'s world was changed locally; the host compares checksums every second.`);
    this.hooks.changed();
  }

  /** Issue a move for this peer's own ship. */
  move(p: Peer, x: number, y: number): void {
    if (!p.out && !p.frozen && p.world.ships[p.id]?.alive) p.queue.submit({ kind: 'move', p: p.id, x, y });
  }

  /** Advance every running peer by `dt` seconds of render time. */
  frame(dt: number): void {
    for (const p of this.peers) {
      if (p.out || p.frozen) continue;
      const ls = p.ls;
      ls.update();
      if (p.out) continue;
      const r = frameSteps(p.acc + dt, STEP, ls.available(), ls.options);
      p.acc = r.acc;
      for (let k = 0; k < r.steps && !p.out; k++) {
        const cmds = p.queue.take();
        if (!cmds) break;
        p.world.step(cmds);
        const n = ls.stepped();
        if (n !== null && ls.isCheckTurn(n)) {
          p.lastCheck = { turn: n, value: p.world.checksum() };
          ls.checksum(n, p.lastCheck.value);
        }
      }
    }
  }

  end(): void {
    this.ended = true;
    for (const t of this.timers) clearTimeout(t);
    this.timers.clear();
    for (const p of this.peers) p.ls.close();
  }
}

export const name = (id: number): string => `P${id}`;
