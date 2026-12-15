import { describe, expect, it } from 'vitest';
import { DEFAULT_FORMATION_OPTIONS, FORMATION_SHAPES, formationShape, lineFormation, type FormationUnit } from '../src/index.js';

const CX = 1000, CY = 1500;
const cavalry: FormationUnit = { row: 0, radius: 9, speed: 3.2 };
const infantry: FormationUnit = { row: 1, radius: 6, speed: 1.6 };
const archer: FormationUnit = { row: 2, radius: 6, speed: 1.5 };
const engine: FormationUnit = { row: 3, radius: 14, speed: 0.8 };
/** A mixed army, deliberately not in rank order */
const mixed = (): FormationUnit[] => [...Array(12).fill(engine), ...Array(40).fill(archer), ...Array(70).fill(infantry), ...Array(25).fill(cavalry)];
const sp = (u: FormationUnit): number => u.radius * 2 + 3;

describe('lineFormation', () => {
  it('ranks by class: lower classes in front, one class per rank, rank offsets decreasing front to back', () => {
    const us = mixed();
    const f = lineFormation(us, CX, CY, 1, 0);
    const rowClass = new Map<number, number>();
    us.forEach((u, m) => {
      const r = f.row[m];
      if (rowClass.has(r)) expect(u.row).toBe(rowClass.get(r));
      else rowClass.set(r, u.row);
    });
    const rows = [...rowClass.keys()].sort((a, b) => a - b);
    for (let k = 0; k < rows.length; k++) expect(rows[k]).toBe(k);
    for (let k = 1; k < rows.length; k++) expect(rowClass.get(rows[k])!).toBeGreaterThanOrEqual(rowClass.get(rows[k - 1])!);
    expect(us[f.row.indexOf(0)]).toBe(cavalry);
    expect(us[f.row.indexOf(rows.length - 1)]).toBe(engine);
    expect(f.rowFa.length).toBe(rows.length);
    for (let k = 1; k < f.rowFa.length; k++) expect(f.rowFa[k]).toBeLessThan(f.rowFa[k - 1]);
    expect(f.rowFa[0]).toBeGreaterThan(0);
    expect(f.rowFa[f.rowFa.length - 1]).toBeLessThan(0);
  });

  it('per-rank statistics match the members: count, width, depth, largest radius, slowest speed', () => {
    const us = mixed();
    const f = lineFormation(us, CX, CY, 1, 0);
    const R = f.rowW.length;
    expect(f.rowN.reduce((a, b) => a + b, 0)).toBe(us.length);
    for (let r = 0; r < R; r++) {
      const mem = us.map((u, m) => ({ u, m })).filter(e => f.row[e.m] === r);
      expect(f.rowN[r]).toBe(mem.length);
      expect(f.rowW[r]).toBeCloseTo(mem.reduce((a, e) => a + sp(e.u), 0), 6);
      expect(f.rowD[r]).toBeCloseTo(Math.max(...mem.map(e => sp(e.u))), 6);
      expect(f.rowRad[r]).toBe(Math.max(...mem.map(e => e.u.radius)));
      expect(f.rowRun[r]).toBe(Math.min(...mem.map(e => e.u.speed)));
      expect(f.rowW[r]).toBeLessThanOrEqual(f.width + 1e-6);
      for (const e of mem) expect(f.fa[e.m]).toBeCloseTo(f.rowFa[r], 4);
    }
  });

  it('places in a rank run 0, 1, 2 … left to right, centred on the rank\'s middle', () => {
    const us = mixed();
    const f = lineFormation(us, CX, CY, 1, 0);
    for (let r = 0; r < f.rowW.length; r++) {
      const mem = us.map((_, m) => m).filter(m => f.row[m] === r).sort((a, b) => f.col[a] - f.col[b]);
      mem.forEach((m, k) => expect(f.col[m]).toBe(k));
      for (let k = 1; k < mem.length; k++) expect(f.fl[mem[k]]).toBeGreaterThan(f.fl[mem[k - 1]]);
      const first = mem[0], last = mem[mem.length - 1];
      expect(f.fl[first] - sp(us[first]) / 2).toBeCloseTo(-f.rowW[r] / 2, 4);
      expect(f.fl[last] + sp(us[last]) / 2).toBeCloseTo(f.rowW[r] / 2, 4);
    }
  });

  it('spot = centre + lateral offset × lateral unit + forward offset × facing unit (facing of any length; facing east, lateral is +y)', () => {
    const us = mixed();
    const e = lineFormation(us, CX, CY, 1, 0);
    us.forEach((_, m) => {
      expect(e.sx[m]).toBeCloseTo(CX + e.fa[m], 3);
      expect(e.sy[m]).toBeCloseTo(CY + e.fl[m], 3);
    });
    const hx = 3, hy = 4, l = 5;
    const d = lineFormation(us, CX, CY, hx, hy);
    us.forEach((_, m) => {
      expect(d.sx[m]).toBeCloseTo(CX + (-hy / l) * d.fl[m] + (hx / l) * d.fa[m], 3);
      expect(d.sy[m]).toBeCloseTo(CY + (hx / l) * d.fl[m] + (hy / l) * d.fa[m], 3);
    });
    expect(d.rowN).toEqual(e.rowN);
    expect(d.width).toBeCloseTo(e.width, 6);
  });

  it('width, depth and radius: depth is the sum of rank depths, radius the circumscribed circle, width at least minWidth', () => {
    const f = lineFormation(mixed(), CX, CY, 1, 0);
    expect(f.depth).toBeCloseTo(f.rowD.reduce((a, b) => a + b, 0), 6);
    expect(f.radius).toBeCloseTo(Math.hypot(f.width, f.depth) / 2, 6);
    const one = lineFormation([infantry], CX, CY, 1, 0);
    expect(one.width).toBe(48);
    expect(one.rowN).toEqual([1]);
    expect(one.fl[0]).toBeCloseTo(0, 6);
    expect(lineFormation([infantry], CX, CY, 1, 0, null, { minWidth: 10 }).width).toBeCloseTo(Math.sqrt(15 * 15 * 2.6), 9);
  });

  it('options change spacing and proportions', () => {
    const us = Array(100).fill(infantry);
    const base = lineFormation(us, CX, CY, 1, 0);
    const wide = lineFormation(us, CX, CY, 1, 0, null, { aspect: 10 });
    expect(wide.width).toBeGreaterThan(base.width);
    expect(wide.rowN.length).toBeLessThan(base.rowN.length);
    const loose = lineFormation(us, CX, CY, 1, 0, null, { gap: 10 });
    expect(loose.rowW[0] / loose.rowN[0]).toBe(22);
  });

  it('a zero facing faces −y: the front rank has the smallest y, and lateral is +x', () => {
    const f = lineFormation(mixed(), CX, CY, 0, 0);
    const front = f.row.indexOf(0), back = f.row.indexOf(f.rowW.length - 1);
    expect(f.sy[front]).toBeLessThan(f.sy[back]);
    expect(f.sy[front]).toBeCloseTo(CY - f.fa[front], 3);
    expect(f.sx[front]).toBeCloseTo(CX + f.fl[front], 3);
  });

  it('with current positions: places in each rank follow the current lateral order, and those in front now take the front ranks', () => {
    const us = Array(80).fill(infantry);
    const pos = us.map((_, i) => ({ x: 600 + ((i * 37) % 200), y: 800 + ((i * 53) % 400) }));
    const f = lineFormation(us, CX, CY, 1, 0, pos);
    for (let r = 0; r < f.rowW.length; r++) {
      const mem = us.map((_, m) => m).filter(m => f.row[m] === r).sort((a, b) => f.col[a] - f.col[b]);
      for (let k = 1; k < mem.length; k++) expect(pos[mem[k]].y).toBeGreaterThanOrEqual(pos[mem[k - 1]].y);
    }
    const meanX = (r: number): number => {
      const mem = us.map((_, m) => m).filter(m => f.row[m] === r);
      return mem.reduce((a, m) => a + pos[m].x, 0) / mem.length;
    };
    expect(meanX(0)).toBeGreaterThan(meanX(f.rowW.length - 1));
  });

  it('unit classes that share a rank class share its ranks, each one stretch of every rank, the lowest kind on the left', () => {
    const pike: FormationUnit = { ...infantry, kind: 1 }, sword: FormationUnit = { ...infantry, kind: 2, speed: 1.4 };
    // (given mixed up: the order of the kinds, not of the input, decides)
    const us: FormationUnit[] = [...Array(40).fill(sword), ...Array(70).fill(pike), ...Array(25).fill(cavalry)];
    const f = lineFormation(us, CX, CY, 1, 0);
    expect(Array.from(f.kind)).toEqual(us.map(u => u.kind ?? 0));
    const ranks = f.rowW.map((_, r) => us.map((_, m) => m).filter(m => f.row[m] === r).sort((a, b) => f.col[a] - f.col[b]));
    const shared = ranks.filter((_, r) => f.rowClass[r] === 1);
    expect(shared.length).toBeGreaterThan(2);
    let pikes = 0;
    for (const mem of shared) {
      const kinds = mem.map(m => f.kind[m]);
      // One stretch each: the pikes on the left, the swords on the right
      expect(kinds).toEqual([...kinds].sort((a, b) => a - b));
      // Each rank holds its share of both (the last rank may be short)
      const n = kinds.filter(k => k === 1).length;
      expect(Math.abs(n - (mem.length * 70) / 110)).toBeLessThanOrEqual(1);
      pikes += n;
    }
    expect(pikes).toBe(70);
    // A rank is as fast as its slowest member, whichever class that is of
    for (const [r, mem] of ranks.entries()) if (f.rowClass[r] === 1) expect(f.rowRun[r]).toBe(mem.some(m => f.kind[m] === 2) ? 1.4 : 1.6);
    // The same members without kinds stand as they always did: the kinds change nothing but who stands where
    const plainUnits = us.map(u => ({ row: u.row, radius: u.radius, speed: u.speed }));
    const g = lineFormation(plainUnits, CX, CY, 1, 0);
    expect(g.rowN).toEqual(f.rowN);
    expect(Array.from(g.sx).sort()).toEqual(Array.from(f.sx).sort());
  });

  it('with current positions, the members of a unit class keep their lateral order within its stretch', () => {
    const us: FormationUnit[] = Array.from({ length: 90 }, (_, i) => ({ ...infantry, kind: i % 3 }));
    const pos = us.map((_, i) => ({ x: 600 + ((i * 37) % 200), y: 800 + ((i * 53) % 400) }));
    const f = lineFormation(us, CX, CY, 1, 0, pos);
    for (let r = 0; r < f.rowW.length; r++) {
      const mem = us.map((_, m) => m).filter(m => f.row[m] === r).sort((a, b) => f.col[a] - f.col[b]);
      for (let k = 1; k < mem.length; k++) {
        expect(f.kind[mem[k]]).toBeGreaterThanOrEqual(f.kind[mem[k - 1]]);
        if (f.kind[mem[k]] === f.kind[mem[k - 1]]) expect(pos[mem[k]].y).toBeGreaterThanOrEqual(pos[mem[k - 1]].y);
      }
    }
  });
});

