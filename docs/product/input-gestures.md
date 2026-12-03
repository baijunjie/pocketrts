# Input: gesture recognition (@pocketrts/input)

`@pocketrts/input` recognizes battlefield gestures for real-time strategy games from pointer events: a tap, a single-pointer drag (for a selection box) and a two-pointer pinch that scales, rotates and pans at once. It is a public npm package (ES module, TypeScript types included), pure logic over pointer ids and positions, with no runtime dependencies and no DOM access.

## What stays in the game

- The game forwards pointer events to the recognizer — `down`, `move` and `up` with the pointer's id and position, and `cancel` when the system takes the pointers away — and decides which pointers reach it (touches only, or the mouse's primary button too).
- Coordinates are whatever the game passes (canvas pixels, usually); the package never converts them, and every callback reports positions in the same coordinates. `tapSlop` and `minPinchSpan` are in those units too.
- What a gesture means stays in the game: projecting a position onto the world, which units a box selects, whether a tap on the ground moves or attack-moves, what a pinch does to the camera, layouts, joysticks and dragged cards.

## Gesture recognizer

`new GestureRecognizer(handlers, options?)` recognizes gestures from the events it is given and reports them to `handlers` (`GestureHandlers`), whose callbacks are all optional.

### Pointer events

| Member | Behaviour |
|--------|-----------|
| `down(id, x, y)` | A pointer went down. A `down` for a pointer that is already down means its `up` was missed (a mouse released outside the element, say): the stale pointer is dropped first, cancelling what it was doing (see "Missed ups"), and this is a new press. |
| `move(id, x, y)` | A pointer moved. Moves of pointers that are not down, and moves to the position the pointer is already at, are ignored. |
| `up(id, x, y)` | A pointer went up at `x`, `y`. Its position counts as a last `move` first, then the pointer is released. Ups of pointers that are not down are ignored. |
| `cancel()` | Abandons the gesture and forgets every pointer (see "Cancelling"). |

| Property | Value |
|----------|-------|
| `active` | Whether any pointer is down. |
| `pointers` | How many pointers are down, including pointers beyond the pinch pair. |
| `dragging` | Whether a single-pointer drag is in progress. |
| `pinching` | Whether two pointers form the pinch pair. |

### Taps and drags

A single-pointer gesture starts when a pointer goes down while no pointer is down. `x0`, `y0` in every drag callback is always where that pointer went down.

- **Tap.** The pointer goes up without ever having strayed more than `tapSlop` (straight-line distance) from where it went down: `tap(x, y)` is reported with the position where it went up.
- **Drag start.** The first time the pointer is more than `tapSlop` from where it went down, `dragStart(x0, y0, x, y)` is called, once per press. Returning `false` vetoes the drag (a command mode where dragging does nothing, say): no `drag`, `dragEnd` or `dragCancel` follows for this press, and lifting the pointer is not a tap. Any other return value starts the drag, and `drag` is called at once with the same position.
- **Drag.** Each later move of the dragging pointer calls `drag(x0, y0, x, y)`.
- **Drag end.** The dragging pointer goes up: `dragEnd(x0, y0, x, y)` — the drag is finished and should be applied. Because `up` counts as a last move, an up at a new position first reports `drag` there.
- **Drag cancel.** The drag is abandoned — a second pointer went down, the dragging pointer went down again after a missed up, or `cancel()` — and `dragCancel(x0, y0)` is called: remove the drag's preview and do not apply it. A cancelled drag is never ended.

Because `up` counts as a last move, a pointer that strays beyond the slop only in its `up` (no move in between) is a drag that starts and ends at once (`dragStart`, `drag`, `dragEnd`), not a tap.

### Pinches

- **A second pointer ends the single-pointer gesture.** A drag in progress is cancelled (`dragCancel`), a pending tap is dropped without a tap. From then until every pointer is up, no tap or drag is reported: the pointer left after a pinch is not a new gesture, and its moves and its up drive nothing.
- **The pair.** The pinch pair is the first two pointers down. When it forms, `pinchStart(x, y)` is called with the midpoint of the two.
- **Pinch steps.** Each move of a pointer of the pair calls `pinch(step)`, a `PinchStep` (see "Pinch steps") from the previous positions of both pointers to their current ones — relative to the previous step, not to `pinchStart`. The line measured runs from the pair's earlier pointer to its later one.
- **Further pointers.** Pointers beyond the pair are tracked (they count in `pointers`) but their moves and ups are ignored while the pair holds.
- **The pair breaks** when one of its pointers goes up, goes down again after a missed up, or on `cancel()`: `pinchEnd()` is called. A pair pointer that goes up at a new position reports that last step with `pinch` before `pinchEnd`.
- **Re-forming.** After the pair breaks, the pointers still down drive nothing until another pointer goes down; then the two earliest pointers still down form a new pair and `pinchStart` is called again. The new pointer is in the pair only when fewer than two other pointers are still down.
- Once every pointer is up, the next pointer down starts a fresh single-pointer gesture.

### Missed ups

A `down` for a pointer id that is already down is taken as the pointer's missed `up` followed by a new press. The stale pointer is dropped without reporting a tap or a drag end:

- if it is one of the pinch pair, the pinch ends (`pinchEnd`);
- if it was the only pointer down, its drag is cancelled (`dragCancel`) or its pending tap dropped, and the next press is a fresh single-pointer gesture.

The new press then counts as a pointer going down now, so it is the latest pointer down. If no pair holds once the stale pointer is dropped and another pointer is still down, a new pair forms as in "Re-forming" (`pinchStart`): a pair pointer pressed again while its partner stays down ends the pinch and starts a new one with the same two pointers.

### Cancelling

`cancel()` takes no pointer id and abandons the whole gesture: a drag in progress is cancelled (`dragCancel`), a pinch ends (`pinchEnd`), no tap follows, and every pointer is forgotten, so their later moves and ups are ignored and the next pointer down starts a fresh single-pointer gesture. It is meant for `pointercancel` and the window losing focus. It is whole-gesture because once the system has taken one pointer, what the others do no longer makes up the gesture the player began.

### Options and defaults

`GestureOptions`, both in coordinate units:

| Option | Default | Meaning |
|--------|---------|---------|
| `tapSlop` | `TAP_SLOP` = 10 | How far a single pointer may stray from where it went down and still count as a tap; strictly farther starts a drag. |
| `minPinchSpan` | `MIN_PINCH_SPAN` = 1 | Passed to every pinch step as its minimum span (see "Pinch steps"). |

## Pinch steps

`pinchStep(a0, b0, a1, b1, minSpan = MIN_PINCH_SPAN)` measures how two pointers moved from `a0`, `b0` to `a1`, `b1` (each a `Point`, `{ x, y }`). The recognizer reports its steps with it; the game may also call it directly. It returns a `PinchStep`:

| Field | Meaning |
|-------|---------|
| `scale` | New spacing over old spacing: multiply the zoom by it. |
| `rotation` | The angle in radians, in (−π, π], that the line from the first pointer to the second turned through; positive is clockwise on a screen whose y axis points down. A line crossing the ±π direction counts as a small turn, not almost a full circle. |
| `x0`, `y0` | The midpoint before the step. |
| `x1`, `y1` | The midpoint after the step. Anchor the zoom and the turn on the midpoints. |

**Minimum span.** When the spacing before or after is below `minSpan`, the pointers are treated as one point: `scale` is 1 and `rotation` 0, while the midpoints still move.
