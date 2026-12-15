/** The army the demo fields: its unit classes and how many units of each. No DOM here. */
import type { FormationUnit } from '@pocketrts/grid';
import { CELL } from './map.js';

export interface UnitClass extends FormationUnit {
  name: string;
  color: string;
}

export interface Army {
  /** The unit classes, front rank first, and how many units of each. */
  classes: readonly UnitClass[];
  counts: readonly number[];
  /**
   * The size of its units relative to the ones the package's formation defaults were made for (about 12 across): the
   * factor `formationShape` is given.
   */
  scale: number;
}

/**
 * The cell size the unit figures below are given against. Radii and speeds are scaled by `CELL / BASE_CELL`, so the
 * march rules (`marchRules(CELL / 32)`) meet the proportions they were made for.
 */
const BASE_CELL = 32;

/**
 * A mixed army of 549 units, large enough that its column is wider than most gates and streets of the preset maps.
 * Per unit class: name, rank class, radius and speed against `BASE_CELL`, how many of them, and a colour. The unit
 * classes that share a rank class stand side by side in its ranks and march one behind the other, in this order.
 */
const CLASSES: readonly (readonly [string, number, number, number, number, string])[] = [
  ['Heavy cavalry', 0, 9, 105, 86, '#ef4444'],
  ['Pikemen', 1, 6, 56, 107, '#3b82f6'],
  ['Swordsmen', 1, 6, 56, 107, '#06b6d4'],
  ['Horse archers', 2, 9, 137, 57, '#f97316'],
  ['Crossbowmen', 3, 6, 55, 102, '#22c55e'],
  ['Archers', 3, 6, 56, 64, '#eab308'],
  ['Rocket carts', 4, 12, 33, 17, '#a855f7'],
  ['Catapults', 4, 12, 28, 9, '#ec4899'],
];

export const ARMY: Army = {
  classes: CLASSES.map(([name, row, radius, speed, , color], kind) => ({
    name, row, kind, radius: (radius * CELL) / BASE_CELL, speed: (speed * CELL) / BASE_CELL, color,
  })),
  counts: CLASSES.map(u => u[4]),
  scale: CELL / BASE_CELL,
};
