import { describe, expect, it } from 'vitest';
import {
  clusterCenter, edgeSpeed, exitDirection, fractionToZoom, InputKindTracker, looksLikeTrackpad, MOUSE_COMPAT_TIME,
  resolveLayout, stickVector, usesGestures, WheelClassifier, wheelPixels, zoomToFraction, EDGE_ZONE,
} from '../src/index.js';

describe('wheel classification', () => {
  it('tells single events apart by their traits', () => {
    expect(looksLikeTrackpad({ deltaX: 0, deltaY: 3, deltaMode: 1 })).toBe(false);
    expect(looksLikeTrackpad({ deltaX: 1, deltaY: 0, deltaMode: 0 })).toBe(true);
    expect(looksLikeTrackpad({ deltaX: 0, deltaY: 4, deltaMode: 0, wheelDeltaY: -12 })).toBe(true);
    expect(looksLikeTrackpad({ deltaX: 0, deltaY: 100, deltaMode: 0, wheelDeltaY: -120 })).toBe(false);
    expect(looksLikeTrackpad({ deltaX: 0, deltaY: 2.5, deltaMode: 0 })).toBe(true);
    expect(looksLikeTrackpad({ deltaX: 0, deltaY: 100, deltaMode: 0 })).toBe(false);
    expect(looksLikeTrackpad({ deltaX: 0, deltaY: 0, deltaMode: 0 })).toBe(false);
  });

  it('classifies a burst by its first event, turning into a trackpad but never back', () => {
    const w = new WheelClassifier();
    expect(w.classify({ deltaX: 0, deltaY: 100, deltaMode: 0 }, 0)).toBe('mouse');
    expect(w.classify({ deltaX: 1, deltaY: 4, deltaMode: 0 }, 0.1)).toBe('trackpad');
    expect(w.classify({ deltaX: 0, deltaY: 100, deltaMode: 0 }, 0.2)).toBe('trackpad');
    expect(w.classify({ deltaX: 0, deltaY: 100, deltaMode: 0 }, 0.6)).toBe('mouse');
  });

  it('converts lines and pages to pixels', () => {
    expect(wheelPixels({ deltaX: 1, deltaY: 2, deltaMode: 1 }, 600)).toEqual({ dx: 33, dy: 66 });
    expect(wheelPixels({ deltaX: 0, deltaY: 1, deltaMode: 2 }, 600)).toEqual({ dx: 0, dy: 600 });
    expect(wheelPixels({ deltaX: 3, deltaY: 4, deltaMode: 0 }, 600)).toEqual({ dx: 3, dy: 4 });
  });
});

describe('edge scrolling', () => {
  it('scrolls fastest at the edge and half speed at the inner side of the zone', () => {
    expect(edgeSpeed(-5)).toBe(1);
    expect(edgeSpeed(0)).toBe(1);
    expect(edgeSpeed(EDGE_ZONE / 2)).toBeCloseTo(0.75);
    expect(edgeSpeed(EDGE_ZONE)).toBe(0);
  });

  it('tells which way the mouse left the page', () => {
    // Sliding out along the bottom edge
    expect(exitDirection(400, 598, 5, 0, 800, 600)).toEqual({ dx: 0, dy: 1 });
    // A fast flick to the left, last seen 50 px in
    expect(exitDirection(50, 300, -30, 2, 800, 600)).toEqual({ dx: -1, dy: 0 });
    // Moving away from the edge within the band does not count
    expect(exitDirection(50, 300, 30, 2, 800, 600)).toBeNull();
    // Into the tab bar near the left: only the nearer edge
    expect(exitDirection(40, 2, -1, -20, 800, 600)).toEqual({ dx: 0, dy: -1 });
    // Truly through a corner
    expect(exitDirection(1, 2, -3, -3, 800, 600)).toEqual({ dx: -1, dy: -1 });
    expect(exitDirection(400, 300, 10, 10, 800, 600)).toBeNull();
  });
});

