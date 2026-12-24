# Page guards

`@pocketrts/input/page/kit` has three guards that keep the browser's own page behaviour from interrupting a match: a zoomed page, an accidental back navigation and a swipe from the edge of the screen. The entry point is optional and has no matching Core.

Each guard is mounted on its own, works without the others and acts until its `dispose()`, which removes its listeners and timers and can be repeated. The game decides when to mount them and which of its surfaces they cover.

## Page zoom

`mountZoomReset()` returns the page to scale 1 after the player zooms it. iOS Safari allows that zoom even with `user-scalable=no`.

- A reset starts once the zoom has been still for 250 ms and fewer than two fingers are down. A single finger, on a joystick for example, does not hold it back. A page that is already zoomed at mounting is reset too. Scales within 0.01 of 1 are left alone.
- The reset changes the content of the page's viewport meta element in up to two steps of 300 ms, longer if a pinch interrupts it, and then puts the original back. `dispose()` puts it back at once. Content the game sets in the meantime is kept.
- The reset is best effort. Safari occasionally keeps the zoom, and the guard then waits for the zoom to change or for the next pinch before trying again.
- Without `visualViewport` or a viewport meta element nothing happens. Desktop browsers ignore the viewport element, so their zoom stays.

The guard takes away a zoom that some players need for reading while it is mounted.

## Back navigation

`mountBackGuard({ marker, blocked? })` absorbs a back navigation from the browser's button, a key or a gesture. It adds a history entry for the same URL, so going back only removes that entry and the page stays.

- `marker` is the property set to true in the `history.state` of the guard's entries. It must be a name nothing else on the page uses. The other properties of an object state are copied into the entry.
- The entry is added on the player's next press or key, because browsers skip entries added without user activation. A mouse grants activation on press and a finger on release. The guard adds no second entry while the page is on one. If the browser refuses the entry, the next press or key tries again.
- `armed` tells whether the next back navigation will be absorbed. It is false after mounting and after each absorbed navigation until the player acts. A page still on an entry from an earlier guard with the same marker, after a reload for example, is armed from the start.
- `blocked()` runs after each absorbed navigation. It also runs when the game's own `history.back()` removes the guard's entry, and on going forward from that entry to one the game added for the same URL. Following a fragment link does not run it.
- `dispose()` does not navigate. An entry already added stays in the history and takes one more step to go back past.

Going back several entries at once gets past the guard. The game's own `history.back()` meets the guard's entry first, and pressing a button that calls it can arm the guard.

## Edge swipes

`mountEdgeSwipeGuard({ owns, edgePx? })` prevents the default action of touches that begin at the left or right side of the screen, where iOS Safari starts its back and forward swipes.

- `owns(target)` receives the element touched and returns whether to guard the touch. Guarded touches still send pointer and touch events but produce no click, so return false for anything that relies on one, including a button inside a guarded surface.
- `edgePx` is the width of the strip at each side in CSS pixels, 24 by default and inclusive. It is measured on the screen, also while the page is zoomed. A negative or nonfinite value throws `RangeError`.

A swipe that starts on an element `owns` rejects still navigates.
