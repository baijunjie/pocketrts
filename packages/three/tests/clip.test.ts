import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { ClipTransitions, clipRow, lodLevel, loopPhase, screenHeight } from '../src/index.js';

const walk = { start: 10, n: 20, seconds: 1 };
const attack = { start: 31, n: 15, seconds: 0.5 };

describe('clipRow and loopPhase', () => {
  it('maps a phase onto the clip’s rows and clamps it', () => {
    expect(clipRow(walk, 0)).toBe(10);
    expect(clipRow(walk, 0.5)).toBe(20);
    expect(clipRow(walk, 1)).toBe(30);
    expect(clipRow(walk, 2)).toBe(30);
    expect(clipRow(walk, -1)).toBe(10);
  });

  it('wraps looping time, negative too', () => {
    expect(loopPhase(walk, 2.25)).toBeCloseTo(0.25);
    expect(loopPhase(walk, -0.25)).toBeCloseTo(0.75);
    expect(loopPhase({ start: 0, n: 1, seconds: 0 }, 3)).toBe(0);
  });
});

describe('ClipTransitions', () => {
  it('fades the last drawn row of the old clip out over the blend time', () => {
    const tr = new ClipTransitions({ capacity: 2 });
    tr.update(0, walk, 15, 0, 0.2);
    expect(tr.weight).toBe(0);
    tr.update(0, walk, 16, 0.05, 0.2);
    tr.update(0, attack, 31, 0.1, 0.2);
    expect(tr.prevRow).toBe(16);
    expect(tr.weight).toBe(1);
    tr.update(0, attack, 33, 0.2, 0.2);
    expect(tr.weight).toBeCloseTo(0.5);
    tr.update(0, attack, 35, 0.3, 0.2);
    expect(tr.weight).toBeCloseTo(0, 9);
    tr.update(0, attack, 36, 0.35, 0.2);
    expect(tr.weight).toBe(0);
  });

  it('starts without a transition after a stale gap or a reset, and on restart blends the same clip', () => {
    const tr = new ClipTransitions({ stale: 1 });
    tr.update(3, walk, 15, 0, 0.2);
    tr.update(3, attack, 31, 2, 0.2);
    expect(tr.weight).toBe(0);
    tr.reset(3);
    tr.update(3, walk, 12, 2.1, 0.2);
    expect(tr.weight).toBe(0);
    tr.update(3, walk, 14, 2.2, 0.2, true);
    expect(tr.prevRow).toBe(12);
    expect(tr.weight).toBe(1);
  });

  it('grows for large slots and keeps earlier slots', () => {
    const tr = new ClipTransitions({ capacity: 1 });
    tr.update(0, walk, 15, 0, 0.2);
    tr.update(500, walk, 15, 0, 0.2);
    tr.update(0, attack, 31, 0.1, 0.2);
    expect(tr.prevRow).toBe(15);
    expect(tr.weight).toBe(1);
  });
});

describe('lodLevel', () => {
  const th = [36, 18];
  it('steps coarser and finer with hysteresis', () => {
    expect(lodLevel(100, 0, th)).toBe(0);
    expect(lodLevel(33, 0, th)).toBe(0);
    expect(lodLevel(31, 0, th)).toBe(1);
    expect(lodLevel(39, 1, th)).toBe(1);
    expect(lodLevel(41, 1, th)).toBe(0);
    expect(lodLevel(5, 0, th)).toBe(2);
    expect(lodLevel(5, NaN, th)).toBe(2);
    expect(lodLevel(18, 2.5, th)).toBe(2);
    expect(lodLevel(100, 2, th)).toBe(0);
    expect(lodLevel(100, 9, th)).toBe(0);
  });
});

describe('screenHeight', () => {
  it('measures projected height for perspective cameras and is 0 behind them', () => {
    const cam = new THREE.PerspectiveCamera(90, 1, 0.1, 100);
    cam.position.set(0, 0, 10);
    cam.updateMatrixWorld();
    // At distance 10 with a 90° field of view, the view is 20 units tall
    expect(screenHeight(cam, 200, 0, -1, 0, 2)).toBeCloseTo(20, 3);
    expect(screenHeight(cam, 200, 0, 0, 20, 2)).toBe(0);
  });

  it('measures orthographic cameras', () => {
    const cam = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 100);
    cam.position.set(0, 0, 10);
    cam.updateMatrixWorld();
    expect(screenHeight(cam, 100, 3, 0, 0, 1)).toBeCloseTo(10, 4);
  });
});
