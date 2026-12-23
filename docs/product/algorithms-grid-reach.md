# Directed reachability

`new GridReach(w, h, grid, limit)` from `@pocketrts/grid` answers movement questions on a `FlowLayer`. Supply a `FlowFields` instance or a grid with a numeric `revision` that changes without repeating whenever costs or step rules change, including on restore. The layer's zero border and step rules are described in `docs/product/algorithms-grid.md` "Layers and costs".

The search considers all eight neighbours and tests straight and diagonal steps in the direction a unit would walk. Positive costs count equally. The workspace is reusable. Searches on the same instance must not overlap. Supply a positive integer `limit`. Invalid limits, cost arrays without exactly one entry per cell, and noninteger or out-of-grid search indices throw `RangeError`.

## Searching back from goals

Supply an array-like list of goal indices. Each distinct goal counts once towards the limit, even if its own cost is zero. A step onto a goal must still satisfy the layer's step rule. All other cells collected must be passable.

`check(layer, from, goals)` answers whether the start leads to any goal.

| Result | Meaning |
|---|---|
| `reachable` | The start is a goal or the search found it. Finding the start takes precedence over charging it against the limit. |
| `cut-off` | The complete search excluded the start, or the goal list was empty. |
| `over-limit` | Collecting another cell would exceed the limit before the question was settled. The game decides how to proceed. |

An impassable start can only match a goal directly. Proving it cut off may still exceed the budget. The instance remembers up to 64 closed-off areas for `check`, dropping the oldest first. These answers apply only to the same layer object and grid revision.

`area(layer, goals)` returns a `ReachArea` containing all cells that lead to any goal, including the goals themselves. Its `cells` are an ascending `Int32Array` and `has(cell)` checks membership. The result survives subsequent searches. Empty goals give an empty area. Exactly `limit` cells fit. A larger area returns `null`.

## Finding another destination

`from(layer, from)` starts a forward walk. Query `reaches(cell)` repeatedly to test candidates under the game's own ranking rules. This search expands on demand without the reverse search limit. It includes the start even when impassable and can step off it onto passable cells. Once the workspace starts another search or the grid revision changes, further calls on that walk throw `Error`.

`nearestReachable(layer, from, goal, maxR, accept?)` returns the goal itself if it is passable, reachable and accepted. Otherwise it finds the closest such cell using the distance and tie rules in `docs/product/algorithms-grid.md` "Nearest acceptable cell". Omitting `accept` allows every candidate. The result is −1 if no candidate qualifies. `Infinity` covers the entire grid. A negative or `NaN` radius throws `RangeError`.

## Caching by grid revision

`new RevisionMemo(grid).get(key, make)` computes a missing value once per key, including an `undefined` result. A revision change discards all entries. Every other input affecting the result must be represented in the key. The number of keys within a revision is unbounded.