describe('formation shapes', () => {
  it('a wedge has ranks of 1, 3, 5, … members, each centred on the one before', () => {
    const us: FormationUnit[] = Array(25).fill(infantry);
    const f = lineFormation(us, CX, CY, 1, 0, null, formationShape('wedge'));
    expect(f.rowN).toEqual([1, 3, 5, 7, 9]);
    expect(f.rowW).toEqual([15, 45, 75, 105, 135]);
    // The point is on the centre line, in front
    const tip = f.row.indexOf(0);
    expect([f.fl[tip], f.fa[tip]]).toEqual([0, 30]);
    // A new rank still starts at each class change, and the ranks keep widening across it: by depth, so the two
    // cavalry ranks (21 deep each) leave room for six infantry (15 wide) in the third
    const two = lineFormation([...Array(2).fill(cavalry), ...Array(12).fill(infantry)], CX, CY, 1, 0, null, formationShape('wedge'));
    expect(two.rowN).toEqual([1, 1, 6, 6]);
  });

  it('a wedge is never wider than the frontage', () => {
    const us: FormationUnit[] = Array(60).fill(infantry);
    const f = lineFormation(us, CX, CY, 1, 0, null, { taper: 2, aspect: 0.5 });
    // Frontage √(60 × 15² × 0.5) ≈ 82: five members
    expect(f.rowN.slice(0, 4)).toEqual([1, 3, 5, 5]);
    expect(Math.max(...f.rowW)).toBeLessThanOrEqual(f.width);
  });

  it('formationShape: a line is the defaults, a column is deeper than wide, a loose line leaves a member\'s width between neighbours', () => {
    expect(FORMATION_SHAPES).toEqual(['line', 'column', 'wedge', 'loose']);
    expect(formationShape('line')).toEqual({ ...DEFAULT_FORMATION_OPTIONS });
    const us: FormationUnit[] = Array(120).fill(infantry);
    const line = lineFormation(us, CX, CY, 1, 0, null, formationShape('line'));
    expect(line.sx).toEqual(lineFormation(us, CX, CY, 1, 0).sx);
    expect(line.width).toBeGreaterThan(line.depth * 2);
    const column = lineFormation(us, CX, CY, 1, 0, null, formationShape('column'));
    expect(column.depth).toBeGreaterThan(column.width * 2.5);
    const loose = lineFormation(us, CX, CY, 1, 0, null, formationShape('loose'));
    // The first two places of the front rank: 12 of room between them (the shape's gap), plus a member's width
    const a = loose.row.findIndex((r, m) => r === 0 && loose.col[m] === 0), b = loose.row.findIndex((r, m) => r === 0 && loose.col[m] === 1);
    expect(Math.abs(loose.fl[b] - loose.fl[a])).toBe(24);
    // The lengths follow the size of the world
    expect(formationShape('loose', 0.5)).toEqual({ gap: 6, minWidth: 24, aspect: 2.6, taper: 0 });
  });
});
