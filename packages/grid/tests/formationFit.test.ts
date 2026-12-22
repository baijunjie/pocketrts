import { describe, expect, it } from 'vitest';
import { fitFormation, formationShape, lineFormation, type FormationUnit } from '../src/index.js';

const GAP = 3;

it('checks walk distance at most once per candidate when no spot fits', () => {
  let calls = 0;
  const at = { sx: Float32Array.of(0), sy: Float32Array.of(0) };
  const fit = fitFormation(at, [pike], 0, 0, 1, 0, () => false, {
    walk: () => { calls++; return Infinity; }, reach: 10, ring: 100, gather: 1,
  });
  expect(fit.left).toBe(1);
  expect(calls).toBeLessThanOrEqual(21 * 21);
});
const cavalry: FormationUnit = { row: 0, radius: 9, speed: 3.2, kind: 0 };
const pike: FormationUnit = { row: 1, radius: 6, speed: 1.6, kind: 1 };
const sword: FormationUnit = { row: 1, radius: 6, speed: 1.6, kind: 2 };
const archer: FormationUnit = { row: 2, radius: 6, speed: 1.5, kind: 3 };
const army = (): FormationUnit[] => [...Array(30).fill(archer), ...Array(40).fill(pike), ...Array(40).fill(sword), ...Array(24).fill(cavalry)];
const sp = (u: FormationUnit): number => u.radius * 2 + GAP;

/** A room about (0, 0), `w` wide and `h` high, with a door `door` wide in the middle of its west wall; walls `T` thick. */
const T = 16;
function room(w: number, h: number, door: number): (x: number, y: number) => boolean {
  return (x, y) => {
    const inside = Math.abs(x) < w / 2 && Math.abs(y) < h / 2;
    const wall = !inside && Math.abs(x) < w / 2 + T && Math.abs(y) < h / 2 + T;
    if (wall && x < 0 && Math.abs(y) < door / 2) return true;
    return !wall;
  };
}

/** Whether a body of radius r stands clear at (x, y): its middle and eight points round its edge, along the facing (dx, dy) and across it. */
function clear(fits: (x: number, y: number) => boolean, x: number, y: number, r: number, dx: number, dy: number): boolean {
  if (!fits(x, y)) return false;
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4, ex = Math.cos(a) * dx - Math.sin(a) * dy, ey = Math.cos(a) * dy + Math.sin(a) * dx;
    if (!fits(x + ex * r, y + ey * r)) return false;
  }
  return true;
}

/**
 * The checks every fit keeps: a spot with the body clear on it untouched; every other member (its spot in a wall, or
 * beside one with the body reaching into it) moved to free ground with the body clear, on the formation's grid;
 * all apart.
 */
function check(us: FormationUnit[], f: { sx: Float32Array; sy: Float32Array }, fit: ReturnType<typeof fitFormation>, fits: (x: number, y: number) => boolean, dx: number, dy: number): void {
  expect(fit.left).toBe(0);
  for (let m = 0; m < us.length; m++) {
    const r = us[m].radius;
    if (clear(fits, f.sx[m], f.sy[m], r, dx, dy)) {
      expect(fit.moved[m], `member ${m} keeps its spot`).toBe(0);
      expect(fit.sx[m]).toBe(f.sx[m]);
      expect(fit.sy[m]).toBe(f.sy[m]);
      continue;
    }
    expect(fit.moved[m]).toBe(1);
    expect(clear(fits, fit.sx[m], fit.sy[m], r, dx, dy), `member ${m} stands with its body clear`).toBe(true);
    // Whole spacings from the spot it had, along the facing and across it
    const rx = fit.sx[m] - f.sx[m], ry = fit.sy[m] - f.sy[m], s = sp(us[m]);
    const along = (rx * dx + ry * dy) / s, across = (ry * dx - rx * dy) / s;
    expect(Math.abs(along - Math.round(along))).toBeLessThan(0.01);
    expect(Math.abs(across - Math.round(across))).toBeLessThan(0.01);
  }
  for (let a = 0; a < us.length; a++) {
    for (let b = a + 1; b < us.length; b++) {
      const d = Math.hypot(fit.sx[a] - fit.sx[b], fit.sy[a] - fit.sy[b]);
      expect(d, `members ${a} and ${b} apart`).toBeGreaterThan((sp(us[a]) + sp(us[b])) / 2 * 0.97);
    }
  }
}

