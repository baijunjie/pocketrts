import { describe, expect, it } from 'vitest';
import { pinchStep } from '../src/index.js';

describe('pinchStep', () => {
  it('measures scale and moves the midpoint', () => {
    const s = pinchStep({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 10 }, { x: 30, y: 10 });
    expect(s).toEqual({ scale: 2, rotation: 0, x0: 5, y0: 0, x1: 20, y1: 10, span0: 10, spanDelta: 10, deltaA: { x: 10, y: 10 } });
  });

  it('measures rotation clockwise on a y-down screen', () => {
    const s = pinchStep({ x: 0, y: 0 }, { x: 10, y: 0 }, { x: 0, y: 0 }, { x: 0, y: 10 });
    expect(s.rotation).toBeCloseTo(Math.PI / 2);
    expect(s.scale).toBeCloseTo(1);
  });

  it('folds a line crossing the ±π boundary into a small turn', () => {
    // The line turns from just under π to just over −π: a small clockwise step, not almost −2π
    const s = pinchStep({ x: 0, y: 0 }, { x: -10, y: 0.1 }, { x: 0, y: 0 }, { x: -10, y: -0.1 });
    expect(s.rotation).toBeGreaterThan(0);
    expect(s.rotation).toBeLessThan(0.05);
    const t = pinchStep({ x: 0, y: 0 }, { x: -10, y: -0.1 }, { x: 0, y: 0 }, { x: -10, y: 0.1 });
    expect(t.rotation).toBeCloseTo(-s.rotation);
  });

  it('neither scales nor rotates when the pointers nearly coincide, but still pans', () => {
    const s = pinchStep({ x: 0, y: 0 }, { x: 0.5, y: 0 }, { x: 10, y: 0 }, { x: 10, y: 20 });
    expect(s).toEqual({ scale: 1, rotation: 0, x0: 0.25, y0: 0, x1: 10, y1: 10, spanDelta: 0, deltaA: { x: 10, y: 0 } });
    expect(pinchStep({ x: 0, y: 0 }, { x: 5, y: 0 }, { x: 0, y: 0 }, { x: 10, y: 0 }, 6).scale).toBe(1);
  });
});
