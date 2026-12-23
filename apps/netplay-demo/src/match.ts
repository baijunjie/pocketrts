/**
 * The match of a real client: a race held by the host, and this client's way back to its seat. `MatchRecovery` decides
 * when to reconnect and from what. The host compares checksums and gives the seat back (`connectSeats`).
 */
import {
  MatchRecovery, ResumeError, channels, resumeMatch, type RecoverySource, type RoomSession,
} from '@pocketrts/net';
import type { ResumeTicket } from '@pocketrts/net/protocol';
import { isLobby, seatOf, type Lobby, type LobbyRules } from '@pocketrts/net/lobby/core';
import { connectSeats, type ReturnRefusal } from '@pocketrts/net/lobby/kit';
import { config } from './config.js';
import type { CuttableNetwork } from './cuttableNetwork.js';
import { GOAL, advance, checksum, isRace, tick, type Race } from './race.js';
import { recoveryText, resumeText } from './text.js';

/** Pace of the host's simulation (ms). */
const FRAME_MS = 250;
/** Failed attempts before the client gives up, with growing waits: about two minutes. */
const MAX_FAILURES = 12;

export interface MatchHooks {
  /** A recovered session: open its channels, `play` included. */
  attach(session: RoomSession, setup: Lobby<string>): void;
  /** This client is out of the match and has no session. */
  left(text: string, error: boolean): void;
  log(text: string): void;
  changed(): void;
}

export class ClientMatch {
  setup: Lobby<string> | null = null;
  /** The race as this client holds it. */
  race: Race | null = null;
  /** The host refused to give the seat back and only it can change that. */
  refused: ReturnRefusal | null = null;
  /** Members the host does not let back. */
  readonly barred = new Set<number>();
  readonly recovery: MatchRecovery;
  private session: RoomSession | null = null;
  private self = -1;
  private seats: ReturnType<typeof connectSeats<Race, 'advance', string>> | null = null;
  /** This client's copy went wrong while it was away. */
  private damaged = false;

  constructor(private readonly network: CuttableNetwork, private readonly store: string, private readonly hooks: MatchHooks) {
    this.recovery = new MatchRecovery({
      maxFailures: MAX_FAILURES,
      open: async (ticket, signal) => {
        // Without a network an attempt could only time out
        if (network.down) throw new ResumeError('unavailable');
        return resumeMatch(network.deps(), ticket, signal);
      },
      attach: (session, source) => {
        hooks.log(ATTACHED[source]);
        if (source === 'snapshot') {
          this.race = null;
          this.damaged = false;
        }
        hooks.attach(session, this.setup!);
      },
      failed: reason => {
        this.end();
        hooks.left(recoveryText(reason), true);
      },
    });
    this.recovery.onStatus = hooks.changed;
    setInterval(() => this.tick(), FRAME_MS);
  }

  /** In a match, connected or not. */
  get active(): boolean { return this.setup !== null; }
  get connected(): boolean { return this.session !== null; }
  /** It can come back after losing its connection. */
  get recoverable(): boolean { return this.recovery.stage !== 'idle' && this.recovery.stage !== 'failed'; }
  get canAct(): boolean { return !!this.seats?.canAct && !this.race?.lanes.includes(GOAL); }
  get inControl(): boolean { return !!this.seats && this.seats.status(this.self) === 'active'; }
  get sum(): number { return checksum(this.race); }
  get canDamage(): boolean { return this.recoverable && !this.connected && !!this.race && !this.damaged; }

  /** Lanes a stand-in plays, as this client knows. */
  covered(): number[] {
    return this.setup ? (this.seats?.state?.away ?? []).map(member => seatOf(this.setup!, member)) : [];
  }

  /** The lobby started a match. Its ticket is what brings this client back. */
  start(session: RoomSession, setup: Lobby<string>, ticket?: Promise<ResumeTicket>): void {
    this.race = null;
    this.damaged = false;
    this.barred.clear();
    this.play(session, setup);
    ticket?.then(t => {
      if (this.session !== session) return;
      this.recovery.track(session, t);
      this.save({ ticket: t, setup });
    }, () => {}); // The session closes itself
  }

  /** Open the match channel, on the first session and on each one that replaces it. */
  play(session: RoomSession, setup: Lobby<string>): void {
    this.session = session;
    this.setup = setup;
    this.self = session.self;
    this.refused = null;
    const lanes = setup.seats.length;
    const seats = (this.seats = connectSeats<Race, 'advance', string>(channels(session).channel('seats'), setup, {
      initial: { frame: 0, lanes: Array<number>(lanes).fill(0) },
      isData: (v): v is Race => isRace(v, lanes),
      reduce: (race, member) => advance(race, seatOf(setup, member)),
      apply: race => { this.race = this.damaged ? { ...race, frame: race.frame + 1 } : race; },
      checksum: () => checksum(this.race),
    }, { mayReturn: member => !this.barred.has(member) }));
    seats.onChange = () => {
      if (this.inControl) this.refused = null;
      this.hooks.changed();
    };
    seats.onEvent = e => {
      if (e.type === 'refused') this.refuse(session, e.reason);
      else if (e.type === 'returned' && e.member === session.self) {
        if (this.recovery.returned(session)) this.hooks.log('The host checked this copy. You control your seat again.');
      } else if (e.type === 'checked') {
        const who = session.members.get(e.member)?.name ?? `member #${e.member}`;
        this.hooks.log(`Checksum of ${who}: ${e.matches ? 'matches' : 'does not match'}.`);
      }
      this.hooks.changed();
    };
  }

