/**
 * A typed command queue over a `Lockstep`: local commands are encoded and handed to the scheduler, and what runs is
 * always the copy decoded from the turn, identical on every peer.
 */
import type { Lockstep } from './lockstep.js';

/** The game's command format. `decode` returns null for data it does not accept (that entry is skipped). */
export interface CommandCodec<C> {
  encode(cmd: C): string;
  decode(data: string): C | null;
}

export class LockstepQueue<C> {
  constructor(readonly lockstep: Lockstep, private readonly codec: CommandCodec<C>) {}

  /** Issue a local command. */
  submit(cmd: C): void {
    this.lockstep.submit(this.codec.encode(cmd));
  }

  /** Commands for the next slot, in order (malformed entries dropped); null when the turn has not arrived (no slot consumed). */
  take(): C[] | null {
    const data = this.lockstep.take();
    if (!data) return null;
    const out: C[] = [];
    for (const d of data) {
      const c = this.codec.decode(d);
      if (c !== null) out.push(c);
    }
    return out;
  }
}