describe('clusterCenter', () => {
  const xs = [0, 10, 20, 30, 5000, 5010, 9000], ys = [0, 0, 0, 0, 0, 10, 9000];

  it('is null for an empty group', () => {
    expect(clusterCenter(xs, ys, [], 100)).toBeNull();
  });

  it('lands on the densest cluster, leaving outliers and smaller clusters out', () => {
    expect(clusterCenter(xs, ys, [0, 1, 2, 3, 4, 5, 6], 100)).toEqual({ x: 15, y: 0 });
    expect(clusterCenter(xs, ys, [6], 100)).toEqual({ x: 9000, y: 9000 });
  });

  it('centres an even column on its middle, whatever the list order', () => {
    const cx = Array.from({ length: 21 }, (_, i) => i * 50), cy = cx.map(() => 0);
    const list = cx.map((_, i) => i);
    expect(clusterCenter(cx, cy, list, 120)).toEqual({ x: 500, y: 0 });
    expect(clusterCenter(cx, cy, [...list].reverse(), 120)).toEqual({ x: 500, y: 0 });
  });

  it('samples large groups', () => {
    const n = 2000, gx = new Float64Array(n), gy = new Float64Array(n);
    for (let i = 0; i < n; i++) {
      gx[i] = i < 1500 ? 100 + (i % 30) : 8000 + (i % 30);
      gy[i] = i < 1500 ? 100 + Math.floor(i / 30) % 30 : 8000;
    }
    const p = clusterCenter(gx, gy, Array.from({ length: n }, (_, i) => i), 200)!;
    expect(p.x).toBeLessThan(200);
  });
});

describe('controls', () => {
  it('maps zoom to a logarithmic slider and back', () => {
    expect(zoomToFraction(0.5, 0.25, 4)).toBeCloseTo(0.25);
    expect(zoomToFraction(1, 0.25, 4)).toBeCloseTo(0.5);
    expect(zoomToFraction(10, 0.25, 4)).toBe(1);
    expect(fractionToZoom(0.5, 0.25, 4)).toBeCloseTo(1);
    expect(fractionToZoom(-1, 0.25, 4)).toBe(0.25);
  });

  it('reads a joystick with a dead zone and a curve', () => {
    expect(stickVector(5, 0, 100)).toEqual({ x: 0, y: 0 });
    expect(stickVector(0, -200, 100)).toEqual({ x: 0, y: -1 });
    const mid = stickVector(56, 0, 100);
    expect(mid.x).toBeCloseTo(0.5 ** 1.5);
    expect(stickVector(10, 10, 0)).toEqual({ x: 0, y: 0 });
  });
});

describe('layout and input kind', () => {
  it('resolves the layout, keeping a choice made by hand', () => {
    expect(resolveLayout('auto', true)).toBe('mobile');
    expect(resolveLayout('auto', false)).toBe('desktop');
    expect(resolveLayout('mobile', false)).toBe('mobile');
    expect(resolveLayout('desktop', true)).toBe('desktop');
  });

  it('routes fingers to gestures on a desktop layout and every pointer on a mobile one', () => {
    expect(usesGestures('desktop', 'touch')).toBe(true);
    expect(usesGestures('desktop', 'mouse')).toBe(false);
    expect(usesGestures('desktop', 'pen')).toBe(false);
    expect(usesGestures('mobile', 'mouse')).toBe(true);
  });

  it('switches to touch at once and back to the mouse only after real mouse use', () => {
    const k = new InputKindTracker('mouse');
    expect(k.down(1, 'touch', 0)).toBe(true);
    expect(k.mouseIgnored(0.05)).toBe(true);
    // WebKit's compatibility mouse events after the finger do not count
    k.up(1, 'touch', 0.1);
    expect(k.down(2, 'mouse', 0.1 + MOUSE_COMPAT_TIME - 0.01)).toBe(false);
    expect(k.move('mouse', 40, 0, 0.2)).toBe(false);
    expect(k.mouseIgnored(2)).toBe(false);
    expect(k.move('mouse', 20, 0, 2)).toBe(false);
    expect(k.move('mouse', 20, 0, 2.1)).toBe(true);
    expect(k.kind).toBe('mouse');
    k.down(3, 'pen', 3);
    k.blur();
    expect(k.down(4, 'mouse', 5)).toBe(true);
  });
});
