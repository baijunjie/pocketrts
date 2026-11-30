import { describe, expect, it } from 'vitest';
import {
  DEFAULT_LOCKSTEP_OPTIONS, Lockstep, catchupSlots, frameSteps, lockstepOptions,
  type DropReason, type LockstepConfig, type LockstepMsg, type LockstepOptions, type SelfDropReason,
} from '../src/lockstep.js';

const {
  checkTurns: CHECK_TURNS, lagTurns: LAG_TURNS, lead: LEAD, maxFrameSteps: MAX_FRAME_STEPS, migrateMs: MIGRATE_MS,
  silentMs: SILENT_MS, staleMs: STALE_MS, stallMs: STALL_MS, turnBytes: TURN_BYTES, turnMs: TURN_MS, turnTicks: TURN_TICKS,
} = DEFAULT_LOCKSTEP_OPTIONS;
const CATCHUP_SLOTS = catchupSlots();

const DT = 1 / 30;
/** Pocket War's link heartbeat over `@pocketrts/net` in a match: a ping every second, lost after 10 s of silence. */
const PING_MS = 1000;
const LINK_MS = 10_000;
const LOAD_LINK_MS = DEFAULT_LOCKSTEP_OPTIONS.loadMs + 5000;
/** The member's frozen threshold: silentMs minus freezeMarginMs. */
const FREEZE_LIMIT_MS = DEFAULT_LOCKSTEP_OPTIONS.silentMs - DEFAULT_LOCKSTEP_OPTIONS.freezeMarginMs;
/** Marks a closed link in the simulated network's queue. */
const CLOSED = { k: 'closed' } as unknown as LockstepMsg;
const TAKEOVER = (team: number): string => `takeover:${team}`;
/** Pocket War's AI takeover expressed with the drop hook: the dropped member's side (if any) goes to the AI. */
const takeoverHook = (teamOf: (id: number) => number): LockstepConfig['dropCommands'] => id => {
  const team = teamOf(id);
  return team ? [TAKEOVER(team)] : [];
};

/**
 * An in-memory match: a few Lockstep peers, a fake network queued by delivery time, a fake clock, and each peer's
 * "simulation" (records the commands run in each slot).
 * The connection layer is simulated explicitly by tests: after `kill`, the other peers learn about it `detect` ms
 * later (the host through hostChanged, members through memberLost).
 */
class Sim {
  now = 0;
  readonly nodes = new Map<number, Node>();
  private queue: { at: number; from: number; to: number; m: LockstepMsg }[] = [];
  /** One-way broken pairs (from>to). */
  readonly cut = new Set<string>();
  readonly lag = new Map<number, number>();
  delay = 5;
  /**
   * Model the connection layer's links as Pocket War wires them over `@pocketrts/net`: a link closes when one side
   * hears nothing (no message, no ping) from the other for longer than LINK_MS, or when one side drops the other
   * (`dropHost`, `dropped`); the far side learns of the close after the messages already sent on it. A frozen peer
   * sends no pings and handles nothing until it thaws.
   */
  links = false;
  /** Peers that run their first frame after a thaw before handling what queued up (a timer firing first). */
  readonly updateFirst = new Set<number>();
  /** When each peer last sent a heartbeat (every PING_MS while not frozen). */
  private readonly pinged = new Map<number, number>();

  constructor(n: number, readonly teams: (id: number) => number = id => id + 1, readonly options?: Partial<LockstepOptions>) {
    const members = [...Array(n).keys()];
    for (const id of members) this.nodes.set(id, new Node(this, id, members));
  }

  /** Close the link between a and b: a learns at once, b after the messages already on their way. */
  close(a: number, b: number): void {
    if (this.cut.has(`${a}>${b}`)) return;
    this.cut.add(`${a}>${b}`).add(`${b}>${a}`);
    this.queue.push({ at: this.now + this.delay, from: a, to: b, m: CLOSED });
    this.nodes.get(a)!.lost(b);
  }

  send(from: number, to: number | 'all', m: LockstepMsg): void {
    const targets = to === 'all' ? [...this.nodes.keys()].filter(k => k !== from) : [to];
    for (const t of targets) {
      if (this.cut.has(`${from}>${t}`)) continue;
      // JSON round trip: only data travels, as on a real link; lag is a peer's extra send delay (a frozen page's
      // messages pile up and go out after it recovers)
      this.queue.push({ at: this.now + this.delay + (this.lag.get(from) ?? 0), from, to: t, m: JSON.parse(JSON.stringify(m)) });
    }
  }

  /** Advance ms: every 10 ms deliver due messages, update every peer and advance its simulation. */
  run(ms: number): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.now += 10;
      const due = this.queue.filter(q => q.at <= this.now);
      this.queue = this.queue.filter(q => q.at > this.now);
      for (const id of this.updateFirst) {
        const n = this.nodes.get(id)!;
        if (n.alive && !n.frozen && n.thawing) n.frame(0);
      }
      for (const n of this.nodes.values()) n.thawing = n.frozen;
      for (const q of due) {
        const n = this.nodes.get(q.to);
        // A frozen peer handles its messages after it thaws, in order
        if (n?.frozen) this.queue.push(q);
        else if (q.m === CLOSED) {
          if (n?.alive) n.lost(q.from);
        } else if (n?.alive && this.nodes.get(q.from)?.alive) n.ls.receive(q.from, q.m);
      }
      this.queue.sort((a, b) => a.at - b.at);
      if (this.links) this.heartbeats();
      for (const n of this.nodes.values()) if (n.alive && !n.frozen) n.frame(10);
    }
  }

  private heartbeats(): void {
    for (const n of this.nodes.values()) {
      if (!n.alive || n.frozen) continue;
      if (this.now - (this.pinged.get(n.id) ?? 0) >= PING_MS) this.pinged.set(n.id, this.now);
    }
    for (const n of this.nodes.values()) {
      if (!n.alive || n.frozen) continue;
      for (const id of [...n.view]) {
        // Pocket War relaxes the link timeout while its own scheduler is loading
        const limit = n.ls.phase === 'loading' ? LOAD_LINK_MS : LINK_MS;
        if (id !== n.id && this.now - (this.pinged.get(id) ?? 0) > limit) this.close(n.id, id);
      }
    }
  }

  /** A peer goes away: the others learn it from the "connection layer" detect ms later. */
  kill(id: number, detect = 50): void {
    this.nodes.get(id)!.alive = false;
    this.queue = this.queue.filter(q => q.from !== id);
    this.after(detect, () => {
      for (const n of this.nodes.values()) if (n.alive) n.lost(id);
    });
  }

  private timers: { at: number; fn: () => void }[] = [];
  after(ms: number, fn: () => void): void {
    this.timers.push({ at: this.now + ms, fn });
  }

  /** Run, handling timers meanwhile. */
  go(ms: number): void {
    const end = this.now + ms;
    while (this.now < end) {
      this.run(10);
      const due = this.timers.filter(t => t.at <= this.now);
      this.timers = this.timers.filter(t => t.at > this.now);
      for (const t of due) t.fn();
    }
  }

  alive(): Node[] {
    return [...this.nodes.values()].filter(n => n.alive && !n.dead);
  }

  start(): void {
    for (const n of this.nodes.values()) n.ls.ready();
    this.go(200);
  }
}

