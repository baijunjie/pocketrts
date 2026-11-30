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
 * `move`: player `p` sends its ship to (x, y) (the scheduler's `authorize` lets a player move only its own ship);
 * `gone`: the host-only system command inserted when a player is dropped.
 */
export type Command = { kind: 'move'; p: number; x: number; y: number } | { kind: 'gone'; id: number };

export const codec: CommandCodec<Command> = {
  encode: c => (c.kind === 'move' ? `move:${c.p},${c.x},${c.y}` : `gone:${c.id}`),
  decode: t => {
    const [kind, arg = ''] = t.split(':');
    if (kind === 'move') {
      const [p, x, y] = arg.split(',').map(Number);
      if ([p, x, y].every(Number.isInteger) && p >= 0 && x >= 0 && x < FIELD_W && y >= 0 && y < FIELD_H) return { kind, p, x, y };
    }
    const id = Number(arg);
    if (kind === 'gone' && Number.isInteger(id) && id >= 0) return { kind, id };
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
  alive: boolean;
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

const step1 = (from: number, to: number): number => from + Math.max(-SPEED, Math.min(SPEED, to - from));

export class World {
  slot = 0;
  readonly ships: Ship[];
  /** System events applied in the command stream, identical on every peer. */
  readonly events: string[] = [];

  constructor(players: number) {
    this.ships = Array.from({ length: players }, (_, i) => {
      const x = Math.round(((i + 1) * FIELD_W) / (players + 1));
      const y = FIELD_H >> 1;
      return { x, y, tx: x, ty: y, dist: 0, alive: true };
    });
  }

  /** One simulation slot: apply this slot's commands in order, then move every ship. */
  step(cmds: Command[]): void {
    for (const cmd of cmds) {
      if (cmd.kind === 'move') {
        const s = this.ships[cmd.p];
        if (s?.alive) [s.tx, s.ty] = [cmd.x, cmd.y];
      } else if (this.ships[cmd.id]?.alive) {
        this.ships[cmd.id].alive = false;
        this.events.push(`slot ${this.slot}: player ${cmd.id}'s ship left the field`);
      }
    }
    for (const s of this.ships) {
      if (!s.alive) continue;
      const x = step1(s.x, s.tx), y = step1(s.y, s.ty);
      s.dist += Math.abs(x - s.x) + Math.abs(y - s.y);
      s.x = x;
      s.y = y;
    }
    this.slot++;
  }

  checksum(): number {
    let h = mix(0x811c9dc5, this.slot);
    for (const s of this.ships) h = mix(mix(mix(mix(h, s.x), s.y), s.dist), s.alive ? 1 : 0);
    return h | 0;
  }
}
