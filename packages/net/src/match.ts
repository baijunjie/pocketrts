import { MATCH_LEASE_MS, type MatchReply, type ResumeReason, type ResumeTicket } from './protocol.js';
import type { SignalClient } from './signalClient.js';

export class ResumeError extends Error {
  constructor(readonly reason: ResumeReason) {
    super(reason);
    this.name = 'ResumeError';
  }
}

interface MatchHooks {
  invite(id: number, ticket: ResumeTicket): void;
  returning(peer: string, id: number): void;
  connect(peer: string, host: number): void;
  elected(host: number): void;
  failed(reason: ResumeReason): void;
}

/** The clock starts when sending, never on receipt. A delayed or queued grant cannot revive a stale host. */
const LOCAL_LEASE_MS = MATCH_LEASE_MS - 2000;
const RENEW_MS = MATCH_LEASE_MS / 3;

// Either clock can advance alone during system sleep or a wall-clock adjustment.
const stamp = () => ({ wall: Date.now(), monotonic: performance.now() });
type Stamp = ReturnType<typeof stamp>;
const elapsed = (start: Stamp): number => Math.max(Date.now() - start.wall, performance.now() - start.monotonic);

export class MatchControl {
  private host: number;
  private term = 0;
  private serial = 0;
  private lastSent = stamp();
  private readonly sent = new Map<number, Stamp>();
  private granted?: Stamp;
  private claiming = false;
  private timer?: ReturnType<typeof setInterval>;
  private deadline?: ReturnType<typeof setTimeout>;
  private resolve?: (ticket: ResumeTicket) => void;
  private reject?: (error: ResumeError) => void;
  private stopped = false;

  constructor(private signal: SignalClient, private self: number, host: number, private hooks: MatchHooks) {
    this.host = host;
    signal.onMatch = m => this.receive(m);
    signal.onStatus = connected => {
      if (!connected) this.fail(signal.gameRefused ? 'game' : 'unavailable');
    };
    signal.onGameRefused = () => this.fail('game');
  }

  start(ids: number[]): Promise<ResumeTicket> {
    return new Promise((resolve, reject) => {
      this.resolve = resolve;
      this.reject = reject;
      this.deadline = setTimeout(() => this.fail('timeout'), 15_000);
      if (!this.signal.connected) return this.fail('unavailable');
      if (this.host === this.self) {
        this.lastSent = stamp();
        this.signal.match({ t: 'start-match', self: this.self, ids });
      }
    });
  }

  bind(ticket: ResumeTicket): void {
    if (!this.term && this.self !== this.host && ticket.self === this.self) this.signal.match({ t: 'bind-match', ticket });
  }

  canAdvance(): boolean {
    return !this.stopped && !!this.term && !this.claiming && (this.host !== this.self || (!!this.granted && elapsed(this.granted) < LOCAL_LEASE_MS));
  }

  lostHost(): void {
    if (this.claiming || this.stopped) return;
    if (!this.term) return this.fail('unavailable');
    this.claiming = true;
    this.deadline = setTimeout(() => this.fail('timeout'), MATCH_LEASE_MS + 5000);
    this.poll();
  }

  stop(reason: ResumeReason = 'cancelled'): void {
    if (this.stopped) return;
    this.stopped = true;
    clearTimeout(this.deadline);
    clearInterval(this.timer);
    this.signal.onMatch = null;
    this.signal.onStatus = null;
    this.reject?.(new ResumeError(reason));
    this.reject = this.resolve = undefined;
  }

  private fail(reason: ResumeReason): void {
    if (this.stopped) return;
    this.stop(reason);
    this.hooks.failed(reason);
  }

  private poll(): void {
    if (this.host === this.self) {
      if (!this.canAdvance()) return this.fail('unavailable');
      if (elapsed(this.lastSent) < RENEW_MS) return;
    } else if (!this.claiming) return;
    this.lastSent = stamp();
    this.sent.set(this.serial + 1, this.lastSent);
    this.signal.match({ t: this.claiming ? 'claim' : 'lease', term: this.term, serial: ++this.serial });
  }

  private receive(m: MatchReply): void {
    if (this.stopped) return;
    switch (m.t) {
      case 'match-error':
        return this.fail(m.reason);
      case 'returning':
        if (this.canAdvance() && this.self === this.host) this.hooks.returning(m.peer, m.id);
        return;
      case 'resuming':
        this.host = m.host;
        this.term = m.term;
        this.timer = setInterval(() => this.poll(), 1000);
        this.hooks.connect(m.peer, m.host);
        return;
      case 'started':
      case 'bound': {
        const ticket = m.t === 'started' ? m.tickets.find(t => t.self === this.self) : m.ticket;
        if (!ticket || (m.t === 'bound' && m.host !== this.host)) return this.fail('unavailable');
        this.term = m.t === 'started' ? 1 : m.term;
        if (m.t === 'started') {
          this.granted = this.lastSent;
          if (!this.canAdvance()) return this.fail('timeout');
          for (const t of m.tickets) if (t.self !== this.self) this.hooks.invite(t.self, t);
        }
        clearTimeout(this.deadline);
        this.timer = setInterval(() => this.poll(), 1000);
        this.resolve?.(ticket);
        this.reject = this.resolve = undefined;
        return;
      }
      case 'authority': {
        if (m.term < this.term) return;
        const changed = m.term > this.term;
        if (m.host === this.self) {
          const sent = this.sent.get(m.serial);
          if (sent === undefined) return this.fail('unavailable');
          for (const serial of this.sent.keys()) if (serial <= m.serial) this.sent.delete(serial);
          this.granted = sent;
          if (elapsed(sent) >= LOCAL_LEASE_MS) return this.fail('timeout');
        }
        if (changed) this.sent.clear();
        this.term = m.term;
        this.claiming = false;
        clearTimeout(this.deadline);
        this.host = m.host;
        if (changed) this.hooks.elected(m.host);
      }
    }
  }
}
