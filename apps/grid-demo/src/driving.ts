/** The "Room to turn" yard: walls, a house and three bodies to steer among them. No DOM here. */
import { dmath } from '@pocketrts/determinism';
import { type Body, bodyRectGap, type BodyShape, ObstacleContacts, orientBody, type SettleResult } from '@pocketrts/grid';

export const DW = 40, DH = 22, DCELL = 16;
export const STEP = 1 / 30;
/** Radians off the heading from which a body backs up to a point instead of turning round. */
const BEHIND = Math.PI / 2;
/** The most a contact may move a body in one step. Well under a cell, so nobody comes out behind the house. */
const MAX_PUSH = DCELL / 2;

export const BODIES = [
  { id: 'tank', name: 'Tank', shape: { halfLength: 20, halfWidth: 11, cornerRadius: 2 }, speed: 90, turn: 1.8 },
  { id: 'truck', name: 'Truck, long nose', shape: { halfLength: 32, halfWidth: 9, forwardOffset: 9, cornerRadius: 3 }, speed: 120, turn: 1.6 },
  { id: 'soldier', name: 'Soldier', shape: { radius: 6 }, speed: 80, turn: 9 },
] as const satisfies readonly { id: string; name: string; shape: BodyShape; speed: number; turn: number }[];
export type BodyId = (typeof BODIES)[number]['id'];

const walls = new Float32Array(DW * DH), blocked = new Uint8Array(DW * DH);
const run = (x: number, y: number, dx: number, dy: number, n: number, half: number): void => {
  for (let i = 0; i < n; i++) walls[(y + i * dy) * DW + x + i * dx] = half;
};
// A yard with a thick wall that ends in the open, and a fence slanting away from its corner
run(7, 5, 1, 0, 11, 5);
run(7, 6, 0, 1, 10, 5);
run(20, 4, 1, 1, 10, 2);
// An alley four cells wide: the tank turns in it, the truck does not
run(12, 13, 1, 0, 12, 3);
run(12, 17, 1, 0, 12, 3);
walls[11 * DW + 33] = 7;
/** Cells, both ends included. */
export const HOUSE = { x0: 31, y0: 14, x1: 35, y1: 17 } as const;
for (let y = HOUSE.y0; y <= HOUSE.y1; y++) for (let x = HOUSE.x0; x <= HOUSE.x1; x++) blocked[y * DW + x] = 1;
for (let x = 0; x < DW; x++) blocked[x] = blocked[(DH - 1) * DW + x] = 1;
for (let y = 0; y < DH; y++) blocked[y * DW] = blocked[y * DW + DW - 1] = 1;
export { blocked as BLOCKED, walls as WALLS };

export class Driver {
  readonly contacts = new ObstacleContacts({ w: DW, h: DH, cellSize: DCELL, walls, blocked });
  x = 0;
  y = 0;
  radians = 0;
  body!: Body;
  /** Where the last step wanted to put the body before it was separated. */
  wanted!: { body: Body; x: number; y: number };
  /** Of the last step: turning first, then driving. */
  turning: SettleResult = 'clear';
  driving: SettleResult = 'clear';
  kind!: (typeof BODIES)[number];

  constructor(id: BodyId = 'tank') {
    this.reset(id);
  }

  reset(id: BodyId): void {
    this.kind = BODIES.find(b => b.id === id)!;
    this.place(12.5 * DCELL, 9.5 * DCELL, 0);
  }

  place(x: number, y: number, radians: number): void {
    this.body = orientBody(this.kind.shape, radians);
    Object.assign(this, { x, y, radians, turning: 'clear', driving: 'clear' });
    this.wanted = { body: this.body, x, y };
  }

  /** One step: `turn` and `drive` from -1 to 1. A turn or a move there is no room for does not happen. */
  step(turn: number, drive: number): void {
    const { contacts, kind } = this, at = { x: this.x, y: this.y };
    this.turning = this.driving = 'clear';
    if (turn) {
      const radians = this.radians + turn * kind.turn * STEP, body = orientBody(kind.shape, radians);
      this.wanted = { body, x: this.x, y: this.y };
      this.turning = contacts.settle(body, this.x, this.y, at, 'all', MAX_PUSH);
      if (this.turning !== 'stuck') Object.assign(this, { body, radians, x: at.x, y: at.y });
    }
    if (drive) {
      const go = drive * kind.speed * STEP, x = this.x + this.body.fx * go, y = this.y + this.body.fy * go;
      if (this.turning === 'clear') this.wanted = { body: this.body, x, y };
      this.driving = contacts.settle(this.body, x, y, at, 'all', MAX_PUSH);
      if (this.driving !== 'stuck') Object.assign(this, at);
    }
    if (this.turning === 'clear' && this.driving === 'clear') this.wanted = { body: this.body, x: this.x, y: this.y };
  }

  /** One step towards a point: turn on the spot while it lies to the side, then drive, in reverse if it lies behind. True once there. */
  steer(x: number, y: number): boolean {
    const dx = x - this.x, dy = y - this.y, away = dmath.hypot(dx, dy);
    if (away < 4) return true;
    const { fx, fy } = this.body, ahead = dmath.atan2(fx * dy - fy * dx, fx * dx + fy * dy);
    const back = Math.abs(ahead) > BEHIND, off = back ? ahead - Math.sign(ahead) * Math.PI : ahead;
    const most = this.kind.turn * STEP;
    this.step(Math.max(-1, Math.min(1, off / most)),
      Math.abs(off) < 0.5 ? (back ? -1 : 1) * Math.min(1, away / (this.kind.speed * STEP)) : 0);
    return false;
  }

  /** World units from the body to the house. */
  get reach(): number {
    return bodyRectGap(this.body, this.x, this.y,
      HOUSE.x0 * DCELL, HOUSE.y0 * DCELL, (HOUSE.x1 + 1) * DCELL, (HOUSE.y1 + 1) * DCELL);
  }
}
