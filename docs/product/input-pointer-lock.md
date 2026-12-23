# Pointer lock and virtual cursor

The game chooses when to offer mouse lock, draws the cursor and handles refusal. The browser decides whether to grant a request. Regular pointer controls can operate without a lock.

## Motion and click sequences

`@pocketrts/input/pointer-lock/core` works without the DOM.

- `moveVirtualCursor(at, dx, dy, viewport)` adds relative motion to a point in CSS pixels. Each axis stops at zero or the last pixel of the viewport (width or height minus one). Pushing against an edge accumulates no extra distance.
- `clickCount(previous, click, options?)` takes points with `timeMs` and a previous count. Supply `null` for the first click or a new target. The count increases by one when both elapsed time and straight-line distance are within their limits, inclusive. Otherwise it starts at one. The defaults are `clickGapMs = 400` and `clickDistancePx = 6`.

## Requesting and releasing the lock

`mountPointerLock(element, options?)` from `@pocketrts/input/pointer-lock/kit` requires a document with a window. Mount it before mouse listeners in the window's capture phase, including `attachCamera`. Earlier listeners there can see both the original input and its virtual counterpart. Listeners on the document and elements can be mounted in either order.

- `supported` reports whether the element offers the API. Call `request(at?)` in a user gesture. Alternatively, return true from `lockOnPress(event)` to consume an unlocked primary mouse press, including its release and click, and request the lock. The callback can check the event target. Unsupported browsers leave these presses alone.
- `pending` identifies an outstanding request. A refusal or an explicit request without support calls `failed(error)`. A later gesture can retry. No virtual input starts until the browser grants the lock.
- `locked` tracks ownership. `changed(true)` follows entry. Only one mounted controller drives the document at a time. A press already in progress is cancelled on entry.
- `exit()` asks the browser to release an active lock or cancels a pending request. Window focus loss cancels pending requests and held presses. An unanswered request on the same element can pass to a new requester. An unclaimed late grant is released.
- The browser normally consumes Escape to release the mouse. If it sends the key to the page instead, the Kit requests release and stops that keydown from reaching later shortcuts. With `keyboardLock: true` (default false), the game receives Escape only in fullscreen after the browser grants the current keyboard lock request. While that request is pending or after refusal, Escape still releases the mouse. Late replies to obsolete requests have no effect. Holding Escape still lets the player exit.
- On release, an unfinished press receives `pointercancel` before established capture ends. Hover returns to the real pointer when known. Edge scrolling stops using the virtual location. The Kit calls `cursor(null)` and then `changed(false)`. `dispose()` also cancels outstanding work, releases this mount's lock and removes input listeners. It is safe to repeat.

## Virtual mouse events

`position` is null while unlocked. During lock it holds viewport client coordinates in CSS pixels. The starting point is the explicit request point, the last known mouse position or the element centre, in that order. Motion uses the Core bounds for the whole viewport. `cursor({ x, y, target })` reports movement and target changes. The drawn cursor needs `pointer-events: none`. The Kit checks the target each frame. `refresh()` checks it immediately.

The Kit routes mouse pointer events, compatible mouse events, clicks, context menus and wheels to DOM controls. Touch and pen pointers keep their original routing. Keyboard and scripted clicks with zero detail pass through. The virtual events carry mouse buttons and modifiers. They are synthetic and cannot grant browser privileges or reproduce all native control behaviours such as text selection. Hit testing covers the current document and does not descend into an iframe or a shadow tree.

- Hover changes send over, out, enter and leave events. Optional `hoverClass` marks the current target and its ancestors for styling independently of CSS `:hover`. The Kit removes only its own marks.
- For dragging, call `setPointerCapture(event.pointerId)` on a target or ancestor during `pointerdown`. Capture is explicit. The virtual mouse supports `hasPointerCapture`, `releasePointerCapture` and capture change events. This applies only to that pointer on the dispatch path and capture owner. Other IDs retain native behaviour. Elements that forbid overriding capture methods retain their native limitations.
- Preventing the pointer press suppresses compatible mouse button events and the focus change. Preventing `mousedown` also prevents the focus change. A matching release can still click the nearest shared ancestor of the press and release targets. Disabled form controls do not activate. Primary clicks on the same target use the Core limits and send `dblclick` on even counts. Other buttons send `auxclick`.
- Wheels go to the element under the cursor, including during capture. Cancelling the wheel prevents fallback scrolling. Otherwise each axis scrolls the nearest ancestor that can move, using 16 pixels per line or the scroll area's visible extent per page. Ctrl-wheel is delivered without fallback scrolling.