class Node {
  readonly ls: Lockstep;
  alive = true;
  /** The page is frozen: no frames, no messages handled (they wait), no heartbeats. */
  frozen = false;
  /** Frozen at the previous tick: the first tick after a thaw has not run yet. */
  thawing = false;
  dead: SelfDropReason | null = null;
  /** Commands run: [slot, command]. */
  readonly log: [number, string][] = [];
  slots = 0;
  acc = 0;
  /** How fast the device can simulate (1 is full speed); 0 is frozen. */
  speed = 1;
  private budget = 0;
  /** Members as this peer's connection layer sees them. */
  readonly view: Set<number>;
  readonly drops: [number, DropReason][] = [];
  /** Tamper with checksums (cause a desync). */
  skew = 0;

  constructor(private readonly sim: Sim, readonly id: number, members: number[]) {
    this.view = new Set(members);
    this.ls = new Lockstep(
      {
        self: id,
        host: 0,
        members,
        authorize: (from, d) => !d.startsWith('takeover') && d.startsWith(`${from}:`),
        dropCommands: takeoverHook(m => sim.teams(m)),
        now: () => sim.now,
        options: sim.options,
      },
      {
        send: (to, m) => sim.send(id, to, m),
        dropped: (m, reason) => {
          this.drops.push([m, reason]);
          if (sim.links) sim.close(id, m);
          this.view.delete(m);
        },
        selfDropped: reason => {
          this.dead = reason;
        },
        dropHost: () => (sim.links ? sim.close(id, this.ls.host) : this.lost(this.ls.host)),
        status: () => {},
      },
    );
  }

  frame(ms: number): void {
    if (this.dead) return;
    this.ls.update();
    // Frozen (the device cannot finish a single frame): no progress
    if (this.dead || this.speed === 0) return;
    const r = frameSteps(this.acc + ms / 1000, DT, this.ls.available());
    this.acc = r.acc;
    let steps = r.steps;
    // Slow device: at most 30 × speed steps per second (catching up cannot beat that)
    if (this.speed < 1) {
      this.budget += (ms / 1000) * 30 * this.speed;
      steps = Math.min(steps, Math.floor(this.budget));
      this.budget -= steps;
    }
    for (let k = 0; k < steps; k++) {
      const cmds = this.ls.take();
      if (!cmds) break;
      for (const c of cmds) this.log.push([this.slots, c]);
      this.slots++;
      const n = this.ls.stepped();
      if (n !== null && Lockstep.isCheckTurn(n)) this.ls.checksum(n, this.hash(n) + this.skew);
    }
  }

  hash(upTo: number): number {
    let h = 7;
    for (const [s, c] of this.log) if (s < (upTo + 1) * TURN_TICKS) for (const ch of `${s}${c}`) h = (h * 31 + ch.charCodeAt(0)) | 0;
    return h;
  }

  /** The connection layer learns that id disconnected. */
  lost(id: number): void {
    if (!this.view.delete(id)) return;
    if (id === this.ls.host) this.ls.hostChanged(Math.min(...this.view));
    else this.ls.memberLost(id);
  }

  cmd(text: string): void {
    this.ls.submit(`${this.id}:${text}`);
  }
}

/** Every peer's command history agrees (a shorter one is a prefix of the longest). */
function expectSameHistory(nodes: Node[]): void {
  const ref = nodes.reduce((a, b) => (a.log.length >= b.log.length ? a : b));
  for (const n of nodes) expect(n.log).toEqual(ref.log.slice(0, n.log.length));
}

describe('frameSteps', () => {
  it('normally follows accumulated time; without a turn it neither advances nor builds up debt', () => {
    expect(frameSteps(DT * 2.5, DT, 9)).toEqual({ steps: 2, acc: expect.closeTo(DT * 0.5, 9) });
    const starved = frameSteps(DT * 5, DT, 0);
    expect(starved.steps).toBe(0);
    expect(starved.acc).toBeLessThanOrEqual(DT);
  });

  it('takes extra steps to catch up above the threshold, capped per frame', () => {
    expect(frameSteps(DT, DT, CATCHUP_SLOTS + 6).steps).toBe(1 + 3);
    expect(frameSteps(DT, DT, 1000).steps).toBe(MAX_FRAME_STEPS);
  });
});

describe('Lockstep ordering', () => {
  it('loading: starts only after everyone is ready; cannot advance before', () => {
    const sim = new Sim(3);
    sim.go(100);
    expect(sim.nodes.get(1)!.ls.available()).toBe(0);
    sim.nodes.get(0)!.ls.ready();
    sim.nodes.get(1)!.ls.ready();
    sim.go(300);
    expect(sim.nodes.get(0)!.ls.phase).toBe('loading');
    sim.nodes.get(2)!.ls.ready();
    sim.go(300);
    for (const n of sim.nodes.values()) expect(n.ls.phase).toBe('running');
    expect(sim.nodes.get(1)!.slots).toBeGreaterThan(0);
  });

  it('every peer runs the same commands in the same order in the same slot, at least LEAD turns after issue', () => {
    const sim = new Sim(3);
    sim.start();
    const a = sim.nodes.get(1)!, b = sim.nodes.get(2)!, h = sim.nodes.get(0)!;
    const issued = a.slots;
    a.cmd('x');
    b.cmd('y');
    h.cmd('z');
    sim.go(50);
    a.cmd('x2');
    sim.go(1000);
    expectSameHistory([...sim.nodes.values()]);
    const cmds = h.log.map(e => e[1]);
    expect(cmds).toEqual(expect.arrayContaining(['1:x', '2:y', '0:z', '1:x2']));
    expect(cmds.indexOf('1:x')).toBeLessThan(cmds.indexOf('1:x2'));
    const at = h.log.find(e => e[1] === '1:x')![0];
    expect(at % TURN_TICKS).toBe(0);
    expect(Math.floor(at / TURN_TICKS)).toBeGreaterThanOrEqual(Math.floor(issued / TURN_TICKS) + LEAD);
    // Commands already seen in a turn are no longer kept
    expect((a.ls as unknown as { pending: unknown[] }).pending).toEqual([]);
  });

  it('the host rejects commands impersonating others and system commands from members', () => {
    const sim = new Sim(2);
    sim.start();
    const a = sim.nodes.get(1)!;
    a.ls.submit('0:fake');
    a.ls.submit('takeover:1');
    a.cmd('ok');
    sim.go(500);
    expect(sim.nodes.get(0)!.log.map(e => e[1])).toEqual(['1:ok']);
  });

  it('commands arriving across beats (latency above one beat) stay consistent', () => {
    const sim = new Sim(3);
    sim.delay = 140;
    sim.start();
    for (let k = 0; k < 10; k++) {
      sim.nodes.get(1 + (k % 2))!.cmd(`c${k}`);
      sim.go(37);
    }
    sim.go(1500);
    const all = [...sim.nodes.values()];
    expectSameHistory(all);
    expect(all[0].log.length).toBe(10);
  });
});

