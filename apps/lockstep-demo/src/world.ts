/**
 * The deterministic world every simulated peer runs: one ship per player on a small field. Commands set a ship's
 * target; each simulation slot moves every ship a fixed integer distance towards its target. Integer arithmetic
 * only, so every peer that applies the same commands in the same slots holds the same world and the same checksum.
 */
import type { CommandCodec } from '@pocketrts/lockstep';

export const FIELD_W = 300;
export const FIELD_H = 200;
/** Distance a ship moves per slot, per axis. */
const SPEED = 3;

/**
 * `move`: player `p` sends its ship to (x, y). `takeover` and `handback` are ordered by the host only, when a player is
 * dropped and when its return is verified.
 */
export type Command = { kind: 'move'; p: number; x: number; y: number } | { kind: 'takeover' | 'handback'; p: number };

export const codec: CommandCodec<Command> = {
  encode: c => (c.kind === 'move' ? `move:${c.p},${c.x},${c.y}` : `${c.kind}:${c.p}`),
  decode: t => {
    const [kind, arg = ''] = t.split(':');
    if (kind === 'move') {
      const [p, x, y] = arg.split(',').map(Number);
      if ([p, x, y].every(Number.isInteger) && p >= 0 && x >= 0 && x < FIELD_W && y >= 0 && y < FIELD_H) return { kind, p, x, y };
    }
    const p = Number(arg);
    if ((kind === 'takeover' || kind === 'handback') && arg && Number.isInteger(p) && p >= 0) return { kind, p };
    return null;
  },
};

export interface Ship {
  x: number;
  y: number;
  tx: number;
  ty: number;
  /** Total distance moved: depends on the whole path, so a difference never heals once two worlds disagree. */
  dist: number;
  /** The computer steers while the player is away. */
  ai: boolean;
}

/** FNV-1a step over a 32-bit state. */
function mix(h: number, value: number): number {
  let x = h;
  for (let i = 0; i < 4; i++) {
    x ^= (value >>> (i * 8)) & 0xff;
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x;
}

/** Slots between two course changes of the computer. */
const AI_SLOTS = 45;

const step1 = (from: number, to: number): number => from + Math.max(-SPEED, Math.min(SPEED, to - from));

export class World {
  slot = 0;
  ships: Ship[];

  constructor(players: number) {
    this.ships = Array.from({ length: players }, (_, i) => {
      const x = Math.round(((i + 1) * FIELD_W) / (players + 1));
      const y = FIELD_H >> 1;
      return { x, y, tx: x, ty: y, dist: 0, ai: false };
    });
  }

  /** One simulation slot: apply this slot's commands in order, then move every ship. */
  step(cmds: Command[]): void {
    for (const cmd of cmds) {
      const s = this.ships[cmd.p];
      if (!s) continue;
      if (cmd.kind === 'move') [s.tx, s.ty] = [cmd.x, cmd.y];
      else {
        s.ai = cmd.kind === 'takeover';
        // Hold position until the next order
        [s.tx, s.ty] = [s.x, s.y];
      }
    }
    this.ships.forEach((s, id) => {
      if (s.ai && this.slot % AI_SLOTS === 0) {
        // A course derived from the slot alone, so every client computes the same one
        const h = mix(mix(0x811c9dc5, this.slot), id);
        s.tx = 20 + (h % (FIELD_W - 40));
        s.ty = 20 + ((h >>> 12) % (FIELD_H - 40));
      }
      const x = step1(s.x, s.tx), y = step1(s.y, s.ty);
      s.dist += Math.abs(x - s.x) + Math.abs(y - s.y);
      s.x = x;
      s.y = y;
    });
    this.slot++;
  }

  checksum(): number {
    let h = mix(0x811c9dc5, this.slot);
    for (const s of this.ships) h = [s.x, s.y, s.tx, s.ty, s.dist, s.ai ? 1 : 0].reduce(mix, h);
    return h | 0;
  }

  save(): Uint8Array {
    return new TextEncoder().encode(JSON.stringify({ slot: this.slot, ships: this.ships }));
  }

  restore(data: Uint8Array): void {
    const saved = JSON.parse(new TextDecoder().decode(data)) as { slot: number; ships: Ship[] };
    if (!Number.isSafeInteger(saved.slot) || saved.ships.length !== this.ships.length) throw new Error('unexpected snapshot');
    this.slot = saved.slot;
    this.ships = saved.ships;
  }
}
