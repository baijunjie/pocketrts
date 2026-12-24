# Unit body contacts

`@pocketrts/grid` measures contact between two bodies, and between a body and walls or blocked cells, in world units. The game owns the bodies' pivots and headings.

## Shapes and bounds

`orientBody(shape, radians = 0)` takes a disc (`radius`) or a box (`halfLength` along the heading, `halfWidth` across it). Radians run from +x towards +y. A box's signed `forwardOffset` moves its centre along the heading. Its `cornerRadius` rounds corners within the specified dimensions. Both default to zero. All values must be finite, dimensions and rounding nonnegative and rounding at most the smaller half dimension. Violations throw `RangeError`.

The returned `Body` gives the heading (`fx`, `fy`), centre relative to the pivot (`offsetX`, `offsetY`), axis-aligned half extents about that centre (`extentX`, `extentY`) and an enclosing radius `bound` about the pivot. Recompute the body when its shape or heading changes.

## Separation and distance

`bodyContact(a, b, dx, dy, mode = 'exact', out?)` takes the pivot of `a` minus the pivot of `b`. It returns `{ gap, x, y }`, overwriting and returning `out` when supplied.

- In `exact` mode, positive `gap` is the shortest distance between surfaces. In `separate` mode, a positive result is a lower bound suitable for rejecting overlap.
- In both modes zero means touching. A negative gap gives the minimum separation distance `-gap` and a unit direction `(x, y)` along which to move `a`. Ties can have several valid directions.

`bodyRectGap(body, x, y, minX, minY, maxX, maxY)` returns the `exact` gap from a body with its pivot at (x, y) to an axis-aligned rectangle, such as a building's footprint.

## Movement

`MotionContacts.body(i)` optionally supplies bodies for unit-to-unit overlap. Without it movement uses discs. Each declared unit radius must enclose the body at every heading because neighbour searches, ground clearance and spacing still use that radius. The game controls yielding and pass-through rules through `yield` and `solid`, and decides how bodies turn or inflict damage.

## Walls and blocked cells

`ObstacleContacts(map)` tests bodies against static obstacles and moves them out. The map gives its size in cells (`w`, `h`), `cellSize` in world units and two optional row-major arrays, `walls` and `blocked`. A `cellSize` that is not positive and finite throws `RangeError`. The arrays are read on every call, so edits apply at once. Everything outside the map is open.

- `walls` holds half the wall's thickness in each cell in world units, 0 for none. More than half a cell counts as half a cell. Each wall runs between cell centres with rounded ends, and a wall cell that joins nothing is a round post.
- Walls join neighbouring walls as `chainLinks` reports (see `docs/product/algorithms-grid.md` "Wall chains"). They also reach up to neighbouring blocked cells, to a diagonal one only where neither cell in between has a wall or is blocked.
- `blocked` is nonzero for cells solid from edge to edge. A cell that also has a wall counts as the wall only.

Both operations take an optional argument `layers`. The default `'all'` tests everything. `'walls'` ignores blocked cells and the joints to them.

`isClear(body, x, y, layers?)` returns whether a body with its pivot at (x, y) overlaps no obstacle. Touching is clear, and so is an overlap of up to 0.0001 cell.

`settle(body, x, y, out, layers?, maxPush?)` writes a pivot position to `out` and keeps the heading.

| Result | Position in `out` |
|---|---|
| `clear` | The given position, which overlaps nothing. |
| `moved` | The nearest clear position less than `body.bound` plus one cell away, and less than `maxPush` away if given. |
| `stuck` | The given position. No clear one was found within that distance, and the game decides what to do. |

`maxPush` is the limit in world units and has no default. 0 is allowed and leaves only `clear` and `stuck`. A negative value or `NaN` throws `RangeError`.

Without `maxPush` one call can move a body several cells, and a pivot that starts inside a blocked cell can come out on the far side of the obstacle. Movement that applies the result step by step should therefore pass a limit. Blocked cells that touch only at their corners have no thickness there, so no limit keeps a small unit on its side of them.

The straight way to the new position crosses no wall's centre line and no blocked cell other than the one the pivot stands in. A body whose nose swung through a wall therefore returns to the pivot's side, and a pivot enclosed by blocked cells is `stuck`. A `forwardOffset` larger than `halfLength` puts the pivot outside the body, which can then come to rest across a wall from its pivot.

In very cluttered spots a rounded or long-nosed body can rarely be moved a little farther than needed, or be reported `stuck` although a clear position exists. In such spots a call with `maxPush` can also rarely give a different result from one without it, even where a clear position lies within the limit.

`stepMotion` does not use these contacts and keeps checking terrain with the unit's radius. The game calls `settle` after it and writes the position back. Results depend only on the arguments and the map, so peers of a lockstep match agree when all of them do this.
