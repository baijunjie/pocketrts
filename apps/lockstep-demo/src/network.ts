/**
 * A simulated room on a virtual clock. Nothing leaves the page and no timers run: `advance` delivers everything due.
 * The same calls at the same times always give the same order of events.
 *
 * It plays the part of a room session with private returns (such as a resumable `@pocketrts/net` match): reliable,
 * ordered links per pair, a single authority that names the host, and replacement connections under the original id.
 * Links fail only when told to: `cut` drops a client's traffic at once, and both sides notice after `NOTICE_MS`.
 */
import type { MatchChannel } from '@pocketrts/lockstep/kit';

/** One-way delay of every message, before the clients' own latency. */
const BASE_MS = 20;
/** Time until a dead link is noticed. */
export const NOTICE_MS = 1200;

export class Network {
  now = 0;
  /** The member every live session treats as host, null once no verified client is left. */
  host: number | null = 0;
  readonly latency: number[];
  private readonly live = new Map<number, Session>();
  private readonly frozen = new Set<number>();
  private events: { at: number; seq: number; to: number | null; run(): void }[] = [];
  private held: { to: number; run(): void }[] = [];
  private readonly lastAt = new Map<string, number>();
  private seq = 0;

  constructor(readonly size: number) {
    this.latency = Array.from({ length: size }, () => 0);
  }

  /** Connect the original roster. Client 0 hosts. */
  open(): MatchChannel[] {
    const sessions = this.latency.map((_, id) => new Session(this, id, 0, true));
    for (const s of sessions) {
      this.live.set(s.self, s);
      for (const other of sessions) s.members.add(other.self);
    }
    return sessions.map(s => s.channel);
  }

  connected(id: number): boolean {
    const s = this.live.get(id);
    return !!s && !s.cut;
  }

  /** Open a replacement connection. Rejects when nobody can serve the match or the old connection still lingers. */
  reconnect(id: number): Promise<MatchChannel> {
    return new Promise((resolve, reject) => {
      this.after(2 * this.delay(id, this.host ?? id), null, () => {
        if (this.live.has(id)) return reject(new Error('the old connection has not timed out yet'));
        if (this.host === null || !this.connected(this.host)) return reject(new Error('no host is available right now'));
        const s = new Session(this, id, this.host, false);
        s.members.add(id);
        for (const other of this.live.values()) {
          if (other.cut || !other.open) continue;
          s.members.add(other.self);
          // Behind the verdict that removed the previous connection
          if (other.self === this.host) this.deliver(other.self, () => other.gain(id));
          else this.inOrder(this.host, other.self, () => other.gain(id));
        }
        this.live.set(id, s);
        resolve(s.channel);
      });
    });
  }

  /** The client's network fails: traffic in flight is lost and everyone notices after a while. */
  cut(id: number): void {
    const s = this.live.get(id);
    if (!s || s.cut) return;
    s.cut = true;
    this.after(NOTICE_MS, id, () => s.end('link'));
    this.after(NOTICE_MS, null, () => this.retire(s));
  }

  /** The client's page stops handling anything. Its messages wait and arrive in order once it runs again. */
  freeze(id: number, frozen: boolean): void {
    if (frozen) this.frozen.add(id);
    else {
      this.frozen.delete(id);
      const due = this.held.filter(e => e.to === id);
      this.held = this.held.filter(e => e.to !== id);
      for (const e of due) e.run();
    }
  }

  advance(ms: number): void {
    const until = this.now + ms;
    for (;;) {
      let next = -1;
      for (let i = 0; i < this.events.length; i++) {
        const e = this.events[i], best = this.events[next];
        if (e.at <= until && (!best || e.at < best.at || (e.at === best.at && e.seq < best.seq))) next = i;
      }
      if (next < 0) break;
      const [e] = this.events.splice(next, 1);
      this.now = Math.max(this.now, e.at);
      if (e.to === null) e.run();
      else this.deliver(e.to, e.run);
    }
    this.now = until;
  }

  /** @internal */
  send(from: Session, to: number, msg: unknown): void {
    if (!from.open || from.cut || !from.members.has(to)) return;
    const target = this.live.get(to);
    if (!target) return;
    // Transports carry text, so clients never share an object
    const text = JSON.stringify(msg);
    this.inOrder(from.self, to, () => {
      if (!from.cut && !target.cut && target.open && target.members.has(from.self)) target.channel.onMessage(from.self, JSON.parse(text));
    });
  }

