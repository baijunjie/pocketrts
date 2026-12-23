import { expect, it } from 'vitest';
import { HudButtons, HudLayout, placeActionMenu } from '../src/hud.js';
import { GestureRecognizer } from '../src/gestures.js';

const at = { x: 20, y: 15 };
const button = { id: 'assist', x: 10, y: 10, width: 20, height: 20 };

it('anchors a logical HUD inside safe bounds and round-trips a screen press', () => {
  const screen = { width: 420, height: 260 };
  const hud = new HudLayout(screen, { width: 800, height: 400 }, { left: 20, bottom: 10 });
  expect([hud.scale, hud.width, hud.height]).toEqual([0.5, 800, 500]);
  expect(hud.toScreen({ x: hud.width, y: hud.height })).toEqual({ x: 420, y: 250 });
  expect(hud.local(hud.toScreen(at))).toEqual(at);
  expect(() => new HudLayout(screen, screen, { right: 420 })).toThrow(RangeError);
});

it('keeps independent captures and emits each long press once even across a skipped frame', () => {
  const hud = new HudButtons<string>(200);
  hud.down(1, at, 0, [button]);
  hud.down(2, at, 20, [button]);
  expect(hud.update(200)).toEqual([{ pointer: 1, id: 'assist', kind: 'hold' }]);
  expect(hud.update(219)).toEqual([]);
  expect(hud.up(1, at, 225)).toBeUndefined();
  expect(hud.up(2, at, 225)?.kind).toBe('hold');
  hud.down(3, at, 300, [button]);
  expect(hud.up(3, at, 330)?.kind).toBe('tap');
});

it('captures disabled buttons and slide-outs without triggering battlefield pinches', () => {
  const hud = new HudButtons<string>();
  const field = new GestureRecognizer({});
  for (const [id, x] of [20, 30].entries()) {
    if (!hud.down(id, { x, y: 15 }, 0, [button, { ...button, disabled: true }])) field.down(id, x, 15);
  }
  expect(field.pointers).toBe(1);
  expect(hud.up(0, at, 10)).toBeUndefined();
  hud.down(2, at, 0, [button]);
  hud.move(2, { x: 30, y: 15 });
  expect(hud.captured(2)).toBe(true);
  expect(hud.up(2, at, 50)).toBeUndefined();
  hud.down(3, at, 60, [button]);
  hud.cancel();
  expect(hud.up(3, at, 80)).toBeUndefined();
});

it('centres action menus, flips near the top and allows a minimum height without escaping the bounds', () => {
  const bounds = { x: 12, y: 18, width: 180, height: 100 };
  const trigger = { x: 160, y: 30, width: 40, height: 10 };
  const menu = { width: 120, height: 80 };
  expect(placeActionMenu(trigger, menu, bounds)).toEqual({ x: 72, y: 48, maxHeight: 70 });
  expect(placeActionMenu(trigger, menu, bounds, { side: 'above', minHeightPx: 64 }))
    .toEqual({ x: 72, y: 18, maxHeight: 64 });
  expect(placeActionMenu({ ...trigger, x: 42, y: 115 }, menu, bounds)).toEqual({ x: 12, y: 27, maxHeight: null });
  expect(() => placeActionMenu(trigger, menu, bounds, { gapPx: -1 })).toThrow(RangeError);
});