describe('Catch-up and waiting', () => {
  it('a peer that fell behind (slow for a while) catches up', () => {
    const sim = new Sim(2);
    sim.start();
    const a = sim.nodes.get(1)!;
    a.speed = 0;
    sim.go(500);
    const behind = sim.nodes.get(0)!.slots - a.slots;
    expect(behind).toBeGreaterThan(CATCHUP_SLOTS);
    a.speed = 1;
    sim.go(600);
    expect(Math.abs(sim.nodes.get(0)!.slots - a.slots)).toBeLessThanOrEqual(CATCHUP_SLOTS);
  });

  it('persistently slow device: the host halts for it and everyone sees the wait list; resumes when it catches up', () => {
    const sim = new Sim(3);
    sim.start();
    const slow = sim.nodes.get(2)!;
    slow.speed = 0;
    sim.go(2000);
    const h = sim.nodes.get(0)!;
    // The host does not get far ahead
    expect(h.ls.turn - slow.ls.turn).toBeLessThanOrEqual(LAG_TURNS + LEAD + 1);
    expect(h.ls.waiting).toEqual([2]);
    expect(sim.nodes.get(1)!.ls.waiting).toEqual([2]);
    slow.speed = 1;
    sim.go(3000);
    expect(h.ls.waiting).toEqual([]);
    expect(sim.nodes.get(1)!.ls.waiting).toEqual([]);
    expect(slow.dead).toBeNull();
  });

  it('slow device (below the beat rate): the match slows down with it instead of dropping it, consistent everywhere', () => {
    const sim = new Sim(3);
    sim.start();
    const slow = sim.nodes.get(2)!;
    slow.speed = 0.6;
    for (let k = 0; k < 8; k++) {
      sim.nodes.get(k % 3)!.cmd(`s${k}`);
      sim.go(600);
    }
    sim.go(STALL_MS + 1000);
    expect(slow.dead).toBeNull();
    const h = sim.nodes.get(0)!;
    expect(h.drops).toEqual([]);
    expect(h.ls.turn - slow.ls.turn).toBeLessThanOrEqual(LAG_TURNS + LEAD + 1);
    expectSameHistory([...sim.nodes.values()]);
    // Intermittent persistent lag also shows everyone whom we wait for
    expect(h.ls.waiting).toEqual([2]);
    expect(sim.nodes.get(1)!.ls.waiting).toEqual([2]);
  });

  it('a blocking member with no progress for long is dropped; its drop commands run (AI takeover) and others close its link', () => {
    const sim = new Sim(3);
    sim.start();
    const stuck = sim.nodes.get(2)!;
    stuck.speed = 0;
    sim.go(STALL_MS + 2000);
    expect(stuck.dead).toBe('stall');
    for (const id of [0, 1]) {
      const n = sim.nodes.get(id)!;
      expect(n.drops).toEqual([[2, 'stall']]);
      expect(n.log.map(e => e[1])).toContain(TAKEOVER(3));
    }
    expectSameHistory([sim.nodes.get(0)!, sim.nodes.get(1)!]);
    // Then advances as usual
    const t = sim.nodes.get(1)!.slots;
    sim.go(500);
    expect(sim.nodes.get(1)!.slots).toBeGreaterThan(t + 10);
  });
});

describe('Drops and checksums', () => {
  it('a joiner drops: the host announces it, AI takeover, the rest stay consistent', () => {
    const sim = new Sim(3);
    sim.start();
    sim.nodes.get(1)!.cmd('a');
    sim.go(300);
    sim.kill(2);
    sim.go(500);
    const rest = [sim.nodes.get(0)!, sim.nodes.get(1)!];
    for (const n of rest) expect(n.log.map(e => e[1])).toEqual(['1:a', TAKEOVER(3)]);
    expect(sim.nodes.get(1)!.drops).toEqual([[2, 'left']]);
    expectSameHistory(rest);
  });

  it('members not ready by the load timeout are dropped', () => {
    const sim = new Sim(3);
    sim.nodes.get(0)!.ls.ready();
    sim.nodes.get(1)!.ls.ready();
    sim.go(61_000);
    expect(sim.nodes.get(1)!.ls.phase).toBe('running');
    expect(sim.nodes.get(1)!.drops).toEqual([[2, 'load']]);
    expect(sim.nodes.get(2)!.dead).toBe('load');
  });

  it('a peer whose checksum differs from the host leaves with the reason; the others continue', () => {
    const sim = new Sim(3);
    sim.start();
    sim.nodes.get(2)!.skew = 1;
    sim.go(3000);
    expect(sim.nodes.get(2)!.dead).toBe('desync');
    expect(sim.nodes.get(1)!.drops).toEqual([[2, 'desync']]);
    expect(sim.nodes.get(1)!.dead).toBeNull();
    expectSameHistory([sim.nodes.get(0)!, sim.nodes.get(1)!]);
  });

  it('a page hidden longer than the drop threshold drops itself when it comes back', () => {
    const sim = new Sim(2);
    sim.start();
    const a = sim.nodes.get(1)!;
    a.ls.visibility(true);
    sim.now += SILENT_MS + 1;
    a.ls.visibility(false);
    expect(a.dead).toBe('hidden');
  });
});

