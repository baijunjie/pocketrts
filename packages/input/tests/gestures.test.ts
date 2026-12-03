import { describe, expect, it } from 'vitest';
import { GestureRecognizer, TAP_SLOP, type GestureHandlers, type GestureOptions } from '../src/index.js';

/** A recognizer whose callbacks append to `log`; pinch steps are rounded so they compare exactly. */
function record(overrides: Partial<GestureHandlers> = {}, options?: GestureOptions) {
  const log: unknown[][] = [];
  const r = (n: number) => Math.round(n * 1000) / 1000;
  const g = new GestureRecognizer({
    tap: (x, y) => log.push(['tap', x, y]),
    dragStart: (x0, y0, x, y) => void log.push(['dragStart', x0, y0, x, y]),
    drag: (x0, y0, x, y) => log.push(['drag', x0, y0, x, y]),
    dragEnd: (x0, y0, x, y) => log.push(['dragEnd', x0, y0, x, y]),
    dragCancel: (x0, y0) => log.push(['dragCancel', x0, y0]),
    pinchStart: (x, y) => log.push(['pinchStart', x, y]),
    pinch: s => log.push(['pinch', r(s.scale), r(s.rotation), s.x0, s.y0, s.x1, s.y1]),
    pinchEnd: () => log.push(['pinchEnd']),
    ...overrides,
  }, options);
  return { g, log };
}

describe('GestureRecognizer: single pointer', () => {
  it('reports a tap where the pointer went up when it stays within the slop', () => {
    const { g, log } = record();
    g.down(1, 100, 100);
    g.move(1, 105, 104);
    expect(g.active).toBe(true);
    g.up(1, 106, 106);
    expect(log).toEqual([['tap', 106, 106]]);
    expect(g.active).toBe(false);
  });

  it('starts a drag once the pointer strays beyond the slop and ends it on up', () => {
    const { g, log } = record();
    g.down(1, 100, 100);
    g.move(1, 100 + TAP_SLOP, 100);
    g.move(1, 120, 100);
    g.move(1, 150, 130);
    expect(g.dragging).toBe(true);
    g.up(1, 160, 140);
    expect(log).toEqual([
      ['dragStart', 100, 100, 120, 100],
      ['drag', 100, 100, 120, 100],
      ['drag', 100, 100, 150, 130],
      ['drag', 100, 100, 160, 140],
      ['dragEnd', 100, 100, 160, 140],
    ]);
  });

  it('treats an up beyond the slop with no move before it as a drag, not a tap', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.up(1, 50, 0);
    expect(log).toEqual([['dragStart', 0, 0, 50, 0], ['drag', 0, 0, 50, 0], ['dragEnd', 0, 0, 50, 0]]);
  });

  it('ignores a drag that dragStart refuses, and its up is not a tap', () => {
    const { g, log } = record({ dragStart: () => false });
    g.down(1, 0, 0);
    g.move(1, 30, 0);
    g.move(1, 40, 0);
    g.up(1, 40, 0);
    expect(log).toEqual([]);
  });

  it('honours a custom tap slop', () => {
    const { g, log } = record({}, { tapSlop: 40 });
    g.down(1, 0, 0);
    g.move(1, 30, 0);
    g.up(1, 30, 0);
    expect(log).toEqual([['tap', 30, 0]]);
  });

  it('ignores moves to the same position', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.move(1, 50, 0);
    g.move(1, 50, 0);
    g.up(1, 50, 0);
    expect(log).toEqual([['dragStart', 0, 0, 50, 0], ['drag', 0, 0, 50, 0], ['dragEnd', 0, 0, 50, 0]]);
  });

  it('treats a down for a pointer already down as a new press after a missed up', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.move(1, 50, 0);
    // The up was missed; the next press of the same pointer starts afresh
    g.down(1, 200, 200);
    expect(g.pointers).toBe(1);
    g.up(1, 202, 201);
    expect(log).toEqual([
      ['dragStart', 0, 0, 50, 0],
      ['drag', 0, 0, 50, 0],
      ['dragCancel', 0, 0],
      ['tap', 202, 201],
    ]);
  });

  it('ignores moves and ups of pointers that are not down', () => {
    const { g, log } = record();
    g.move(7, 10, 10);
    g.up(7, 10, 10);
    expect(log).toEqual([]);
    expect(g.active).toBe(false);
  });
});