  /** @internal A session closed its link to `id`: after a verdict, or because it stopped hearing from the host. */
  drop(from: Session, id: number): void {
    const target = this.live.get(id);
    from.members.delete(id);
    if (from.self === this.host) {
      if (!target) return;
      this.live.delete(id);
      // Behind the verdict already on its way
      this.inOrder(from.self, id, () => target.end('link'));
    } else if (id === this.host && target && !this.frozen.has(id) && !target.cut) {
      // The authority still hears from the host, so the member that lost it is the one that leaves
      this.after(0, from.self, () => from.end('link'));
    } else if (id === this.host && target) this.retire(target);
    else if (id === from.host) from.lose(id);
  }

  /** @internal */
  confirm(from: Session, id: number): void {
    const s = this.live.get(id);
    if (from.self === this.host && s) s.verified = true;
  }

  /** @internal The session closed itself. */
  closed(s: Session): void {
    this.after(this.delay(s.self, s.self), null, () => this.retire(s));
  }

  /** @internal */
  authority(s: Session): boolean {
    return s.open && this.live.get(s.self) === s && s.host === this.host;
  }

  /** Remove a session from the room, and name a new host when it held that role. */
  private retire(s: Session): void {
    if (this.live.get(s.self) !== s) return;
    this.live.delete(s.self);
    this.after(0, s.self, () => s.end('link'));
    if (this.host === s.self) {
      const heirs = [...this.live.values()].filter(x => x.verified && !x.cut && !this.frozen.has(x.self)).map(x => x.self);
      this.host = heirs.length ? Math.min(...heirs) : null;
      // An unverified world must never become the reference, nor carry on under a new host
      for (const x of [...this.live.values()]) if (!x.verified || this.host === null) this.retire(x);
    }
    for (const x of this.live.values()) this.deliver(x.self, () => x.lose(s.self));
  }

  private delay(a: number, b: number): number {
    return BASE_MS + this.latency[a] + (a === b ? 0 : this.latency[b]);
  }

  private inOrder(from: number, to: number, run: () => void): void {
    const key = `${from}>${to}`;
    // Lowering the latency must not let a message overtake older ones
    const at = Math.max(this.now + this.delay(from, to), this.lastAt.get(key) ?? 0);
    this.lastAt.set(key, at);
    this.after(at - this.now, to, run);
  }

  private after(ms: number, to: number | null, run: () => void): void {
    this.events.push({ at: this.now + ms, seq: this.seq++, to, run });
  }

  private deliver(to: number, run: () => void): void {
    if (this.frozen.has(to)) this.held.push({ to, run });
    else run();
  }
}

/** One client's connection. A replacement is a new session under the same id. */
class Session {
  readonly members = new Set<number>();
  open = true;
  cut = false;
  readonly channel: MatchChannel;

  constructor(private readonly net: Network, readonly self: number, public host: number, public verified: boolean) {
    const session = this;
    this.channel = {
      session: {
        self,
        get host() { return session.host; },
        drop: id => net.drop(session, id),
        canAdvance: () => net.authority(session),
        confirmReturn: id => net.confirm(session, id),
        leave: () => {
          if (!session.open) return;
          session.open = false;
          net.closed(session);
        },
      },
      send: (to, msg) => {
        for (const id of to === 'all' ? [...session.members] : [to]) if (id !== self) net.send(session, id, msg);
      },
      close: () => {
        session.channel.onMessage = session.channel.onMember = session.channel.onHost = session.channel.onClosed = () => {};
      },
      onMessage: () => {}, onMember: () => {}, onHost: () => {}, onClosed: () => {},
    };
  }

  gain(id: number): void {
    if (!this.open || this.members.has(id)) return;
    this.members.add(id);
    this.channel.onMember(id, true);
  }

  lose(id: number): void {
    if (!this.open) return;
    if (this.members.delete(id)) this.channel.onMember(id, false);
    const host = this.net.host;
    if (host !== null && this.open && this.host !== host) {
      this.host = host;
      this.channel.onHost(host);
    }
  }

  end(reason: 'left' | 'link'): void {
    if (!this.open) return;
    this.open = false;
    this.channel.onClosed(reason);
  }
}