describe('Host migration', () => {
  it('the host drops mid-broadcast: the new host fills turns, continues, takes over the old host; resent commands neither duplicate nor vanish', () => {
    const sim = new Sim(4);
    sim.start();
    sim.go(300);
    // Member 2 has a command not yet in a turn; 1 and 3 issue one each
    sim.nodes.get(1)!.cmd('p');
    sim.nodes.get(3)!.cmd('q');
    sim.go(110);
    sim.nodes.get(2)!.cmd('r');
    sim.go(20);
    // The host's next broadcasts only reach 3 (not 1 or 2), then it drops
    sim.cut.add('0>1').add('0>2');
    sim.go(TURN_MS * 2);
    expect(sim.nodes.get(3)!.ls['recv' as never]).toBeGreaterThan(sim.nodes.get(1)!.ls['recv' as never]);
    sim.kill(0);
    sim.go(MIGRATE_MS);
    for (const id of [1, 2, 3]) expect(sim.nodes.get(id)!.ls.host).toBe(1);
    sim.nodes.get(2)!.cmd('s');
    sim.go(1500);
    const rest = [1, 2, 3].map(id => sim.nodes.get(id)!);
    for (const n of rest) expect(n.dead).toBeNull();
    expectSameHistory(rest);
    const cmds = rest[0].log.map(e => e[1]);
    for (const c of ['1:p', '3:q', '2:r', '2:s', TAKEOVER(1)]) expect(cmds.filter(x => x === c)).toHaveLength(1);
    expect(rest.every(n => !n.ls.migrating)).toBe(true);
  });

  it('everyone sees "migrating" during migration, and it clears afterwards', () => {
    const sim = new Sim(3);
    sim.start();
    sim.kill(0, 2000);
    sim.go(2010);
    // 1 took over before 2's connection layer reported anything
    expect(sim.nodes.get(1)!.ls.isHost).toBe(true);
    sim.go(500);
    for (const id of [1, 2]) expect(sim.nodes.get(id)!.ls.migrating).toBe(false);
    expectSameHistory([sim.nodes.get(1)!, sim.nodes.get(2)!]);
  });

  it('the new host gets no report from a member: drops it after the timeout and continues', () => {
    const sim = new Sim(4);
    sim.start();
    sim.cut.add('3>1');
    sim.kill(0);
    sim.go(MIGRATE_MS + 1000);
    expect(sim.nodes.get(2)!.drops.map(d => d[0])).toContain(3);
    expect(sim.nodes.get(2)!.dead).toBeNull();
    expectSameHistory([sim.nodes.get(1)!, sim.nodes.get(2)!]);
  });

  it('the host goes silent (page in background) past the threshold: members treat it as gone and migrate', () => {
    const sim = new Sim(3);
    sim.start();
    // The host is still connected but says nothing
    sim.nodes.get(0)!.alive = false;
    sim.go(SILENT_MS + MIGRATE_MS);
    for (const id of [1, 2]) expect(sim.nodes.get(id)!.ls.host).toBe(1);
    const t = sim.nodes.get(2)!.slots;
    sim.go(500);
    expect(sim.nodes.get(2)!.slots).toBeGreaterThan(t);
  });

  it('only the link between self and the host broke: the self-proclaimed new host gets stale and drops itself; others continue', () => {
    const sim = new Sim(3);
    sim.start();
    // 1 and 0 lost each other: both connection layers report the other gone
    sim.cut.add('0>1').add('1>0');
    sim.nodes.get(1)!.lost(0);
    sim.nodes.get(0)!.lost(1);
    sim.go(STALE_MS + 500);
    expect(sim.nodes.get(1)!.dead).toBe('left');
    expect(sim.nodes.get(2)!.dead).toBeNull();
    expect(sim.nodes.get(2)!.ls.host).toBe(0);
    const t = sim.nodes.get(2)!.slots;
    sim.go(500);
    expect(sim.nodes.get(2)!.slots).toBeGreaterThan(t);
  });

  it('the new host stays silent through migration for silentMs: the member drops itself as left', () => {
    const sim = new Sim(3);
    sim.start();
    // Nothing from the new host (1) reaches 2
    sim.cut.add('1>2');
    sim.kill(0);
    sim.go(100);
    expect(sim.nodes.get(2)!.ls.host).toBe(1);
    expect(sim.nodes.get(2)!.ls.migrating).toBe(true);
    sim.go(SILENT_MS - 300);
    expect(sim.nodes.get(2)!.dead).toBeNull();
    sim.go(400);
    expect(sim.nodes.get(2)!.dead).toBe('left');
  });

  it('someone claims to be the new host first and we notice the old host left a bit later: accepted as usual', () => {
    const sim = new Sim(3);
    sim.start();
    sim.nodes.get(0)!.alive = false;
    sim.nodes.get(1)!.lost(0);
    sim.go(STALE_MS / 2);
    sim.nodes.get(2)!.lost(0);
    sim.go(1000);
    expect(sim.nodes.get(1)!.dead).toBeNull();
    expect(sim.nodes.get(2)!.dead).toBeNull();
    expect(sim.nodes.get(2)!.ls.host).toBe(1);
  });

  it('we never notice the old host leaving but it is silent: after STALE_MS it counts as gone and the new host is accepted', () => {
    const sim = new Sim(3);
    sim.start();
    sim.nodes.get(0)!.alive = false;
    sim.nodes.get(1)!.lost(0);
    sim.go(STALE_MS + 500);
    expect(sim.nodes.get(2)!.dead).toBeNull();
    expect(sim.nodes.get(2)!.ls.host).toBe(1);
    expect(sim.nodes.get(1)!.ls.migrating).toBe(false);
  });
});

describe('Agreed values and checksum beat', () => {
  it('3 ticks per turn (0.1 s), commands 2 turns late, compare every 10 turns, wait beyond 8 turns behind, drop after about 10 s without progress', () => {
    expect(TURN_TICKS).toBe(3);
    expect(TURN_MS).toBe(100);
    expect(LEAD).toBe(2);
    expect(CHECK_TURNS).toBe(10);
    expect(LAG_TURNS).toBe(8);
    expect(STALL_MS).toBe(10_000);
    expect(SILENT_MS).toBe(10_000);
  });

  it('check turns are the ends of turns 10, 20, 30... (numbers 9, 19, 29...)', () => {
    const checks = [...Array(40).keys()].filter(n => Lockstep.isCheckTurn(n));
    expect(checks).toEqual([9, 19, 29, 39]);
  });

  it('a long consistent run never reports a desync or drop, and every peer passes several check turns', () => {
    const sim = new Sim(3);
    sim.start();
    for (let k = 0; k < 20; k++) {
      sim.nodes.get(k % 3)!.cmd(`n${k}`);
      sim.go(150);
    }
    sim.go(1000);
    for (const n of sim.nodes.values()) {
      expect(n.dead).toBeNull();
      expect(n.drops).toEqual([]);
      expect(n.ls.turn).toBeGreaterThan(CHECK_TURNS * 3);
    }
    expectSameHistory([...sim.nodes.values()]);
  });

  it("the host's own commands run about 2 turns after issue", () => {
    const sim = new Sim(2);
    sim.start();
    sim.go(300);
    const h = sim.nodes.get(0)!;
    const before = h.slots;
    h.cmd('now');
    sim.go(800);
    const at = h.log.find(e => e[1] === '0:now')![0];
    const turns = Math.floor(at / TURN_TICKS) - Math.floor(before / TURN_TICKS);
    expect(turns).toBeGreaterThanOrEqual(LEAD);
    expect(turns).toBeLessThanOrEqual(LEAD + 1);
  });
});