describe('fitFormation', () => {
  it('leaves a formation on open ground as it is', () => {
    const us = army(), f = lineFormation(us, 0, 0, 1, 0, null, { gap: GAP });
    const fit = fitFormation(f, us, 0, 0, 1, 0, () => true, { gap: GAP });
    expect(fit.count).toBe(0);
    expect(Array.from(fit.sx)).toEqual(Array.from(f.sx));
    expect(Array.from(fit.sy)).toEqual(Array.from(f.sy));
  });

  it.each(['line', 'wedge'] as const)('in a room too small for it, a %s keeps the spots inside and moves only the others, onto its own grid', shape => {
    const us = army(), options = { ...formationShape(shape, 1), gap: GAP };
    const f = lineFormation(us, 0, 0, 1, 0, null, options);
    const fits = room(120, 120, 40);
    const fit = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP });
    expect(fit.count).toBeGreaterThan(10);
    expect(fit.count).toBeLessThan(us.length);
    check(us, f, fit, fits, 1, 0);
  });

  it('keeps a spot in a doorway and fits a formation facing any way', () => {
    const us = army(), dx = Math.SQRT1_2, dy = -Math.SQRT1_2;
    const f = lineFormation(us, 0, 0, dx, dy, null, { gap: GAP });
    const fits = room(140, 100, 40);
    const fit = fitFormation(f, us, 0, 0, dx, dy, fits, { gap: GAP });
    check(us, f, fit, fits, dx, dy);
    // The doorway is ground like any other: a spot in it stands
    const door = fitFormation({ sx: Float32Array.of(-78), sy: Float32Array.of(0) }, [pike], 0, 0, 1, 0, fits, { gap: GAP });
    expect(door.count).toBe(0);
  });

  it('keeps every spot the body is clear on exactly, and a member whose body would reach into a wall steps aside on its own', () => {
    // A wall along x = 100: everything east of it cannot be stood on
    const fits = (x: number, y: number): boolean => x < 100;
    const us: FormationUnit[] = [pike, pike, pike];
    // The first spot is four world units from the wall, its body two into it; the others stand clear
    const f = { sx: Float32Array.of(96, 80, 80), sy: Float32Array.of(0, 15, 30) };
    const fit = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP });
    expect(Array.from(fit.moved)).toEqual([1, 0, 0]);
    expect([fit.sx[1], fit.sy[1], fit.sx[2], fit.sy[2]]).toEqual([80, 15, 80, 30]);
    // One spacing back in its own file: the nearest place of the formation's grid where its body is clear, beside
    // the others of its class
    expect([fit.sx[0], fit.sy[0]]).toEqual([96 - sp(pike), 0]);
    expect(clear(fits, fit.sx[0], fit.sy[0], pike.radius, 1, 0)).toBe(true);
  });

  it('has a member that steps aside stand beside its own unit class, not at the nearest place among another', () => {
    // Five pikes in a row facing east, three swords behind them; a rock on the southern sword's spot and west of it
    const fits = (x: number, y: number): boolean => !(x < -8 && y > 7);
    const us: FormationUnit[] = [pike, pike, pike, pike, pike, sword, sword, sword];
    const f = { sx: Float32Array.of(0, 0, 0, 0, 0, -15, -15, -15), sy: Float32Array.of(-30, -15, 0, 15, 30, -30, -15, 30) };
    const fit = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP });
    expect(Array.from(fit.moved)).toEqual([0, 0, 0, 0, 0, 0, 0, 1]);
    // The nearest free place of the grid is ahead of the pikes in its own file, at (15, 30); it stands beside the
    // other swords instead, two files over
    expect([fit.sx[7], fit.sy[7]]).toEqual([-15, 0]);
  });

  it('moves a spot along its own file first, and the front ranks take the places nearest theirs', () => {
    // A wall across the formation's front half: the members in it go back along their files
    const us = army(), f = lineFormation(us, 0, 0, 1, 0, null, { gap: GAP });
    let front = -Infinity;
    for (let m = 0; m < us.length; m++) front = Math.max(front, f.sx[m]);
    const fits = (x: number): boolean => x < front - 30 || x > front + 400;
    const fit = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP });
    check(us, f, fit, fits, 1, 0);
    for (let m = 0; m < us.length; m++) {
      if (!fit.moved[m]) continue;
      expect(Math.abs(fit.sy[m] - f.sy[m]), `member ${m} stays in its file`).toBeLessThan(0.01);
      expect(fit.sx[m]).toBeLessThan(f.sx[m]);
    }
    // Of two moved members in files that overlap, the one of the rank class ahead stands ahead
    for (let a = 0; a < us.length; a++) {
      for (let b = 0; b < us.length; b++) {
        if (!fit.moved[a] || !fit.moved[b] || us[a].row >= us[b].row || Math.abs(fit.sy[a] - fit.sy[b]) > 1) continue;
        expect(fit.sx[a]).toBeGreaterThan(fit.sx[b]);
      }
    }
  });

  it('takes a place near the goal by the way there before one just behind a wall', () => {
    // A wall right behind the spot, open ground beyond it: by grid order the place beyond the wall is nearest
    const fits = (x: number): boolean => x < -20 || x > 60;
    const at = { sx: Float32Array.of(0), sy: Float32Array.of(0) };
    const plain = fitFormation(at, [pike], 100, 0, 1, 0, fits, { gap: GAP });
    expect(plain.sx[0]).toBeLessThan(0);
    // The ground beyond the wall is a long way round
    const walk = (x: number): number => (x < 0 ? 1000 : Math.abs(x - 100));
    const walked = fitFormation(at, [pike], 100, 0, 1, 0, fits, { gap: GAP, walk, ring: 100 });
    expect(walked.sx[0]).toBeGreaterThan(60);
  });

  it('gives up a spot that is only reached by a long way round: its member stands beside its own unit class', () => {
    // A line of eight pikemen across the goal, a wall between the three southernmost and the rest: the ground
    // beyond the wall can be stood on, but the way there from the goal is three times the straight distance
    const us = Array<FormationUnit>(8).fill(pike), s = sp(pike);
    const at = { sx: new Float32Array(8), sy: Float32Array.from({ length: 8 }, (_, k) => (k - 3.5) * s) };
    const fits = (_x: number, y: number): boolean => Math.abs(y - s) > 0.5;
    const walk = (x: number, y: number): number => (y > s ? 3 * Math.hypot(x, y) + 200 : Math.hypot(x, y));
    const kept = fitFormation(at, us, 0, 0, 1, 0, fits, { gap: GAP });
    expect(kept.count).toBe(0);
    // (three of eight would be gathered about the goal: this is about the members that step aside one by one)
    const fit = fitFormation(at, us, 0, 0, 1, 0, fits, { gap: GAP, walk, ring: 100, gather: 1 });
    expect(fit.count).toBe(3);
    expect(fit.left).toBe(0);
    for (let m = 0; m < 8; m++) {
      expect(fit.moved[m]).toBe(m >= 5 ? 1 : 0);
      // (on the goal's side of the wall, on the formation's grid, apart from every other)
      expect(fit.sy[m]).toBeLessThan(s);
      for (let k = 0; k < m; k++) expect(Math.hypot(fit.sx[m] - fit.sx[k], fit.sy[m] - fit.sy[k])).toBeGreaterThan(s * 0.97);
    }
    // A way that is long only because the spot is far is no way round
    const far = fitFormation(at, us, 0, 0, 1, 0, fits, { gap: GAP, walk: (x, y) => 1.2 * Math.hypot(x, y), ring: 100 });
    expect(far.count).toBe(0);
  });

  it('gathers the army about the goal where the formation does not fit: on the ground nearest by the way there, each unit class a block', () => {
    // A room that takes about a third of the army, its door in the west wall; the way to a point is straight inside
    // the room and through the middle of the door from outside
    const us = army(), w = 150, h = 150, door = 40, fits = room(w, h, door);
    const f = lineFormation(us, 0, 0, 1, 0, null, { gap: GAP });
    const inside = (x: number, y: number): boolean => Math.abs(x) < w / 2 && Math.abs(y) < h / 2;
    const walk = (x: number, y: number): number => (!fits(x, y) ? Infinity : inside(x, y) || (x < 0 && Math.abs(y) < door / 2 && x > -w / 2 - T) ? Math.hypot(x, y) : w / 2 + T + Math.hypot(x + w / 2 + T, y));
    const one = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP, walk, ring: 100, gather: 1 });
    const fit = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP, walk, ring: 100 });
    expect(one.count).toBeGreaterThan(us.length / 4);
    expect([fit.left, fit.count]).toEqual([0, us.length]);
    let far = 0, farOne = 0;
    for (let a = 0; a < us.length; a++) {
      expect(clear(fits, fit.sx[a], fit.sy[a], us[a].radius, 1, 0), `member ${a} stands with its body clear`).toBe(true);
      far = Math.max(far, walk(fit.sx[a], fit.sy[a]));
      farOne = Math.max(farOne, walk(one.sx[a], one.sy[a]));
      for (let b = a + 1; b < us.length; b++) {
        expect(Math.hypot(fit.sx[a] - fit.sx[b], fit.sy[a] - fit.sy[b]), `members ${a} and ${b} apart`).toBeGreaterThan((sp(us[a]) + sp(us[b])) / 2 * 0.97);
      }
    }
    // Nearer the goal by the way there than with every member stepping aside on its own
    expect(far).toBeLessThan(farOne);
    // Each unit class in as few pieces as the walls leave (members within a spacing and a half are one piece): the
    // room's wall parts at most one class
    const pieces = (kind: number): number => {
      const ms = us.map((u, m) => m).filter(m => us[m].kind === kind), seen = new Set<number>();
      let count = 0;
      for (const m of ms) {
        if (seen.has(m)) continue;
        count++;
        for (const todo = [m]; todo.length;) {
          const a = todo.pop()!;
          if (seen.has(a)) continue;
          seen.add(a);
          for (const b of ms) if (!seen.has(b) && Math.hypot(fit.sx[a] - fit.sx[b], fit.sy[a] - fit.sy[b]) < sp(us[a]) * 1.5) todo.push(b);
        }
      }
      return count;
    };
    expect([0, 1, 2, 3].reduce((a, k) => a + pieces(k), 0)).toBeLessThanOrEqual(6);
    // The rank classes front to back along the facing, as in the formation
    const mean = (row: number): number => us.reduce((a, u, m) => a + (u.row === row ? fit.sx[m] : 0), 0) / us.filter(u => u.row === row).length;
    expect(mean(0)).toBeGreaterThan(mean(1));
    expect(mean(1)).toBeGreaterThan(mean(2));
    const again = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP, walk, ring: 100 });
    expect(Array.from(again.sx)).toEqual(Array.from(fit.sx));
    expect(Array.from(again.sy)).toEqual(Array.from(fit.sy));
  });

  it('gathers on ground through the door and outside the room too, though the game counts only the room as the goal\'s side, with or without `body`', () => {
    // `fits` takes only the room and its doorway, as a game does whose goal side of the walls is the room; the way
    // leads out through the door all the same, and gathering goes by the way there
    const us = army(), w = 150, h = 150, door = 40, open = room(w, h, door);
    const inside = (x: number, y: number): boolean => Math.abs(x) < w / 2 && Math.abs(y) < h / 2;
    const doorway = (x: number, y: number): boolean => x < 0 && Math.abs(y) < door / 2 && x > -w / 2 - T;
    const fits = (x: number, y: number): boolean => open(x, y) && (inside(x, y) || doorway(x, y));
    const walk = (x: number, y: number): number => (!open(x, y) ? Infinity : inside(x, y) || doorway(x, y) ? Math.hypot(x, y) : w / 2 + T + Math.hypot(x + w / 2 + T, y));
    const f = lineFormation(us, 0, 0, 1, 0, null, { gap: GAP });
    const body = (x: number, y: number, r: number): boolean => clear(open, x, y, r * 1.0824, 1, 0);
    for (const fit of [fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP, walk, ring: 100 }), fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP, walk, ring: 100, body })]) {
      expect([fit.left, fit.count]).toEqual([0, us.length]);
      let out = 0;
      for (let a = 0; a < us.length; a++) {
        expect(clear(open, fit.sx[a], fit.sy[a], us[a].radius, 1, 0), `member ${a} stands with its body clear`).toBe(true);
        if (!fits(fit.sx[a], fit.sy[a])) out++;
      }
      // (the room takes about a third of the army)
      expect(out).toBeGreaterThan(us.length / 2);
    }
  });

  it('gathers facing as ordered, whichever way the ground lies: the front ranks stand furthest along the facing', () => {
    // The same room, ordered facing west: its door is in the west wall, so all the ground outside lies ahead of the
    // goal. The front ranks stand outside, furthest along the facing, and the rear ranks inside (coming in from the
    // west the army would pass its ranks through each other to stand so: that is the facing asked for)
    const us = army(), w = 150, h = 150, door = 40, fits = room(w, h, door);
    const f = lineFormation(us, 0, 0, -1, 0, null, { gap: GAP });
    const inside = (x: number, y: number): boolean => Math.abs(x) < w / 2 && Math.abs(y) < h / 2;
    const walk = (x: number, y: number): number => (!fits(x, y) ? Infinity : inside(x, y) || (x < 0 && Math.abs(y) < door / 2 && x > -w / 2 - T) ? Math.hypot(x, y) : w / 2 + T + Math.hypot(x + w / 2 + T, y));
    const fit = fitFormation(f, us, 0, 0, -1, 0, fits, { gap: GAP, walk, ring: 100 });
    expect([fit.left, fit.count]).toEqual([0, us.length]);
    const mean = (row: number, of: (m: number) => number): number => us.reduce((a, u, m) => a + (u.row === row ? of(m) : 0), 0) / us.filter(u => u.row === row).length;
    const way = (m: number): number => walk(fit.sx[m], fit.sy[m]);
    expect(mean(0, way)).toBeGreaterThan(mean(2, way));
    expect(mean(0, m => fit.sx[m])).toBeLessThan(mean(1, m => fit.sx[m]));
    expect(mean(1, m => fit.sx[m])).toBeLessThan(mean(2, m => fit.sx[m]));
    for (let a = 0; a < us.length; a++) {
      expect(clear(fits, fit.sx[a], fit.sy[a], us[a].radius, 1, 0), `member ${a} stands with its body clear`).toBe(true);
      for (let b = a + 1; b < us.length; b++) {
        expect(Math.hypot(fit.sx[a] - fit.sx[b], fit.sy[a] - fit.sy[b]), `members ${a} and ${b} apart`).toBeGreaterThan((sp(us[a]) + sp(us[b])) / 2 * 0.97);
      }
    }
  });

  it('reports a member with no place within reach, and is deterministic', () => {
    const us = army(), f = lineFormation(us, 0, 0, 1, 0, null, { gap: GAP });
    const none = fitFormation(f, us, 0, 0, 1, 0, () => false, { gap: GAP, reach: 4 });
    expect(none.left).toBe(us.length);
    expect(Number.isNaN(none.sx[0])).toBe(true);
    const fits = room(120, 120, 40);
    const a = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP }), b = fitFormation(f, us, 0, 0, 1, 0, fits, { gap: GAP });
    expect(Array.from(a.sx)).toEqual(Array.from(b.sx));
    expect(Array.from(a.sy)).toEqual(Array.from(b.sy));
  });
});

it('avoids body queries for points that cannot beat a known fallback', () => {
  let bodies = 0;
  const at = { sx: Float32Array.of(0), sy: Float32Array.of(0) };
  const fit = fitFormation(at, [pike], 0, 0, 1, 0, x => x !== 0, {
    gap: GAP, body: () => { bodies++; return true; },
  });
  expect(fit.sx[0]).toBe(-15);
  expect(bodies).toBe(1);
});
