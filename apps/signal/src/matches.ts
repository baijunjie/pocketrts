import { MATCH_LEASE_MS, MATCH_MAX_SEATS, type MatchRequest, type ResumeReason, type ResumeTicket } from '@pocketrts/net/protocol';
import type { ConnState, Effect } from './core.js';
import { sha256 } from './sha256.js';

// Web Crypto is available in both supported runtimes.
declare const crypto: { randomUUID(): string };

interface Match {
  id: string;
  version: string;
  host: number;
  term: number;
  until: number;
  /** Hash of the single-use invitation, then of the member's own private ticket. */
  seats: [number, string, boolean][];
}

export interface Binding {
  match: Match;
  id: number;
  pending: boolean;
  claiming?: boolean;
  /** Connection id of a replacement admitted during this term. */
  peer?: string;
}

/** Each live socket carries a copy for hibernation. No socket left means no surviving world to resume. */
export class Matches {
  private readonly groups = new Map<string, Set<ConnState>>();

  constructor(private readonly dirty: Set<string>) {}

  attach(c: ConnState, binding: Binding): void {
    let group = this.groups.get(binding.match.id);
    if (!group) this.groups.set(binding.match.id, group = new Set());
    const existing = group.values().next().value;
    if (existing) binding.match = existing.binding!.match;
    c.binding = binding;
    group.add(c);
    this.dirty.add(c.id);
  }

  detach(c: ConnState): void {
    if (!c.binding) return;
    const key = c.binding.match.id;
    const group = this.groups.get(key)!;
    group.delete(c);
    if (!group.size) this.groups.delete(key);
    delete c.binding;
    this.dirty.add(c.id);
  }

  canSignal(a: ConnState, b: ConnState): boolean {
    const x = a.binding, y = b.binding;
    return !!x && !!y && x.match === y.match && y.pending && x.id === x.match.host;
  }

  handle(c: ConnState, m: MatchRequest, now: number, out: Effect[], withdraw: () => void): Effect[] {
    const refuse = (reason: ResumeReason, who = c): Effect[] => {
      out.push({ to: who.id, msg: { t: 'match-error', reason } });
      return out;
    };
    const revoke = (who: ConnState): void => {
      this.detach(who);
      refuse('unavailable', who);
    };
    const b = c.binding;
    if (m.t === 'start-match') {
      if (b || !c.room || !c.version || !m.ids.includes(m.self) || new Set(m.ids).size !== m.ids.length
        || m.ids.length > Math.min(MATCH_MAX_SEATS, c.room.max)) return refuse('unavailable');
      const id = crypto.randomUUID();
      const tickets = m.ids.map(self => ({ match: id, self, token: crypto.randomUUID() }));
      const match: Match = {
        id, version: c.version, host: m.self, term: 1, until: now + MATCH_LEASE_MS,
        seats: tickets.map(t => [t.self, sha256(t.token), t.self === m.self]),
      };
      withdraw();
      this.attach(c, { match, id: m.self, pending: false });
      out.push({ to: c.id, msg: { t: 'started', tickets } });
      return out;
    }
    if (m.t === 'bind-match' || m.t === 'resume-match') {
      if (b || c.room || !c.version) return refuse('unavailable');
      const { match: key, self, token } = m.ticket;
      const group = [...(this.groups.get(key) ?? [])];
      const match = group[0]?.binding?.match;
      const seat = match?.seats.find(s => s[0] === self);
      if (!match || !seat || seat[1] !== sha256(token)) return refuse('expired');
      if (c.version !== match.version) return refuse('version');
      if (group.some(p => p.binding!.id === self)) return refuse('duplicate');
      const host = group.find(p => p.binding!.id === match.host);
      if (!host || match.until <= now) return refuse('unavailable');
      const pending = m.t === 'resume-match';
      if (pending !== seat[2]) return refuse('expired');
      delete c.joining;
      this.attach(c, { match, id: self, pending, peer: pending ? c.id : undefined });
      if (!pending) {
        const ticket: ResumeTicket = { match: key, self, token: crypto.randomUUID() };
        seat[1] = sha256(ticket.token);
        seat[2] = true;
        for (const p of group) this.dirty.add(p.id);
        out.push({ to: c.id, msg: { t: 'bound', ticket, host: match.host, term: match.term } });
      } else {
        out.push({ to: c.id, msg: { t: 'resuming', peer: host.id, host: match.host, term: match.term } });
        out.push({ to: host.id, msg: { t: 'returning', peer: c.id, id: self } });
      }
      return out;
    }
    if (!b || b.pending) return refuse('unavailable');
    const match = b.match;
    const group = this.groups.get(match.id)!;
    if (m.t === 'claim') {
      if (m.term !== match.term || b.id === match.host) return out;
      if (now < match.until) {
        // A healthy host's next renewal will resolve the partition. Otherwise the claimant retries at expiry.
        b.claiming = true;
        return out;
      }
      for (const p of group) {
        if (p.binding!.pending || p.binding!.id === match.host) revoke(p);
        else {
          delete p.binding!.claiming;
          delete p.binding!.peer;
        }
      }
      match.host = b.id;
      match.term++;
    } else {
      if (b.id !== match.host || now >= match.until) return refuse('unavailable');
      if (m.t === 'vacate' || m.t === 'activate') {
        const peer = [...group].find(p => p !== c && p.binding!.id === m.id && p.binding!.peer === m.peer);
        if (peer && m.t === 'vacate') revoke(peer);
        else if (peer) {
          peer.binding!.pending = false;
          this.dirty.add(peer.id);
        }
        return out;
      }
      if (m.t !== 'lease' || m.term !== match.term) return refuse('unavailable');
      for (const p of group) if (p.binding!.claiming) revoke(p);
    }
    match.until = now + MATCH_LEASE_MS;
    for (const p of group) {
      this.dirty.add(p.id);
      if (p === c || m.t === 'claim') {
        out.push({ to: p.id, msg: { t: 'authority', term: match.term, host: match.host, serial: m.serial } });
      }
    }
    return out;
  }
}