describe('Command acceptance', () => {
  it('the same command (same member, same sequence) arriving twice runs once', () => {
    const sim = new Sim(2);
    sim.start();
    const h = sim.nodes.get(0)!;
    h.ls.receive(1, { k: 'cmd', s: 1, d: '1:dup' });
    h.ls.receive(1, { k: 'cmd', s: 1, d: '1:dup' });
    h.ls.receive(1, { k: 'cmd', s: 2, d: '1:next' });
    sim.go(800);
    expect(h.log.map(e => e[1])).toEqual(['1:dup', '1:next']);
  });

  it('commands from senders not in the match are ignored; malformed messages are ignored', () => {
    const sim = new Sim(2);
    sim.start();
    const h = sim.nodes.get(0)!;
    h.ls.receive(99, { k: 'cmd', s: 1, d: '99:x' });
    h.ls.receive(1, { k: 'cmd', s: 'x' as never, d: 1 as never });
    h.ls.receive(1, null as never);
    sim.go(500);
    expect(h.log).toEqual([]);
  });

  it('command data above the per-turn byte limit spills into later turns, all run in order', () => {
    const sim = new Sim(2);
    sim.start();
    const big = (c: string): string => `1:${c.repeat(TURN_BYTES * 0.7)}`;
    const a = sim.nodes.get(1)!;
    a.ls.submit(big('a'));
    a.ls.submit(big('b'));
    a.ls.submit(big('c'));
    sim.go(2000);
    const h = sim.nodes.get(0)!;
    expect(h.log.map(e => e[1][2])).toEqual(['a', 'b', 'c']);
    const turns = h.log.map(e => Math.floor(e[0] / TURN_TICKS));
    expect(new Set(turns).size).toBe(3);
    expectSameHistory([...sim.nodes.values()]);
  });

  it('after finish or close: no new commands accepted, no progress', () => {
    const sent: LockstepMsg[] = [];
    const ls = new Lockstep(
      { self: 1, host: 0, members: [0, 1], authorize: () => true, now: () => 0 },
      { send: (_to, m) => void sent.push(m), dropped: () => {}, selfDropped: () => {}, dropHost: () => {}, status: () => {} },
    );
    ls.submit('first');
    expect(sent.filter(m => m.k === 'cmd')).toHaveLength(1);
    ls.finish();
    ls.submit('after-finish');
    expect(sent.filter(m => m.k === 'cmd')).toHaveLength(1);
    const ls2 = new Lockstep(
      { self: 1, host: 0, members: [0, 1], authorize: () => true, now: () => 0 },
      { send: () => {}, dropped: () => {}, selfDropped: () => {}, dropHost: () => {}, status: () => {} },
    );
    ls2.receive(0, { k: 'go' });
    ls2.receive(0, { k: 'turn', t: { n: 0, c: [] } });
    expect(ls2.available()).toBe(TURN_TICKS);
    ls2.close();
    expect(ls2.available()).toBe(0);
    expect(ls2.take()).toBeNull();
  });
});

describe('Only the host decides', () => {
  it('"kicked" and drop announcements from non-hosts are void; a member cannot drop others itself', () => {
    const sim = new Sim(3);
    sim.start();
    const b = sim.nodes.get(1)!;
    b.ls.receive(2, { k: 'kicked', reason: 'left' });
    b.ls.drop(2, 'left');
    sim.go(500);
    expect(b.dead).toBeNull();
    expect(sim.nodes.get(2)!.dead).toBeNull();
    expect(b.ls.members.has(2)).toBe(true);
  });

  it('a member dropped by the host receives the reason code; unknown codes count as left', () => {
    const solo = (): { ls: Lockstep; got: SelfDropReason[] } => {
      const got: SelfDropReason[] = [];
      const ls = new Lockstep(
        { self: 1, host: 0, members: [0, 1], authorize: () => true, now: () => 0 },
        { send: () => {}, dropped: () => {}, selfDropped: r => void got.push(r), dropHost: () => {}, status: () => {} },
      );
      return { ls, got };
    };
    for (const r of ['left', 'desync', 'stall', 'load'] as const) {
      const { ls, got } = solo();
      ls.receive(0, { k: 'kicked', reason: r });
      expect(got).toEqual([r]);
    }
    const { ls, got } = solo();
    ls.receive(0, { k: 'kicked', reason: 'nope' as never });
    expect(got).toEqual(['left']);
  });

  it('a member without a side (spectator etc.) drops: only the drop is announced, the hook inserts no takeover', () => {
    const sim = new Sim(3, id => (id === 2 ? 0 : id + 1));
    sim.start();
    sim.kill(2);
    sim.go(500);
    expect(sim.nodes.get(1)!.drops).toEqual([[2, 'left']]);
    expect(sim.nodes.get(0)!.log.map(e => e[1])).toEqual([]);
  });

  it('a member drops while loading: the start is not blocked, the others start, AI takes over its side', () => {
    const sim = new Sim(3);
    sim.nodes.get(0)!.ls.ready();
    sim.nodes.get(1)!.ls.ready();
    sim.kill(2);
    sim.go(1000);
    for (const id of [0, 1]) expect(sim.nodes.get(id)!.ls.phase).toBe('running');
    expect(sim.nodes.get(1)!.drops).toEqual([[2, 'left']]);
    expect(sim.nodes.get(1)!.log.map(e => e[1])).toContain(TAKEOVER(3));
  });

  it("members see everyone's loading progress while loading", () => {
    const sim = new Sim(3);
    sim.nodes.get(0)!.ls.ready();
    sim.nodes.get(1)!.ls.ready();
    sim.go(1200);
    expect([...sim.nodes.get(1)!.ls.loaded].sort()).toEqual([0, 1]);
    expect(sim.nodes.get(2)!.ls.loaded.has(2)).toBe(false);
    sim.nodes.get(2)!.ls.ready();
    sim.go(500);
    for (const n of sim.nodes.values()) expect(n.ls.phase).toBe('running');
  });
});

describe('Consecutive host migrations', () => {
  it('the host drops and then the new host drops too: the next lowest id takes over, both sides go to the AI, consistent', () => {
    const sim = new Sim(4);
    sim.start();
    sim.nodes.get(2)!.cmd('keep');
    sim.go(200);
    sim.kill(0);
    sim.go(MIGRATE_MS);
    for (const id of [1, 2, 3]) expect(sim.nodes.get(id)!.ls.host).toBe(1);
    sim.kill(1);
    sim.go(MIGRATE_MS);
    for (const id of [2, 3]) expect(sim.nodes.get(id)!.ls.host).toBe(2);
    sim.nodes.get(3)!.cmd('later');
    sim.go(1500);
    const rest = [2, 3].map(id => sim.nodes.get(id)!);
    for (const n of rest) expect(n.dead).toBeNull();
    expectSameHistory(rest);
    const cmds = rest[0].log.map(e => e[1]);
    for (const c of ['2:keep', '3:later', TAKEOVER(1), TAKEOVER(2)]) expect(cmds.filter(x => x === c), c).toHaveLength(1);
  });

  it('two left and the host drops: the other takes over alone and keeps going', () => {
    const sim = new Sim(2);
    sim.start();
    sim.kill(0);
    sim.go(MIGRATE_MS);
    const b = sim.nodes.get(1)!;
    expect(b.ls.isHost).toBe(true);
    const t = b.slots;
    sim.go(1000);
    expect(b.slots).toBeGreaterThan(t + 10);
    expect(b.dead).toBeNull();
  });
});

describe('stale is honoured only right after becoming host through migration', () => {
  it('host from the start: ignores stale from any member and keeps ordering', () => {
    const sim = new Sim(3);
    sim.start();
    sim.send(1, 0, { k: 'stale' });
    sim.send(2, 0, { k: 'stale' });
    sim.go(500);
    expect(sim.nodes.get(0)!.dead).toBeNull();
    const t = sim.nodes.get(2)!.slots;
    sim.go(300);
    expect(sim.nodes.get(2)!.slots).toBeGreaterThan(t);
  });

  it('after migrating to host: only stale from members this migration waits for or heard from; not after SILENT_MS', () => {
    const sim = new Sim(4);
    sim.start();
    sim.kill(0);
    sim.go(MIGRATE_MS);
    const h = sim.nodes.get(1)!;
    expect(h.ls.isHost).toBe(true);
    // A sender not in the match (the old host) sends stale: ignored
    sim.nodes.get(0)!.alive = true;
    sim.send(0, 1, { k: 'stale' });
    sim.go(50);
    sim.nodes.get(0)!.alive = false;
    expect(h.dead).toBeNull();
    // Long after the migration, a member that reported sends it: ignored
    sim.go(SILENT_MS);
    sim.send(2, 1, { k: 'stale' });
    sim.go(50);
    expect(h.dead).toBeNull();
  });
});

