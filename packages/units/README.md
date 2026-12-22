# @pocketrts/units

Unit references, selection and control groups for real-time strategy games. Units live in slots that are reused when a unit dies; the package remembers each unit by its slot and the UID it had, so a selection, a control group or an order kept across frames never reaches the new unit that later takes the same slot. Pure logic over the game's arrays, no DOM, no runtime dependencies.

Try the [control group demo](../../apps/units-demo) to see what happens when a new unit takes a saved member’s slot.

## Install

```sh
pnpm add @pocketrts/units
```

ES module, TypeScript types included.

## Concepts

- The game owns its units. It gives the package a `UnitIdentity`: `alive[slot]` (non-zero while the slot holds a living unit) and `uid[slot]` (changes whenever the slot is given to a new unit). Typed arrays or plain arrays both work. Allocating UIDs, indexing units by UID and encoding orders stay in the game.
- A reference is a slot plus the UID it held when taken. It is live while the slot is alive and still holds that UID.
- An optional filter `(slot) => boolean` is the game's own rule on top of being alive (only its own units, not routed units, …). It is asked again on every read, so a unit it rejects for a while is left out of the selection when pruned but stays in its control groups.
- Key bindings, camera jumps, group cards and every other piece of input or display stay in the game.

## Interface

| Export | Role |
|--------|------|
| `UnitIdentity`, `UnitFilter` | What the game gives: the `alive` and `uid` arrays, and the optional filter. |
| `isLiveUnit(units, slot, uid)` | Whether `slot` still holds the living unit that had `uid`. |
| `UnitRefs`, `rememberUnits(units, slots)` | Parallel `slots` / `uids` arrays remembering units in order. |
| `liveSlots(units, refs, filter?)`, `liveUids(units, refs, filter?)` | The remembered units still live (and accepted by the filter), as slots or as UIDs, in order. |
| `pruneUnits(units, refs, filter?, dropped?)` | Drop the references that are no longer live (or that the filter rejects) in place, keeping order, allocation-free; returns whether anything was dropped. |
| `UnitSelection` | One player's selection and control groups (below). |
| `SelectionMode` | `replace`, `add` or `toggle`. |
| `ControlGroup` | `{ group, slots }`, as `occupiedGroups()` lists them. |

### `UnitSelection`

`new UnitSelection(units, filter?)`. The slot range is fixed at construction (`units.uid.length`): plain arrays must not grow afterwards, or the new slots get no `marks`.

| Member | Role |
|--------|------|
| `marks` | `Uint8Array`, 1 for each selected slot as of the last `set`, `clear` or `prune`; for drawing selection rings. |
| `slots`, `size` | The selected slots in selection order, as of the last `set`, `clear` or `prune`. |
| `liveSlots()`, `liveUids()` | The selected units still live and accepted by the filter, without changing the selection. Orders should carry `liveUids()`. |
| `set(slots, mode = 'replace')` | Change the selection. Slots that are not alive or that the filter rejects, and repeats, are ignored. `replace` selects exactly the given slots in their order; `add` keeps current members first and appends new ones; `toggle` removes the given members and appends the others. Returns the new size. |
| `clear()` | Empty the selection. |
| `prune()` | Drop dead, replaced and rejected members in place, keeping order. Allocation-free and linear in the selection's size; call it once per frame or once per new world state. Returns whether anything was dropped. |
| `assignGroup(g)` | Make group `g` the live selection, in selection order; an empty selection removes the group. Returns its size. |
| `appendGroup(g)` | Append the live selection to group `g` after its members, without repeats. Returns how many were added. |
| `group(g)`, `groupUids(g)` | Group `g`'s members that are live and accepted by the filter, in the group's order. |
| `recallGroup(g, mode = 'replace')` | Select group `g`'s members with `mode`, in the group's order. A group with no member the filter accepts leaves the selection unchanged. Returns the selection size. |
| `hasGroup(g)` | Whether group `g` has a member still alive (the filter may reject it for now). |
| `occupiedGroups()` | The groups with members the filter accepts, by ascending group number. |
| `clearGroup(g)`, `clearGroups()` | Remove one group or all. |

Group numbers are any integers the game chooses. A group drops a member for good once its slot dies or is reused; a group left with no living member no longer exists.

### Combat (`@pocketrts/units/combat`)

| Export | Role |
|--------|------|
| `inReach`, `Position`, `Reach` | Check range and firing arc. |
| `acquireTarget`, `Candidate`, `TargetQuery` | Choose a target from candidates using the game's filters and scoring rules. |
| `areaHits` | Collect distinct targets within an impact area in stable order. |
| `stepAttack`, `AttackClock`, `AttackTiming` | Advance windup and cooldown and signal when an attack fires. |
| `stepDeployment`, `Deployment` | Track deployment and packing over simulation ticks. |
| `intercept` | Find the earliest intercept point for a target moving at constant velocity. |
| `scatter` | Sample a point in a disc using the game's random stream. |
| `sampleFlight`, `Flight` | Sample projectile position, height and arrival for instant or timed shots. |

### Orders (`@pocketrts/units/orders`)

| Export | Role |
|--------|------|
| `issueOrder`, `Order`, `Destination` | Replace or extend a game-owned queue of commands directed at points or units. |
| `advanceOrders` | Advance past completed orders and stale unit targets. |
| `destinationPoint`, `RouteView` | Resolve a destination through the observer's view while checking unit identity. |
| `orderRoutes`, `RouteSegment` | Build drawable routes from queues and optionally combine matching segments. |

## Usage

```ts
import { UnitSelection } from '@pocketrts/units';

// The game's unit arrays, indexed by slot
const units = { alive: new Uint8Array(512), uid: new Uint32Array(512), owner: new Uint8Array(512) };
const selection = new UnitSelection(units, slot => units.owner[slot] === me);

// Box select with Shift held, Ctrl+1 to save, 1 to recall
selection.set(slotsInBox, shiftHeld ? 'add' : 'replace');
selection.assignGroup(1);
selection.recallGroup(1);

// Every frame, after the world state changes
if (selection.prune()) refreshSelectionPanel();

// Orders name units by UID, so a slot reused before the order runs is not ordered
sendMove(selection.liveUids(), x, y);
```
