/**
 * In-memory transports for the connection-layer tests: a fake signaling service (wrapping the real SignalCore) and a
 * fake direct-link network. Every message is delivered through setTimeout (a macrotask, like a real WebSocket or data
 * channel); tests advance time with vi.useFakeTimers.
 */
// The real signaling core of apps/signal, imported by path: tests are not published, so this adds no package dependency
import { SignalCore, type Effect } from '../../../apps/signal/src/core.js';
import { CLOSE, PING, PONG, type GameLimits } from '../src/protocol.js';
import type { Link, LinkFactory, SocketFactory, SocketLike } from '../src/transport.js';

const later = (fn: () => void): void => void setTimeout(fn, 1);

class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: ((code?: number) => void) | null = null;
  id = '';
  dead = false;
  constructor(private readonly server: FakeSignalServer) {}
  send(text: string): void {
    if (this.dead) return;
    later(() => {
      if (this.dead) return;
      if (text === PING) return this.deliver(PONG);
      this.server.apply(this.server.core.message(this.id, text));
    });
  }
  close(): void {
    if (this.dead) return;
    this.onclose = null;
    this.kill();
  }
  deliver(text: string): void {
    later(() => {
      if (!this.dead) this.onmessage?.(text);
    });
  }
  /** Connection closed (with the service's close code, if it closed it): tell the core, and (asynchronously) the client */
  kill(code?: number): void {
    if (this.dead) return;
    this.dead = true;
    this.server.sockets.delete(this.id);
    if (this.id) this.server.apply(this.server.core.close(this.id));
    const cb = this.onclose;
    this.onclose = null;
    if (cb) later(() => cb(code));
  }
}

export class FakeSignalServer {
  readonly core: SignalCore;
  readonly sockets = new Map<string, FakeSocket>();
  up = true;
  /** Whether the game is registered; when false, connections open and are closed at once with `CLOSE.game` */
  registered = true;
  /** Connections opened so far (including refused ones) */
  connects = 0;

  constructor(limits?: Partial<GameLimits>) {
    this.core = new SignalCore({ limits });
  }

  /** `net` is this client's network key (groups clients on the same network) */
  factory(net = 'lan'): SocketFactory {
    return () => {
      const s = new FakeSocket(this);
      later(() => {
        // Closed before it opened: the service never sees it
        if (s.dead) return;
        if (!this.up) return s.kill();
        this.connects++;
        if (!this.registered) {
          s.onopen?.();
          return s.kill(CLOSE.game);
        }
        s.id = this.core.open(net);
        this.sockets.set(s.id, s);
        s.onopen?.();
      });
      return s;
    };
  }

  apply(effects: Effect[]): void {
    for (const e of effects) {
      if ('close' in e) this.sockets.get(e.close)?.kill(e.code);
      else this.sockets.get(e.to)?.deliver(JSON.stringify(e.msg));
    }
  }

  /** Stop the service: close every connection, and fail later connections too */
  stop(): void {
    this.up = false;
    for (const s of [...this.sockets.values()]) s.kill();
  }
}

class FakeLink implements Link {
  onsignal: ((data: unknown) => void) | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: (() => void) | null = null;
  peer: FakeLink | null = null;
  open = false;
  closed = false;
  constructor(
    private readonly net: FakeNet,
    readonly node: string,
    readonly uid: number,
    initiator: boolean,
  ) {
    if (initiator) later(() => !this.closed && this.onsignal?.({ offer: uid }));
  }
  signal(data: unknown): void {
    const d = data as { offer?: number; answer?: number };
    later(() => {
      if (this.closed) return;
      if (d.offer !== undefined) {
        const other = this.net.links.get(d.offer);
        // Blocked ends never receive each other's handshake and never connect (the layer above fails them by timeout)
        if (!other || other.closed || this.net.isBlocked(this.node, other.node)) return;
        this.peer = other;
        other.peer = this;
        this.onsignal?.({ answer: this.uid });
      } else if (d.answer !== undefined && this.peer?.uid === d.answer) {
        const p = this.peer;
        later(() => {
          if (this.closed || p.closed) return;
          this.open = p.open = true;
          this.onopen?.();
          if (this.net.openDelay) setTimeout(() => !p.closed && p.onopen?.(), this.net.openDelay);
          else p.onopen?.();
        });
      }
    });
  }
  send(text: string): void {
    const p = this.peer;
    if (!this.open || !p || this.net.isCut(this.node) || this.net.isCut(p.node)) return;
    setTimeout(() => {
      if (!p.closed) p.onmessage?.(text);
    }, this.net.delay(this.node, p.node, text));
  }
  close(): void {
    if (this.closed) return;
    this.onclose = null;
    this.closed = true;
    this.open = false;
    const p = this.peer;
    if (p && !p.closed) later(() => p.fail());
  }
  fail(): void {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    const cb = this.onclose;
    this.onclose = null;
    cb?.();
  }
}

/** Fake direct-link network: block(a, b) keeps two devices from linking, cut(a) silently drops everything a device sends over its links (without closing them) */
export class FakeNet {
  openDelay = 0;
  delay: (from: string, to: string, text: string) => number = () => 1;
  readonly links = new Map<number, FakeLink>();
  private readonly blocked = new Set<string>();
  private readonly cuts = new Set<string>();
  private uid = 0;

  factory(node: string): LinkFactory {
    return initiator => {
      const l = new FakeLink(this, node, ++this.uid, initiator);
      this.links.set(l.uid, l);
      return l;
    };
  }

  block(a: string, b: string): void {
    this.blocked.add(`${a}|${b}`).add(`${b}|${a}`);
  }

  isBlocked(a: string, b: string): boolean {
    return this.blocked.has(`${a}|${b}`);
  }

  cut(node: string): void {
    this.cuts.add(node);
  }

  isCut(node: string): boolean {
    return this.cuts.has(node);
  }

  /** Number of links still open on a device */
  openLinks(node: string): number {
    return [...this.links.values()].filter(l => l.node === node && l.open && !l.closed).length;
  }
}