describe('Several hosts drop at once', () => {
  it('the host and the next one drop together: the new host announces both and both sides go to the AI, consistent', () => {
    const sim = new Sim(4);
    sim.start();
    sim.nodes.get(3)!.cmd('x');
    sim.go(200);
    sim.kill(0, 50);
    sim.kill(1, 50);
    sim.go(MIGRATE_MS + 500);
    const rest = [2, 3].map(id => sim.nodes.get(id)!);
    for (const n of rest) {
      expect(n.dead).toBeNull();
      expect(n.ls.host).toBe(2);
    }
    sim.go(800);
    expectSameHistory(rest);
    const cmds = rest[1].log.map(e => e[1]);
    for (const c of [TAKEOVER(1), TAKEOVER(2), '3:x']) expect(cmds.filter(x => x === c), c).toHaveLength(1);
  });

  it('a member says goodbye and the host drops before announcing it: the new host announces it with the takeover', () => {
    const sim = new Sim(4);
    sim.start();
    // 3 says goodbye: non-hosts note it, host 0 drops before receiving it
    sim.nodes.get(3)!.alive = false;
    for (const id of [1, 2]) sim.nodes.get(id)!.lost(3);
    sim.kill(0, 10);
    sim.go(MIGRATE_MS + 800);
    const rest = [1, 2].map(id => sim.nodes.get(id)!);
    for (const n of rest) expect(n.dead).toBeNull();
    expectSameHistory(rest);
    const cmds = rest[0].log.map(e => e[1]);
    expect(cmds.filter(c => c === TAKEOVER(4))).toHaveLength(1);
    expect(cmds.filter(c => c === TAKEOVER(1))).toHaveLength(1);
  });
});

describe('The old host drops right after sending go', () => {
  it('go reached only some members: the others treat the new host\'s turn as go; a still-loading new host starts from running members\' progress', () => {
    const sim = new Sim(4);
    for (const n of sim.nodes.values()) n.ls.ready();
    // The host's go and opening turns only reach 3; 1 and 2 (the next host is 1) miss them
    sim.cut.add('0>1').add('0>2');
    sim.go(150);
    expect(sim.nodes.get(3)!.ls.phase).toBe('running');
    expect(sim.nodes.get(1)!.ls.phase).toBe('loading');
    sim.kill(0, 20);
    sim.go(MIGRATE_MS);
    const rest = [1, 2, 3].map(id => sim.nodes.get(id)!);
    for (const n of rest) {
      expect(n.dead).toBeNull();
      expect(n.ls.phase).toBe('running');
    }
    sim.nodes.get(2)!.cmd('go');
    sim.go(1500);
    expectSameHistory(rest);
    expect(rest[0].log.map(e => e[1])).toContain('2:go');
    expect(rest.every(n => n.drops.every(d => d[1] !== 'load'))).toBe(true);
  });
});

describe('Turn size and send failures', () => {
  it('per-command overhead counts toward the turn limit: many small commands span several turns', () => {
    const sim = new Sim(2);
    const sizes: number[] = [];
    const h = sim.nodes.get(0)!;
    const orig = sim.send.bind(sim);
    sim.send = (from, to, m) => {
      if (from === 0 && m.k === 'turn') sizes.push(JSON.stringify(m).length);
      orig(from, to, m);
    };
    sim.start();
    for (let k = 0; k < 4000; k++) h.ls.submit(`0:${k}`);
    sim.go(2000);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(TURN_BYTES + 200);
    expect(h.log.length).toBe(4000);
    expectSameHistory([h, sim.nodes.get(1)!]);
  });

  it('the connection layer throws while sending a turn: not propagated, this peer keeps going', () => {
    const sim = new Sim(2);
    sim.start();
    const h = sim.nodes.get(0)!;
    const orig = sim.send.bind(sim);
    sim.send = (from, to, m) => {
      if (from === 0 && m.k === 'turn') throw new Error('too big');
      orig(from, to, m);
    };
    const err = console.error;
    console.error = () => {};
    try {
      expect(() => sim.go(500)).not.toThrow();
    } finally {
      console.error = err;
    }
    expect(h.dead).toBeNull();
  });
});

describe('The new host receives no report at all', () => {
  it('three or more: drops itself after the migration timeout instead of continuing alone', () => {
    const sim = new Sim(3);
    sim.start();
    // 1 lost everyone (woke up after freezing): it treats the old host as gone and takes over
    sim.cut.add('1>0').add('1>2').add('0>1').add('2>1');
    sim.nodes.get(1)!.lost(0);
    sim.go(MIGRATE_MS + 500);
    expect(sim.nodes.get(1)!.dead).toBe('isolated');
  });

  it('two-peer match is unaffected: the other takes over and continues', () => {
    const sim = new Sim(2);
    sim.start();
    sim.kill(0);
    sim.go(MIGRATE_MS + 500);
    expect(sim.nodes.get(1)!.dead).toBeNull();
    expect(sim.nodes.get(1)!.ls.isHost).toBe(true);
  });
});

describe('Host migration while loading', () => {
  it('the old host leaves while worlds are being built: the new host waits until the load deadline, a member frozen for 12 s reports and the match starts', () => {
    const sim = new Sim(3);
    sim.nodes.get(0)!.ls.ready();
    sim.nodes.get(1)!.ls.ready();
    // 2 is still building its world: its messages arrive 12 s late
    sim.lag.set(2, 12_000);
    sim.go(100);
    sim.kill(0);
    sim.go(MIGRATE_MS + 2000);
    expect(sim.nodes.get(1)!.dead).toBeNull();
    expect(sim.nodes.get(1)!.ls.isHost).toBe(true);
    sim.nodes.get(2)!.ls.ready();
    sim.go(8000);
    sim.lag.delete(2);
    // The backlog of reports and "loaded" arrives
    sim.go(6000);
    const rest = [1, 2].map(id => sim.nodes.get(id)!);
    for (const n of rest) {
      expect(n.dead).toBeNull();
      expect(n.ls.phase).toBe('running');
    }
    expect(sim.nodes.get(1)!.drops.map(d => d[0])).not.toContain(2);
  });
});

describe('The new host does not announce twice', () => {
  it('the old host\'s announcement reached only some members before it dropped: drops already in resent turns are not announced or taken over again', () => {
    const sim = new Sim(4);
    sim.start();
    // 3 says goodbye: everyone notes it; host 0 announces it but the announcement reaches only 2
    sim.nodes.get(3)!.alive = false;
    sim.cut.add('0>1');
    for (const id of [0, 1, 2]) sim.nodes.get(id)!.lost(3);
    sim.go(300);
    expect(sim.nodes.get(2)!.drops.map(d => d[0])).toContain(3);
    sim.kill(0, 20);
    sim.go(MIGRATE_MS + 1500);
    const rest = [1, 2].map(id => sim.nodes.get(id)!);
    for (const n of rest) expect(n.dead).toBeNull();
    expectSameHistory(rest);
    const cmds = rest[0].log.map(e => e[1]);
    expect(cmds.filter(c => c === TAKEOVER(4))).toHaveLength(1);
    expect(cmds.filter(c => c === TAKEOVER(1))).toHaveLength(1);
    expect(rest[0].drops.filter(d => d[0] === 3).length).toBeLessThanOrEqual(1);
  });
});

