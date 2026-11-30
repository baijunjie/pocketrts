/**
 * A deterministic "world" run with @pocketrts/lockstep: one integer counter. Every peer presses buttons that
 * issue commands; the host orders them into turns, and every peer applies the same commands in the same slot, so
 * every peer shows the same count and the same running checksum.
 *
 * The wiring follows the "Minimal usage" of packages/lockstep/README.md: the scheduler runs on its own
 * `channels(session)` sub-channel, members' commands are authorized on the host, and `dropCommands` inserts a
 * system command when a member is dropped, so every peer sees the departure at the same point of the command
 * stream.
 */
import type { Channel, RoomSession } from '@pocketrts/net';
import { Lockstep, LockstepQueue, frameSteps, type CommandCodec, type DropReason, type LockstepMsg, type SelfDropReason } from '@pocketrts/lockstep';

/** Simulation step (s); with the default turnTicks 3, one turn is 0.1 s (the default turnMs). */
const STEP = 1 / 30;
const MOD = 1_000_000_007;

/** Player commands (`add`, `double`) and the host-only system command inserted when a member is dropped. */
export type Command = { kind: 'add'; n: number } | { kind: 'double' } | { kind: 'gone'; id: number };

const codec: CommandCodec<Command> = {
  encode: c => (c.kind === 'add' ? `add:${c.n}` : c.kind === 'double' ? 'double' : `gone:${c.id}`),
  decode: t => {
    const [kind, arg] = t.split(':');
    const n = Number(arg);
    if (kind === 'add' && Number.isInteger(n) && n >= 1 && n <= 9) return { kind, n };
    if (kind === 'double' && arg === undefined) return { kind };
    if (kind === 'gone' && Number.isInteger(n) && n >= 0) return { kind, id: n };
    return null;
  },
};

/** FNV-1a step over a 32-bit state. */
function mix(h: number, value: number): number {
  let x = h;
  for (let i = 0; i < 4; i++) {
    x ^= (value >>> (i * 8)) & 0xff;
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x;
}

export interface CounterView {
  ls: Lockstep;
  slot: number;
  count: number;
  check: number;
  /** System events applied in the command stream (identical on every peer). */
  events: string[];
}

export interface CounterHooks {
  render(view: CounterView): void;
  /** Another member was dropped by the host's verdict. */
  dropped(id: number, reason: DropReason): void;
  /** This peer is out of the match. */
  selfDropped(reason: SelfDropReason): void;
}

export class Counter implements CounterView {
  readonly ls: Lockstep;
  slot = 0;
  count = 0;
  check = 0x811c9dc5;
  events: string[] = [];
  private readonly queue: LockstepQueue<Command>;
  private acc = 0;
  private last = performance.now();
  private raf = 0;
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly onVisibility = (): void => this.ls.visibility(document.hidden);
  private closed = false;

  /**
   * `ch` is the 'lockstep' channel, opened together with the other channels right after the session was created.
   * `early` holds lockstep messages that arrived before the match started here.
   */
  constructor(
    private readonly session: RoomSession,
    ch: Channel,
    members: number[],
    early: [number, unknown][],
    private readonly hooks: CounterHooks,
  ) {
    const ls = new Lockstep(
      {
        self: session.self,
        host: session.host,
        members,
        // Members may issue player commands only; system commands come from the host itself (not authorized)
        authorize: (_from, data) => {
          const c = codec.decode(data);
          return c !== null && c.kind !== 'gone';
        },
        // Runs on the host for every drop, and on a new host for the old host: no side effects here
        dropCommands: id => [codec.encode({ kind: 'gone', id })],
        now: () => performance.now(),
      },
      {
        send: (to, msg) => ch.send(to, msg),
        dropped: (id, reason) => {
          session.drop(id);
          hooks.dropped(id, reason);
        },
        selfDropped: reason => {
          this.close();
          hooks.selfDropped(reason);
        },
        dropHost: () => session.drop(session.host),
        status: () => this.render(),
      },
    );
    this.ls = ls;
    this.queue = new LockstepQueue(ls, codec);
    ch.onMessage = (from, msg) => ls.receive(from, msg as LockstepMsg);
    ch.onMember = (id, joined) => {
      // The old host leaving is followed by onHost
      if (!joined && id !== ls.host) ls.memberLost(id);
    };
    ch.onHost = id => ls.hostChanged(id);
    for (const [from, msg] of early) ls.receive(from, msg as LockstepMsg);

    // Building a world can freeze the page: let loadMs judge loading, relax the heartbeat meanwhile
    session.setLinkTimeout(ls.options.loadMs + 5000);
    this.timer = setInterval(() => {
      if (ls.phase !== 'running') ls.update();
    }, 100);
    document.addEventListener('visibilitychange', this.onVisibility);
    ls.ready(); // nothing to build here
    this.raf = requestAnimationFrame(this.frame);
  }

  submit(cmd: Command): void {
    if (!this.closed) this.queue.submit(cmd);
  }

  private readonly frame = (t: number): void => {
    if (this.closed) return;
    const dt = Math.min(Math.max((t - this.last) / 1000, 0), 1);
    this.last = t;
    const ls = this.ls;
    ls.update();
    if (ls.phase !== 'loading') this.session.setLinkTimeout(null);
    const r = frameSteps(this.acc + dt, STEP, ls.available(), ls.options);
    this.acc = r.acc;
    let changed = false;
    for (let k = 0; k < r.steps; k++) {
      const cmds = this.queue.take();
      if (!cmds) break;
      this.step(cmds);
      changed = true;
      const n = ls.stepped();
      if (n !== null && ls.isCheckTurn(n)) ls.checksum(n, this.check | 0);
    }
    if (changed) this.render();
    if (!this.closed) this.raf = requestAnimationFrame(this.frame);
  };

  /** One simulation slot: apply this slot's commands in order. */
  private step(cmds: Command[]): void {
    for (const c of cmds) {
      if (c.kind === 'add') this.count = (this.count + c.n) % MOD;
      else if (c.kind === 'double') this.count = (this.count * 2) % MOD;
      else this.events.push(`slot ${this.slot}: member ${c.id} left, the counter carries on`);
      this.check = mix(mix(this.check, this.slot), this.count);
    }
    this.slot++;
  }

  private render(): void {
    if (!this.closed) this.hooks.render(this);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.ls.close();
    clearInterval(this.timer);
    cancelAnimationFrame(this.raf);
    document.removeEventListener('visibilitychange', this.onVisibility);
    this.session.setLinkTimeout(null);
  }
}
