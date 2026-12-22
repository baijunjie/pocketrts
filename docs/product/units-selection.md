# Units: unit references, selection and control groups (@pocketrts/units)

`@pocketrts/units` keeps track of units a player has picked out — the current selection, control groups and the units an order names — over a game whose units live in reusable slots. It remembers each unit by its slot and the UID the slot held at the time, so a selection, a control group or an order kept across frames never reaches a new unit that later takes the same slot. It is a public npm package (ES module, TypeScript types included), pure logic over the game's arrays, with no runtime dependencies and no DOM access.

## What stays in the game

The package does not allocate UIDs, index units by UID, encode orders or commands in any byte format, bind keys, move the camera or draw anything (selection rings, group cards). The game does all of that with the values the package returns.

## Unit identity and references

The game describes its units with a `UnitIdentity`, two arrays indexed by slot (typed arrays or plain arrays):

| Field | Meaning |
|-------|---------|
| `alive[slot]` | Non-zero while the slot holds a living unit. |
| `uid[slot]` | The UID of the unit in the slot; it must change whenever the slot is given to a new unit. |

A **reference** is a slot plus the UID the slot held when the reference was taken. It is **live** while `alive[slot]` is non-zero and `uid[slot]` still equals the remembered UID. A slot outside the arrays is never live.

An optional **filter** `(slot) => boolean` is the game's own rule on top of being alive, such as "controlled by this player" or "not routed". It is asked again on every read, never cached, so a unit it rejects for a while counts again as soon as it is accepted.

| Function | Behaviour |
|----------|-----------|
| `isLiveUnit(units, slot, uid)` | Whether the reference (`slot`, `uid`) is live. |
| `rememberUnits(units, slots)` | A `UnitRefs` — parallel `slots` and `uids` arrays — for the given slots in the given order, recording the UID each slot holds now. The input array is copied. |
| `liveSlots(units, refs, filter?)`, `liveUids(units, refs, filter?)` | The references that are live and accepted by the filter, as slots or as their remembered UIDs, in remembered order. `refs` is not changed. |
| `pruneUnits(units, refs, filter?, dropped?)` | Removes the references that are not live or that the filter rejects, in place: the same `slots` and `uids` arrays are kept and shortened, and the rest keep their order. `dropped` is called with each removed slot, in order. Returns whether anything was removed. Allocates nothing. |

If `filter` or `dropped` throws during `pruneUnits`, the error propagates. Earlier removals stand. The reference being processed and all later references remain in order, with each slot still paired with its UID.

## Selection

`new UnitSelection(units, filter?)` holds one player's selection and control groups. The slot range is fixed at construction to `units.uid.length`: slots added to plain arrays afterwards get no `marks`.

### Reading the selection

- `slots` (selected slots in selection order), `size` and `marks` reflect the selection as of the last `set`, `clear` or `prune`; units may have died, been replaced or been rejected by the filter since.
- `marks` is a `Uint8Array` over the slot range, 1 for each selected slot and 0 elsewhere, for drawing selection rings.
- `liveSlots()` and `liveUids()` return the members that are live and accepted by the filter, in selection order, without changing the selection.
- An order should carry `liveUids()`, so a slot reused between issuing the order and carrying it out is not ordered by mistake; looking the UIDs up again is the game's job.

### Changing the selection

`set(slots, mode = 'replace')` changes the selection and returns its new size. Given slots that are not alive or that the filter rejects are ignored, and a slot given more than once counts only the first time. `SelectionMode`:

| Mode | Result, in order |
|------|------------------|
| `replace` | Exactly the accepted given slots, in the given order. An empty or fully ignored list empties the selection. |
| `add` | The current members first, then the accepted given slots not already selected, in the given order. |
| `toggle` | The current members minus those given, then the accepted given slots that were not selected, in the given order. |

In `add` and `toggle`, current members that are no longer live or that the filter rejects are dropped as well.

`clear()` empties the selection.

`prune()` drops the members that died, whose slot was reused, or that the filter rejects, in place, keeping the order of the rest and clearing their `marks`. It allocates nothing and takes time linear in the selection's size, meant to be called once per frame or once per new world state. Returns whether anything was dropped.

## Control groups

A selection keeps control groups keyed by any integer the game chooses. Each group keeps its own member order.

- A group drops a member for good once that member's slot dies or is reused. A member the filter rejects stays in the group and is read again once the filter accepts it.
- A group left with no living member no longer exists.
- Reads return only members that are live and accepted by the filter, in the group's order: `group(g)` as slots, `groupUids(g)` as UIDs; both are empty for a group that does not exist.

| Member | Behaviour |
|--------|-----------|
| `assignGroup(g)` | Makes group `g` the live, filter-accepted selection, in selection order, replacing its previous members. With no such member the group is removed. Returns the group's new size. |
| `appendGroup(g)` | Appends the live, filter-accepted selection to group `g`, after its existing members and skipping units already in it, creating the group if needed. Members the filter rejects for now stay. Returns how many units were added. |
| `recallGroup(g, mode = 'replace')` | Selects group `g`'s readable members with `set(…, mode)`, in the group's order. When the group has no member the filter accepts (or does not exist), the selection is left unchanged. Returns the selection size. |
| `hasGroup(g)` | Whether group `g` exists, that is, has a living member; the filter is not asked, so a group whose members are all rejected for now still exists. |
| `occupiedGroups()` | Every group with at least one member the filter accepts, as `ControlGroup` objects `{ group, slots }` (`slots` as `group(g)` returns them), by ascending group number. |
| `clearGroup(g)`, `clearGroups()` | Remove one group, or all of them. |

The selection and the groups are independent: changing the selection does not change any group, and changing a group does not change the selection.