describe('New host heartbeat during migration', () => {
  it('migration while loading with a frozen member that cannot report: the new host heartbeats, reported members do not leave over its silence', () => {
    const sim = new Sim(4);
    for (const id of [0, 1, 3]) sim.nodes.get(id)!.ls.ready();
    sim.go(100);
    // 2 is frozen: neither receives nor sends (and the connection layer has not dropped it)
    sim.nodes.get(2)!.alive = false;
    sim.kill(0);
    sim.go(SILENT_MS + 10_000);
    const h = sim.nodes.get(1)!, m = sim.nodes.get(3)!;
    expect(h.ls.isHost).toBe(true);
    expect(h.dead).toBeNull();
    expect(m.dead).toBeNull();
    expect(m.ls.loaded.has(1)).toBe(true);
  });

  it('migration while running: the heartbeat carries whose report is awaited, members see the wait list', () => {
    const sim = new Sim(4);
    sim.start();
    sim.nodes.get(2)!.alive = false;
    sim.kill(0);
    sim.go(1200);
    expect(sim.nodes.get(3)!.ls.waiting).toEqual([2]);
    expect(sim.nodes.get(3)!.dead).toBeNull();
  });
});

describe('Wait list cleared after migration', () => {
  it('migration heartbeats listed a member yet to report: every member\'s wait list is empty once migration completes', () => {
    const sim = new Sim(4);
    sim.start();
    // 3's report arrives late: it is on the heartbeat list during migration
    sim.lag.set(3, 900);
    sim.kill(0);
    sim.go(700);
    expect(sim.nodes.get(2)!.ls.waiting).toContain(3);
    sim.go(1500);
    sim.lag.delete(3);
    sim.go(1500);
    for (const id of [1, 2, 3]) {
      expect(sim.nodes.get(id)!.ls.migrating).toBe(false);
      expect(sim.nodes.get(id)!.ls.waiting).toEqual([]);
    }
  });
});

describe('Honouring stale (within the migration window)', () => {
  it('just became host and still waiting for a member\'s report when that member sends stale (its old host is alive): the new host drops itself', () => {
    const sim = new Sim(3);
    sim.start();
    const h = sim.nodes.get(1)!;
    h.lost(0);
    expect(h.ls.isHost).toBe(true);
    h.ls.receive(2, { k: 'stale' });
    expect(h.dead).not.toBeNull();
  });

  it('stale at the same moment from someone unrelated to this migration (not in the match): ignored', () => {
    const sim = new Sim(3);
    sim.start();
    const h = sim.nodes.get(1)!;
    h.lost(0);
    h.ls.receive(99, { k: 'stale' });
    h.ls.receive(0, { k: 'stale' });
    expect(h.dead).toBeNull();
  });
});

describe('Peers taken over by the AI are reported exactly once everywhere', () => {
  const count = (n: { drops: [number, DropReason][] }, id: number): number => n.drops.filter(d => d[0] === id).length;

  it('the host drops: every other peer (including the new host) is told once', () => {
    const sim = new Sim(3);
    sim.start();
    sim.kill(0);
    sim.go(MIGRATE_MS + 1000);
    for (const id of [1, 2]) expect(count(sim.nodes.get(id)!, 0), `node ${id}`).toBe(1);
  });

  it('the host and the next one drop together: each is reported once', () => {
    const sim = new Sim(4);
    sim.start();
    sim.kill(0, 50);
    sim.kill(1, 50);
    sim.go(MIGRATE_MS + 1500);
    for (const id of [2, 3]) {
      expect(count(sim.nodes.get(id)!, 0), `node ${id} / 0`).toBe(1);
      expect(count(sim.nodes.get(id)!, 1), `node ${id} / 1`).toBe(1);
    }
  });

  it('a member says goodbye and the host drops before announcing it: each is reported once', () => {
    const sim = new Sim(4);
    sim.start();
    sim.nodes.get(3)!.alive = false;
    for (const id of [1, 2]) sim.nodes.get(id)!.lost(3);
    sim.kill(0, 10);
    sim.go(MIGRATE_MS + 1500);
    for (const id of [1, 2]) {
      expect(count(sim.nodes.get(id)!, 3), `node ${id} / 3`).toBe(1);
      expect(count(sim.nodes.get(id)!, 0), `node ${id} / 0`).toBe(1);
    }
  });

  it('the old host\'s announcement reached only some members: those who got it are not told again', () => {
    const sim = new Sim(4);
    sim.start();
    sim.nodes.get(3)!.alive = false;
    sim.cut.add('0>1');
    for (const id of [0, 1, 2]) sim.nodes.get(id)!.lost(3);
    sim.go(300);
    sim.kill(0, 20);
    sim.go(MIGRATE_MS + 1500);
    for (const id of [1, 2]) {
      expect(count(sim.nodes.get(id)!, 3), `node ${id} / 3`).toBe(1);
      expect(count(sim.nodes.get(id)!, 0), `node ${id} / 0`).toBe(1);
    }
  });
});