  private refuse(session: RoomSession, reason: ReturnRefusal): void {
    if (reason === 'denied') {
      this.refused = reason;
      this.hooks.log('The host does not let you back. The computer keeps your seat.');
    } else {
      if (reason === 'mismatch') this.hooks.log('This copy does not match the host. It is discarded.');
      this.recovery.lost(session, { retained: true, transient: reason === 'unavailable' });
    }
  }

  /** The session ended. False if that ends this client's part in the match too. */
  closed(session: RoomSession): boolean {
    if (session !== this.session) return false;
    this.session = this.seats = null;
    if (!this.recoverable) {
      this.end();
      return false;
    }
    // Ignored if the recovery itself closed the session
    this.recovery.lost(session, { retained: !!this.race });
    return true;
  }

  request(): void { this.seats?.request('advance'); }

  cut(): void { this.network.cut(); }

  damage(): void {
    this.damaged = true;
    this.race = { ...this.race!, frame: this.race!.frame + 1 };
    this.hooks.changed();
  }

  /** Try again now: the network is back, or the host may have changed its mind. */
  retry(): void {
    this.network.restore();
    if (this.refused) {
      this.refused = null;
      this.seats?.retry();
    } else this.recovery.retry();
    this.hooks.changed();
  }

  /** Leave the match for good. Without a session nobody else reports it. */
  leave(): void {
    const { session } = this;
    this.network.restore();
    this.recovery.cancel();
    this.end();
    if (!session) this.hooks.left('You gave up your seat.', false);
  }

  /** Back in the room, or out of it: nothing to return to. */
  end(): void {
    this.recovery.finish();
    this.seats?.dispose();
    this.session = this.seats = this.setup = this.race = this.refused = null;
    this.damaged = false;
    this.save(null);
  }

  /** Continue after a page refresh. False without a match to return to. */
  resumeSaved(rules: (capacity: number, title: string) => LobbyRules<string>): boolean {
    if (this.active) return false;
    let saved: Saved | null = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(this.store) ?? 'null');
    } catch {
      // Storage may be unavailable or contain an incomplete record.
    }
    const ticket = saved?.ticket, setup = saved?.setup;
    if (saved?.url !== config.signalUrl || saved.game !== config.game || saved.version !== config.version ||
        !ticket || typeof ticket.match !== 'string' || !ticket.match || typeof ticket.token !== 'string' || !ticket.token ||
        setup?.phase !== 'playing' || !Array.isArray(setup.seats) ||
        !isLobby(setup, rules(setup.seats.length, setup.settings)) || seatOf(setup, ticket.self) < 0) {
      this.save(null);
      return false;
    }
    this.setup = setup;
    this.self = ticket.self;
    return this.recovery.resume(ticket);
  }

  statusText(): string {
    const { stage, reason, failures } = this.recovery;
    if (this.refused) return 'Connected, but the host does not let you back. The computer keeps your seat.';
    switch (stage) {
      case 'connecting': return 'Reconnecting…';
      case 'waiting': return this.network.down ? 'Your network is cut. The computer plays your seat.'
        : `${reason ? resumeText(reason) : 'The connection was lost.'} Trying again.`;
      case 'restoring': return 'Connected. The host is checking your copy, the computer still has your seat.';
      default: {
        const winner = this.race?.lanes.indexOf(GOAL) ?? -1;
        if (winner >= 0) return `Lane ${winner + 1} won. The host can finish the match.`;
        if (this.inControl) return this.seats!.canAct ? 'You control your seat.' : 'The host is gone. The service names a new one, within about 15 seconds.';
        return failures ? '' : 'Starting…';
      }
    }
  }

  private tick(): void {
    const { seats, setup } = this;
    if (seats?.isHost && setup) seats.update((race, away) => tick(race, away.map(member => seatOf(setup, member))));
    // Waits and elections change what to show without an event
    else if (this.active) this.hooks.changed();
  }

  /** A ticket is as good as the seat: this tab only, and gone with the match. */
  private save(match: { ticket: ResumeTicket; setup: Lobby<string> } | null): void {
    try {
      if (match) sessionStorage.setItem(this.store, JSON.stringify({ ...match, url: config.signalUrl, game: config.game, version: config.version }));
      else sessionStorage.removeItem(this.store);
    } catch {
      // Without storage a refresh leaves the match
    }
  }
}

interface Saved { ticket: ResumeTicket; setup: Lobby<string>; url: string; game: string; version: string }

const ATTACHED: Record<RecoverySource, string> = {
  retained: 'Connected again with the copy kept here.',
  snapshot: 'Connected again. The copy is rebuilt from the match.',
};
