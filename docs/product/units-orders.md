# Order queues and displayed routes

`@pocketrts/units/orders` works on game-owned arrays of `Order<T>`. Each order carries a game-defined `command` and either a point destination or a unit destination with slot and UID. The identity check follows `docs/product/units-selection.md` "Unit identity and references".

## Authoritative queue

`issueOrder(queue, order, append = false)` replaces the queue contents with the supplied order or appends it when requested. The order is stored by reference.

`advanceOrders(queue, units, complete)` removes consecutive leading orders whose target is no longer live or for which `complete(order)` returns true. Stale unit targets skip the callback. The first unfinished valid order stops the scan and is returned, or the result is `undefined` for an empty queue. Use authoritative unit data. The game decides command semantics, execution and completion. Strategic AI, economy, construction, morale rules and missions remain game-specific.

## Observer routes

`destinationPoint(view, destination)` returns a point destination directly. A unit destination must still be live before `view.position(slot)` is consulted. Return `undefined` there to withhold the location. Supply only information the observer may know.

`orderRoutes(view, groups, key?)` reads each group's origin and queue without modifying them. Each resolved destination produces a segment from the last resolved point, beginning at the group's origin. An unresolved destination is skipped and leaves that origin unchanged.

Segments retain their command and have copied endpoints and a `count` of one. A shared key merges segments in first-occurrence order, averaging their origins and incrementing the count. The first destination and command are retained. Include the destination, command style and group in the key when they must remain distinct. Omitting the key keeps all segments separate.