describe('A page frozen in the foreground', () => {
  /** Peers still playing that consider themselves host (more than one is a split match). */
  const playingHosts = (sim: Sim): number[] => sim.alive().filter(n => n.ls.isHost).map(n => n.id);

  /** Start a linked match, freeze `id` for `ms`, thaw it and let things settle. */
  function freeze(n: number, id: number, ms: number, setup?: (sim: Sim) => void): Sim {
    const sim = new Sim(n);
    sim.links = true;
    sim.start();
    setup?.(sim);
    sim.go(1000);
    sim.nodes.get(id)!.frozen = true;
    sim.go(ms);
    sim.nodes.get(id)!.frozen = false;
    sim.go(MIGRATE_MS + 3000);
    return sim;
  }

  for (const n of [2, 3, 4]) {
    it(`${n} peers: the host freezes past the threshold: it leaves as frozen, the others change host and continue`, () => {
      const sim = freeze(n, 0, 10_500);
      // Without leaving, the old host plays on alone next to the new one
      expect(playingHosts(sim)).not.toEqual([0, 1]);
      expect(sim.nodes.get(0)!.dead).toBe('frozen');
      expect(playingHosts(sim)).toEqual([1]);
      const rest = sim.alive();
      expect(rest.map(r => r.id)).toEqual([...Array(n).keys()].slice(1));
      for (const r of rest) expect(r.ls.host).toBe(1);
      expectSameHistory(rest);
      expect(rest[0].log.filter(e => e[1] === TAKEOVER(1))).toHaveLength(1);
      const t = rest[rest.length - 1].slots;
      sim.go(500);
      expect(rest[rest.length - 1].slots).toBeGreaterThan(t);
    });
  }

  it('the host freezes just past silentMs - freezeMarginMs even though nobody replaced it yet: it still leaves', () => {
    const sim = freeze(3, 0, FREEZE_LIMIT_MS + 100);
    expect(sim.nodes.get(0)!.dead).toBe('frozen');
    expect(playingHosts(sim)).toEqual([1]);
    expectSameHistory(sim.alive());
  });

  it('a host freeze below the threshold: nobody leaves, the host keeps the match', () => {
    const sim = freeze(3, 0, FREEZE_LIMIT_MS - 1000);
    expect(sim.alive().map(r => r.id)).toEqual([0, 1, 2]);
    expect(playingHosts(sim)).toEqual([0]);
    expect(sim.nodes.get(1)!.drops).toEqual([]);
    expectSameHistory(sim.alive());
  });

  it('a host that was halted for a slow member when it froze still leaves before the members replace it', () => {
    const sim = freeze(3, 0, SILENT_MS - 1000, s => {
      s.nodes.get(2)!.speed = 0;
    });
    expect(sim.nodes.get(0)!.dead).toBe('frozen');
    expect(playingHosts(sim).length).toBeLessThanOrEqual(1);
  });

  it('around the threshold, with slow or fast links, there is never more than one playing host', () => {
    for (const n of [2, 3]) {
      for (const delay of [5, 150, 400]) {
        for (let ms = SILENT_MS - 3500; ms <= SILENT_MS + 1500; ms += 250) {
          const sim = freeze(n, 0, ms, s => {
            s.delay = delay;
          });
          const hosts = playingHosts(sim);
          expect(hosts.length, `${n} peers, delay ${delay}, freeze ${ms}`).toBe(1);
          for (const r of sim.alive()) expect(r.ls.host, `${n} peers, delay ${delay}, freeze ${ms}`).toBe(hosts[0]);
          expectSameHistory(sim.alive());
        }
      }
    }
  });

  for (const n of [2, 3]) {
    it(`${n} peers: a member freezes past the threshold: it leaves as frozen instead of continuing on its own`, () => {
      const sim = freeze(n, 1, 10_500);
      expect(playingHosts(sim)).not.toEqual([0, 1]);
      expect(sim.nodes.get(1)!.dead).toBe('frozen');
      expect(playingHosts(sim)).toEqual([0]);
      expect(sim.nodes.get(0)!.drops.map(d => d[0])).toEqual([1]);
      expectSameHistory(sim.alive());
    });
  }

  it('a member freeze below the threshold: nobody leaves', () => {
    const sim = freeze(3, 1, FREEZE_LIMIT_MS - 1000);
    expect(sim.alive().map(r => r.id)).toEqual([0, 1, 2]);
    expect(playingHosts(sim)).toEqual([0]);
    expectSameHistory(sim.alive());
  });

  it('a new host freezes right after asking for reports: on thaw it handles the queued reports but still leaves', () => {
    for (const n of [3, 4]) {
      const sim = new Sim(n);
      sim.links = true;
      sim.start();
      sim.go(500);
      sim.kill(0);
      // Peer 1 becomes host 50 ms later and sends mig; freeze it right after
      sim.go(60);
      expect(sim.nodes.get(1)!.ls.isHost).toBe(true);
      sim.nodes.get(1)!.frozen = true;
      sim.go(11_000);
      sim.nodes.get(1)!.frozen = false;
      sim.go(MIGRATE_MS + 3000);
      expect(sim.nodes.get(1)!.dead, `${n} peers`).toBe('frozen');
      const hosts = playingHosts(sim);
      expect(hosts, `${n} peers`).toEqual([2]);
      for (const r of sim.alive()) expect(r.ls.host).toBe(2);
      expectSameHistory(sim.alive());
    }
  });

  it('a member that freezes after ready() while the host starts the match leaves, even when its timer runs before its queued messages', () => {
    const sim = new Sim(2);
    sim.links = true;
    sim.updateFirst.add(1);
    const m = sim.nodes.get(1)!;
    sim.go(100);
    m.ls.update();
    sim.nodes.get(0)!.ls.ready();
    m.ls.ready();
    m.frozen = true;
    sim.go(11_000);
    expect(sim.nodes.get(0)!.ls.phase).toBe('running');
    m.frozen = false;
    sim.go(MIGRATE_MS + 3000);
    expect(m.dead).toBe('frozen');
    expect(playingHosts(sim)).toEqual([0]);
  });

  it('a member frozen while the host is still loading stays in the match', () => {
    const sim = new Sim(3);
    sim.links = true;
    sim.updateFirst.add(1);
    sim.go(100);
    for (const id of [0, 1]) sim.nodes.get(id)!.ls.ready();
    sim.nodes.get(1)!.frozen = true;
    sim.go(11_000);
    sim.nodes.get(1)!.frozen = false;
    sim.go(1000);
    sim.nodes.get(2)!.ls.ready();
    sim.go(3000);
    expect(sim.alive().map(r => r.id)).toEqual([0, 1, 2]);
    for (const r of sim.alive()) expect(r.ls.phase).toBe('running');
    expectSameHistory(sim.alive());
  });

  it('a short silentMs does not make a healthy host leave between its heartbeats', () => {
    const sim = new Sim(3, undefined, { silentMs: 1000 });
    sim.go(3000);
    for (const id of [0, 1]) sim.nodes.get(id)!.ls.ready();
    sim.go(3000);
    sim.nodes.get(2)!.ls.ready();
    sim.go(1000);
    sim.nodes.get(2)!.speed = 0;
    sim.go(1500);
    expect(sim.nodes.get(0)!.dead).toBeNull();
    expect(sim.nodes.get(0)!.ls.isHost).toBe(true);
  });

  it('a freeze that included time hidden in the background counts as hidden', () => {
    const sim = new Sim(2);
    sim.start();
    const h = sim.nodes.get(0)!;
    h.ls.visibility(true);
    h.frozen = true;
    sim.go(FREEZE_LIMIT_MS + 500);
    h.frozen = false;
    h.ls.visibility(false);
    expect(h.dead).toBeNull();
    sim.go(20);
    expect(h.dead).toBe('hidden');
  });

  it('a host whose first update comes past the threshold (built its world before driving the scheduler) leaves', () => {
    const sim = new Sim(2);
    const h = sim.nodes.get(0)!;
    h.frozen = true;
    sim.nodes.get(1)!.ls.ready();
    sim.go(FREEZE_LIMIT_MS + 100);
    h.frozen = false;
    h.ls.ready();
    sim.go(20);
    expect(h.dead).toBe('frozen');
  });

  it('a lone host or a finished match never leaves over a freeze', () => {
    const sim = new Sim(2);
    sim.start();
    sim.kill(1);
    sim.go(500);
    const h = sim.nodes.get(0)!;
    h.frozen = true;
    sim.go(SILENT_MS * 2);
    h.frozen = false;
    sim.go(100);
    expect(h.dead).toBeNull();

    const done = new Sim(2);
    done.start();
    for (const p of done.nodes.values()) p.ls.finish();
    done.nodes.get(0)!.frozen = true;
    done.go(SILENT_MS * 2);
    done.nodes.get(0)!.frozen = false;
    done.go(100);
    expect(done.nodes.get(0)!.dead).toBeNull();
  });
});
