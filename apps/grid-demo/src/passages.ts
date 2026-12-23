/**
 * The "Who can get there?" map: a river, a walled town and a quarry with passages that open and close, three unit
 * classes that may use different ones, and the order a unit gets when its destination is out of reach. No DOM here.
 */
import { cornerFree, GridReach, LocalPathfinder, type FlowLayer, type LocalStepRules, type ReachArea, type ReachResult } from '@pocketrts/grid';

export const PW = 44, PH = 26;

export const PASSAGES = [
  { id: 'bridge', name: 'Bridge', rect: [12, 6, 15, 7] },
  { id: 'ford', name: 'Ford', rect: [12, 19, 15, 20] },
  { id: 'gate', name: 'Town gate', rect: [24, 11, 24, 12] },
] as const;
export type PassageId = (typeof PASSAGES)[number]['id'];

export const CLASSES = [
  { id: 'infantry', name: 'Infantry', note: 'all open paths' },
  { id: 'wagon', name: 'Wagon', note: 'cannot use the ford' },
  { id: 'sapper', name: 'Sapper', note: 'cuts through timber' },
] as const;
export type ClassId = (typeof CLASSES)[number]['id'];

export type Ground = 'plain' | 'water' | 'stone' | 'timber' | 'quarry' | PassageId;

/** Cells a search from the destination may collect: more than the town (108) or the quarry (24), less than a bank of the river. */
export const LIMIT = 200;

export const cellOf = (x: number, y: number): number => y * PW + x;

/** What each cell is, passages included whether open or not; the outer ring is stone. */
export const GROUND: readonly Ground[] = (() => {
  const g = new Array<Ground>(PW * PH).fill('plain');
  const rect = (x0: number, y0: number, x1: number, y1: number, kind: Ground): void => {
    for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) g[cellOf(x, y)] = kind;
  };
  rect(12, 1, 15, PH - 2, 'water');
  rect(24, 5, 37, 15, 'stone');
  rect(25, 6, 36, 14, 'plain');
  rect(29, 15, 32, 15, 'timber');
  rect(33, 19, 38, 22, 'quarry');
  for (const { id, rect: [x0, y0, x1, y1] } of PASSAGES) rect(x0, y0, x1, y1, id);
  rect(0, 0, PW - 1, 0, 'stone');
  rect(0, PH - 1, PW - 1, PH - 1, 'stone');
  rect(0, 0, 0, PH - 1, 'stone');
  rect(PW - 1, 0, PW - 1, PH - 1, 'stone');
  return g;
})();

type Layer = FlowLayer & LocalStepRules & { readonly block: Uint8Array };

/** What a unit does when it is ordered to `goal`. */
export interface Order {
  goal: number;
  /** What the bounded search from the goal found, or `blocked` when nobody of the class can stand there. */
  result: ReachResult | 'blocked';
  /** The closed-off place around the goal, when the unit cannot get into it. */
  area: ReachArea | null;
  /** Where the unit goes: the goal, the nearest cell it can reach instead, or its own cell when there is none. */
  to: number;
  /** The cells it walks, its own first. */
  path: number[];
}

export class Passages {
  /** Raised whenever a passage opens or closes: what `GridReach` remembers goes by it. */
  revision = 1;
  readonly open: Record<PassageId, boolean> = { bridge: true, ford: true, gate: true };
  readonly layers: Record<ClassId, Layer>;
  readonly reach = new GridReach(PW, PH, this, LIMIT);
  private readonly finder = new LocalPathfinder(PW * PH);

  constructor() {
    const layer = (): Layer => {
      const block = new Uint8Array(PW * PH);
      return {
        cost: new Uint16Array(PW * PH), block,
        // The quarry's edge is a drop: units can climb down into it but not back out
        canStep: (a, b) => GROUND[a] !== 'quarry' || GROUND[b] === 'quarry',
        canStepDiag: (a, b) => cornerFree(block, PW, a, b) && (GROUND[a] === 'quarry') === (GROUND[b] === 'quarry'),
      };
    };
    this.layers = { infantry: layer(), wagon: layer(), sapper: layer() };
    this.refresh();
  }

  setOpen(id: PassageId, open: boolean): void {
    this.open[id] = open;
    this.refresh();
  }

  private refresh(): void {
    for (const { id } of CLASSES) {
      const { cost, block } = this.layers[id];
      for (let c = 0; c < cost.length; c++) {
        const ok = this.passable(id, GROUND[c]);
        cost[c] = ok ? 10 : 0;
        block[c] = ok ? 0 : 1;
      }
    }
    this.revision++;
  }

  private passable(unit: ClassId, ground: Ground): boolean {
    switch (ground) {
      case 'plain': case 'quarry': return true;
      case 'water': case 'stone': return false;
      case 'timber': return unit === 'sapper';
      case 'ford': return this.open.ford && unit !== 'wagon';
      default: return this.open[ground];
    }
  }

  /** Send a unit of class `unit` standing on `from` to `goal`, or as near to it as it can get. */
  order(unit: ClassId, from: number, goal: number): Order {
    const layer = this.layers[unit], { reach } = this;
    // A search from an impassable goal would find the cells next to it, which is right for a building but not for a place to stand
    const result = layer.block[goal] ? 'blocked' : reach.check(layer, from, [goal]);
    let to = goal;
    if (result !== 'reachable') {
      // Over the limit says only that the goal is not in a small closed-off place; looking outwards from the unit settles it
      to = reach.nearestReachable(layer, from, goal, Infinity);
      if (to < 0) to = from;
    }
    const area = result === 'cut-off' && to !== goal ? reach.area(layer, [goal]) : null;
    const { finder } = this;
    const path = to !== from && finder.find(PW, PH, from, to, Infinity, layer) ? Array.from(finder.path.subarray(0, finder.length)).reverse() : [from];
    return { goal, result, area, to, path };
  }
}
