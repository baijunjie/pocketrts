/**
 * A network inside the page for `@pocketrts/net`: the signaling core that `apps/signal` runs on its server, and direct
 * links between clients. It implements the package's two transport interfaces, so rooms, elections and returns are the
 * real code. Nothing leaves the page. Clients fail only when told to: `cut` breaks everything a client has open.
 */
import type { Link, LinkFactory, SocketFactory, SocketLike } from '@pocketrts/net';
import { PING, PONG } from '@pocketrts/net/protocol';
import { SignalCore, type Effect } from '../../signal/src/core.js';

/** One-way delay of every message (ms), before the clients' own latency. */
const BASE_MS = 15;

// The signaling core draws match ids and tickets with randomUUID, which pages opened over plain HTTP on a LAN lack
if (!('randomUUID' in crypto)) {
  Object.defineProperty(crypto, 'randomUUID', {
    value: () => '10000000-1000-4000-8000-100000000000'.replace(/[018]/g, c =>
      (Number(c) ^ ((crypto as Crypto).getRandomValues(new Uint8Array(1))[0] & (15 >> (Number(c) / 4)))).toString(16)),
  });
}

class MemorySocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: ((code?: number) => void) | null = null;
  id = '';
  closed = false;

  constructor(private readonly net: MemoryNetwork, readonly client: number) {}

  send(text: string): void {
    this.net.later(this.client, this.client, () => {
      if (this.closed) return;
      if (text === PING) this.deliver(PONG);
      else this.net.apply(this.net.core.message(this.id, text));
    });
  }

  deliver(text: string): void {
    this.net.later(this.client, this.client, () => {
      if (!this.closed) this.onmessage?.(text);
    });
  }

  close(): void {
    this.onclose = null;
    this.end();
  }

  end(code?: number): void {
    if (this.closed) return;
    this.closed = true;
    this.net.sockets.delete(this);
    if (this.id) this.net.apply(this.net.core.close(this.id));
    this.onclose?.(code);
  }
}

class MemoryLink implements Link {
  onsignal: ((data: unknown) => void) | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((text: string) => void) | null = null;
  onclose: (() => void) | null = null;
  other: MemoryLink | null = null;
  open = false;
  closed = false;

  constructor(private readonly net: MemoryNetwork, readonly client: number, private readonly uid: number, initiator: boolean) {
    if (initiator) net.later(client, client, () => !this.closed && this.onsignal?.({ offer: uid }));
  }

  signal(data: unknown): void {
    const { offer, answer } = data as { offer?: number; answer?: number };
    if (offer !== undefined) {
      const other = this.net.links.get(offer);
      if (this.closed || !other || other.closed) return;
      this.other = other;
      other.other = this;
      this.onsignal?.({ answer: this.uid });
    } else if (answer !== undefined && this.other) {
      const other = this.other;
      this.net.later(this.client, other.client, () => {
        if (this.closed || other.closed) return;
        this.open = other.open = true;
        this.onopen?.();
        other.onopen?.();
      });
    }
  }

  send(text: string): void {
    const other = this.other;
    if (!this.open || !other) return;
    this.net.later(this.client, other.client, () => {
      if (!other.closed) other.onmessage?.(text);
    });
  }

  close(): void {
    this.onclose = null;
    this.end();
  }

  end(): void {
    if (this.closed) return;
    this.closed = true;
    this.open = false;
    const { other } = this;
    // Behind the messages already on their way
    if (other) this.net.later(this.client, other.client, () => other.end());
    this.net.links.delete(this.uid);
    this.onclose?.();
  }
}

export class MemoryNetwork {
  readonly core = new SignalCore();
  readonly sockets = new Set<MemorySocket>();
  readonly links = new Map<number, MemoryLink>();
  readonly latency: number[];
  /** Clients whose network is gone until `restore`. */
  readonly down = new Set<number>();
  private readonly queues = new Map<string, { at: number; run(): void }[]>();
  private uid = 0;
  private stopped = false;

  constructor(clients: number) {
    this.latency = Array.from({ length: clients }, () => 0);
  }

  socketsOf(client: number): SocketFactory {
    return () => {
      const socket = new MemorySocket(this, client);
      this.sockets.add(socket);
      this.later(client, client, () => {
        if (socket.closed) return;
        if (this.down.has(client)) return socket.end();
        socket.id = this.core.open('page');
        socket.onopen?.();
      });
      return socket;
    };
  }

  linksOf(client: number): LinkFactory {
    return initiator => {
      const link = new MemoryLink(this, client, ++this.uid, initiator);
      this.links.set(this.uid, link);
      return link;
    };
  }

  /** The client's network fails: its signaling connection and all its direct links break without a goodbye. */
  cut(client: number): void {
    this.down.add(client);
    for (const link of [...this.links.values()]) if (link.client === client) link.end();
    this.cutService(client);
  }

  /** Only the signaling service is out of reach for the client; its direct links stay. */
  cutService(client: number): void {
    this.down.add(client);
    for (const socket of [...this.sockets]) if (socket.client === client) socket.end();
  }

  restore(client: number): void { this.down.delete(client); }

  /** Deliver nothing any more. */
  stop(): void {
    this.stopped = true;
  }

  /** @internal In order per direction, also when the latency changes. */
  later(from: number, to: number, run: () => void): void {
    const key = `${from}>${to}`;
    let queue = this.queues.get(key);
    if (!queue) this.queues.set(key, (queue = []));
    const now = performance.now();
    const at = Math.max(now + BASE_MS + this.latency[from] + (from === to ? 0 : this.latency[to]), queue.at(-1)?.at ?? 0);
    queue.push({ at, run });
    // Timers due at the same moment may fire in any order, so each delivers the head of the queue
    setTimeout(() => {
      const head = queue.shift();
      if (!this.stopped) head?.run();
    }, at - now);
  }

  /** @internal */
  apply(effects: Effect[]): void {
    for (const e of effects) {
      const id = 'close' in e ? e.close : e.to;
      const socket = [...this.sockets].find(s => s.id === id);
      if ('close' in e) socket?.end(e.code);
      else socket?.deliver(JSON.stringify(e.msg));
    }
  }
}