describe('GestureRecognizer: two pointers', () => {
  it('cancels a drag when a second pointer goes down, and never ends or taps it', () => {
    const { g, log } = record();
    g.down(1, 100, 100);
    g.move(1, 140, 100);
    g.down(2, 200, 100);
    expect(g.dragging).toBe(false);
    expect(g.pinching).toBe(true);
    g.move(2, 240, 100);
    g.up(2, 240, 100);
    g.move(1, 300, 300);
    g.up(1, 300, 300);
    expect(log).toEqual([
      ['dragStart', 100, 100, 140, 100],
      ['drag', 100, 100, 140, 100],
      ['dragCancel', 100, 100],
      ['pinchStart', 170, 100],
      ['pinch', 1.667, 0, 170, 100, 190, 100],
      ['pinchEnd'],
    ]);
  });

  it('turns a pending tap into a pinch without a tap', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    // Rotate the pair a quarter turn clockwise (y points down) around the first pointer
    g.move(2, 0, 100);
    g.up(1, 0, 0);
    g.up(2, 0, 100);
    expect(log).toEqual([
      ['pinchStart', 50, 0],
      ['pinch', 1, Math.round((Math.PI / 2) * 1000) / 1000, 50, 0, 0, 50],
      ['pinchEnd'],
    ]);
  });

  it('reports each move of the pair as a step from the previous positions of both pointers', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    g.move(1, -50, 0);
    g.move(2, 150, 0);
    expect(log.slice(1)).toEqual([
      ['pinch', 1.5, 0, 50, 0, 25, 0],
      ['pinch', 1.333, 0, 25, 0, 50, 0],
    ]);
  });

  it('lets the pointer left after a pinch drive nothing until every pointer is up', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    g.up(2, 100, 0);
    g.move(1, 200, 0);
    g.up(1, 200, 0);
    expect(log).toEqual([['pinchStart', 50, 0], ['pinchEnd']]);
    // The next gesture starts afresh
    g.down(3, 10, 10);
    g.up(3, 10, 10);
    expect(log.at(-1)).toEqual(['tap', 10, 10]);
  });

  it('forms a new pair when a pointer goes down after the pair broke', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    g.up(1, 0, 0);
    g.down(3, 100, 100);
    g.move(3, 100, 200);
    expect(log).toEqual([
      ['pinchStart', 50, 0],
      ['pinchEnd'],
      ['pinchStart', 100, 50],
      ['pinch', 2, 0, 100, 50, 100, 100],
    ]);
  });

  it('reports the last step of a pair pointer that goes up somewhere new before ending the pinch', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    g.up(2, 200, 0);
    expect(log).toEqual([['pinchStart', 50, 0], ['pinch', 2, 0, 50, 0, 100, 0], ['pinchEnd']]);
  });

  it('ends the pinch when a pair pointer goes down again after a missed up', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    g.down(2, 100, 100);
    expect(log).toEqual([['pinchStart', 50, 0], ['pinchEnd'], ['pinchStart', 50, 50]]);
  });

  it('ignores a third pointer while the pair holds', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    g.down(3, 50, 50);
    g.move(3, 80, 80);
    expect(g.pointers).toBe(3);
    g.up(3, 80, 80);
    expect(log).toEqual([['pinchStart', 50, 0]]);
    expect(g.pinching).toBe(true);
  });
});

describe('GestureRecognizer: cancel', () => {
  it('cancels a drag without ending it and forgets the pointer', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.move(1, 50, 0);
    g.cancel();
    g.move(1, 60, 0);
    g.up(1, 60, 0);
    expect(log).toEqual([['dragStart', 0, 0, 50, 0], ['drag', 0, 0, 50, 0], ['dragCancel', 0, 0]]);
    expect(g.active).toBe(false);
  });

  it('drops a pending tap', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.cancel();
    g.up(1, 0, 0);
    expect(log).toEqual([]);
  });

  it('ends a pinch, and the next pointer starts a fresh single-pointer gesture', () => {
    const { g, log } = record();
    g.down(1, 0, 0);
    g.down(2, 100, 0);
    g.cancel();
    expect(g.pinching).toBe(false);
    g.down(1, 5, 5);
    g.up(1, 5, 5);
    expect(log).toEqual([['pinchStart', 50, 0], ['pinchEnd'], ['tap', 5, 5]]);
  });
});
