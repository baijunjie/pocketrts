# @pocketrts/input

Input handling for real-time strategy games. This first release recognizes battlefield gestures: a tap, a single-pointer drag (for a selection box) and a two-pointer pinch that scales, rotates and pans at once. Pure logic over pointer ids and positions, no DOM, no runtime dependencies.

## Install

```sh
pnpm add @pocketrts/input
```

ES module, TypeScript types included.

## Concepts

- The game forwards pointer events: `down`, `move` and `up` with the pointer's id and position, and `cancel` when the system takes the pointers away. Coordinates are whatever the game uses (canvas pixels, usually); the package never converts them.
- Which pointers reach the recognizer is the game's choice: touches only, or the mouse's primary button too on a touch layout.
- What a gesture means stays in the game: projecting a position onto the world, which units a box selects, whether a tap on the ground moves or attack-moves, what a pinch does to the camera, layouts, joysticks and dragged cards.

## Interface

| Export | Role |
|--------|------|
| `GestureRecognizer` | Recognizes taps, drags and pinches from pointer events (below). |
| `GestureHandlers` | The callbacks it reports to; all optional. |
| `GestureOptions` | `tapSlop` (default `TAP_SLOP`, 10) and `minPinchSpan` (default `MIN_PINCH_SPAN`, 1), in coordinate units. |
| `pinchStep(a0, b0, a1, b1, minSpan?)` | How two pointers moved: `PinchStep` with `scale`, `rotation` and the midpoints before (`x0`, `y0`) and after (`x1`, `y1`). |
| `Point`, `PinchStep` | `{ x, y }`; the step above. |

### `GestureRecognizer`

`new GestureRecognizer(handlers, options?)`.

| Member | Role |
|--------|------|
| `down(id, x, y)`, `move(id, x, y)`, `up(id, x, y)` | Forward a pointer event. Unknown pointers and moves to the same position are ignored; `up` counts its position as a last move first. A `down` for a pointer already down means its `up` was missed: the stale pointer is dropped (cancelling what it was doing) and this is a new press. |
| `cancel()` | Abandon the gesture and forget every pointer (`pointercancel`, the window losing focus). It takes no id: once the system takes one pointer, the rest no longer make up the gesture the player began. |
| `active`, `pointers` | Whether any pointer is down; how many. |
| `dragging`, `pinching` | Whether a drag or a pinch is in progress. |

| Callback | When |
|----------|------|
| `tap(x, y)` | A single pointer went up within `tapSlop` of where it went down. `x`, `y` is where it went up. |
| `dragStart(x0, y0, x, y)` | A single pointer strayed beyond `tapSlop`. Return `false` to ignore this drag (a command mode where dragging does nothing, say): no drag callback follows, and lifting the pointer is not a tap. Otherwise `drag` follows at once. |
| `drag(x0, y0, x, y)` | The dragging pointer moved. `x0`, `y0` is always where it went down. |
| `dragEnd(x0, y0, x, y)` | The dragging pointer went up: apply the drag. |
| `dragCancel(x0, y0)` | A second pointer went down, the dragging pointer went down again after a missed up, or `cancel()`: remove the drag's preview and do not apply it. |
| `pinchStart(x, y)` | Two pointers form the pinch pair; `x`, `y` is their midpoint. |
| `pinch(step)` | A pointer of the pair moved; `step` is relative to the previous position of both. Multiply the zoom by `scale`, turn by `rotation` and anchor on the midpoints. |
| `pinchEnd()` | A pointer of the pair went up or went down again after a missed up, or `cancel()`. |

Rules:

- A second pointer ends the single-pointer gesture, and from then until every pointer is up no tap or drag is reported: the finger left after a pinch is not a new gesture.
- The pair is the first two pointers down. Once a pointer of the pair goes up, the others drive nothing until another pointer goes down; the two earliest pointers still down then form a new pair.
- `rotation` is in radians in (−π, π], positive clockwise on a y-down screen. When the pointers are closer than `minPinchSpan`, a step neither scales nor rotates but still moves the midpoint.

## Usage

```ts
import { GestureRecognizer } from '@pocketrts/input';

const gestures = new GestureRecognizer({
  tap: (x, y) => issueTap(x, y),
  dragStart: () => mode !== 'command',
  drag: (x0, y0, x, y) => showBox(x0, y0, x, y),
  dragEnd: (x0, y0, x, y) => { hideBox(); selectInBox(x0, y0, x, y); },
  dragCancel: () => hideBox(),
  pinch: s => camera.pinch(s.scale, s.rotation, s.x0, s.y0, s.x1, s.y1),
});

const at = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top] as const; };
// Capture, so a mouse released outside the canvas still reports its up
canvas.addEventListener('pointerdown', e => { canvas.setPointerCapture(e.pointerId); gestures.down(e.pointerId, ...at(e)); });
canvas.addEventListener('pointermove', e => gestures.move(e.pointerId, ...at(e)));
canvas.addEventListener('pointerup', e => gestures.up(e.pointerId, ...at(e)));
canvas.addEventListener('pointercancel', () => gestures.cancel());
window.addEventListener('blur', () => gestures.cancel());
```
