import { seatOf, type Lobby } from './seats.js';

export type ControlEvent =
  | { type: 'takeover' | 'handback'; seat: number }
  | { type: 'pause'; paused: boolean };

/** Pass the first three functions to the turn scheduler and returned to its verified-return hook.
 * decodeSeat must reject malformed data and every system command by returning null. */
export function matchHooks<S, D = never>(setup: Lobby<S, D>, encode: (event: ControlEvent) => string,
  decodeSeat: (command: string) => number | null, confirmReturn: (member: number) => void,
  numbering: 'seat' | 'occupied' = 'seat') {
  if (setup.phase !== 'playing') throw new Error('matchHooks requires a playing lobby');
  const roster = numbering === 'seat' ? setup
    : { ...setup, seats: setup.seats.filter(s => s.kind === 'human' || s.kind === 'ai') };
  function commands(member: number, type: 'takeover' | 'handback'): string[] {
    const seat = seatOf(roster, member);
    return seat < 0 ? [] : [encode({ type, seat })];
  }
  return {
    authorize(from: number, data: string): boolean {
      const seat = seatOf(roster, from);
      return seat >= 0 && decodeSeat(data) === seat;
    },
    dropCommands: (member: number) => commands(member, 'takeover'),
    returnCommands: (member: number) => commands(member, 'handback'),
    returned: (member: number) => confirmReturn(member),
    pause(from: number, host: number, paused: boolean): string | null {
      return from === host ? encode({ type: 'pause', paused }) : null;
    },
  };
}

/** Apply ordered events on the simulation side. Persist this data alongside the simulation. */
export interface MatchControl {
  paused: boolean;
  delegated: number[];
}

export function applyControl(control: MatchControl, event: ControlEvent,
  delegate: (seat: number, active: boolean) => void): void {
  if (event.type === 'pause') {
    control.paused = event.paused;
    return;
  }
  const active = event.type === 'takeover';
  const index = control.delegated.indexOf(event.seat);
  if (active === (index >= 0)) return;
  delegate(event.seat, active);
  if (active) control.delegated.push(event.seat);
  else control.delegated.splice(index, 1);
}

/** One instance per room or match. Use the receiver's monotonic clock in milliseconds. */
export class ChatGate {
  private readonly times = new Map<number, number[]>();
  private readonly sequence = new Map<number, number>();
  private readonly muted = new Set<number>();

  constructor(readonly limit: number, readonly windowMs: number, readonly maxLength: number) {
    if (![limit, maxLength].every(v => Number.isSafeInteger(v) && v > 0) || !Number.isFinite(windowMs) || windowMs <= 0) {
      throw new RangeError('limit and maxLength must be positive integers and windowMs finite and positive');
    }
  }

  mute(member: number, muted: boolean): void {
    if (muted) this.muted.add(member);
    else this.muted.delete(member);
  }

  /** A replacement ordered channel starts at zero. Keep the sender's rate limit and mute across connections. */
  restartSequence(member: number): void {
    this.sequence.delete(member);
  }

  /** Supply a per-sender increasing sequence on ordered channels to reject replays. */
  accept(member: number, text: string, nowMs: number, sequence?: number): boolean {
    if (!Number.isSafeInteger(member) || member < 0) return false;
    if (sequence !== undefined) {
      if (!Number.isSafeInteger(sequence) || sequence <= (this.sequence.get(member) ?? -1)) return false;
      this.sequence.set(member, sequence);
    }
    if (!Number.isFinite(nowMs) || this.muted.has(member) || typeof text !== 'string' ||
        text.length > this.maxLength || !text.trim()) return false;
    const recent = (this.times.get(member) ?? []).filter(t => nowMs - t < this.windowMs);
    if (recent.length >= this.limit) return false;
    recent.push(nowMs);
    this.times.set(member, recent);
    return true;
  }
}
