# Unit body contacts

`@pocketrts/grid` measures contact between two bodies in world units. The game owns their pivots and headings.

## Shapes and bounds

`orientBody(shape, radians = 0)` takes a disc (`radius`) or a box (`halfLength` along the heading, `halfWidth` across it). Radians run from +x towards +y. A box's signed `forwardOffset` moves its centre along the heading. Its `cornerRadius` rounds corners within the specified dimensions. Both default to zero. All values must be finite, dimensions and rounding nonnegative and rounding at most the smaller half dimension. Violations throw `RangeError`.

The returned `Body` gives the heading (`fx`, `fy`), centre relative to the pivot (`offsetX`, `offsetY`), axis-aligned half extents about that centre (`extentX`, `extentY`) and an enclosing radius `bound` about the pivot. Recompute the body when its shape or heading changes.

## Separation and distance

`bodyContact(a, b, dx, dy, mode = 'exact', out?)` takes the pivot of `a` minus the pivot of `b`. It returns `{ gap, x, y }`, overwriting and returning `out` when supplied.

- In `exact` mode, positive `gap` is the shortest distance between surfaces. In `separate` mode, a positive result is a lower bound suitable for rejecting overlap.
- In both modes zero means touching. A negative gap gives the minimum separation distance `-gap` and a unit direction `(x, y)` along which to move `a`. Ties can have several valid directions.

## Movement

`MotionContacts.body(i)` optionally supplies bodies for unit-to-unit overlap. Without it movement uses discs. Each declared unit radius must enclose the body at every heading because neighbour searches, ground clearance and spacing still use that radius. The game controls yielding and pass-through rules through `yield` and `solid`, and decides how bodies turn or inflict damage.
