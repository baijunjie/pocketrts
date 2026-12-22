/**
 * What the game tells the package about its units, indexed by slot. Slots are reused: when a unit dies its slot may
 * hold a new unit later, which gets a new UID, so a reference kept across frames checks both.
 */
export interface UnitIdentity {
  /** Non-zero while the slot holds a living unit. */
  readonly alive: ArrayLike<number>;
  /** The UID of the unit in each slot; a slot's UID changes whenever it is given to a new unit. */
  readonly uid: ArrayLike<number>;
}

/** Optional game rule on top of being alive, such as "controlled by this player" or "not routed". */
export type UnitFilter = (slot: number) => boolean;

/** Whether `slot` still holds the living unit that had `uid` when the reference was taken. */
export function isLiveUnit(units: UnitIdentity, slot: number, uid: number): boolean {
  return !!units.alive[slot] && units.uid[slot] === uid;
}

/**
 * Units remembered for later: parallel arrays of slots (to read the game's arrays) and the UIDs they held when
 * remembered (to tell whether each slot still holds the same unit).
 */
export interface UnitRefs {
  slots: number[];
  uids: number[];
}

/** Remember the units now in `slots`, in that order. */
export function rememberUnits(units: UnitIdentity, slots: readonly number[]): UnitRefs {
  return { slots: slots.slice(), uids: slots.map(s => units.uid[s]) };
}

/** The slots of `refs` that still hold the remembered unit and pass `filter`, in their remembered order. */
export function liveSlots(units: UnitIdentity, refs: UnitRefs, filter?: UnitFilter): number[] {
  const out: number[] = [];
  for (let i = 0; i < refs.slots.length; i++) {
    const s = refs.slots[i];
    if (isLiveUnit(units, s, refs.uids[i]) && (!filter || filter(s))) out.push(s);
  }
  return out;
}

/** The UIDs of `refs` whose slot still holds that unit and passes `filter`, in their remembered order. */
export function liveUids(units: UnitIdentity, refs: UnitRefs, filter?: UnitFilter): number[] {
  const out: number[] = [];
  for (let i = 0; i < refs.slots.length; i++) {
    const s = refs.slots[i];
    if (isLiveUnit(units, s, refs.uids[i]) && (!filter || filter(s))) out.push(refs.uids[i]);
  }
  return out;
}

/**
 * Drop in place the references whose slot no longer holds the remembered unit (and, with `filter`, those it rejects),
 * keeping the order of the rest; calls `dropped` with each dropped slot. Returns whether anything was dropped.
 * Allocation-free, for per-frame use on large lists.
 */
export function pruneUnits(
  units: UnitIdentity,
  refs: UnitRefs,
  filter?: UnitFilter,
  dropped?: (slot: number) => void,
): boolean {
  const { slots, uids } = refs;
  let kept = 0, i = 0;
  try {
    for (; i < slots.length; i++) {
      const s = slots[i];
      if (isLiveUnit(units, s, uids[i]) && (!filter || filter(s))) {
        if (kept !== i) {
          slots[kept] = s;
          uids[kept] = uids[i];
        }
        kept++;
      } else dropped?.(s);
    }
  } catch (error) {
    // Keep the failed item and the unvisited tail after the already compacted prefix.
    slots.copyWithin(kept, i);
    uids.copyWithin(kept, i);
    slots.length = uids.length = kept + slots.length - i;
    throw error;
  }
  if (kept === slots.length) return false;
  slots.length = uids.length = kept;
  return true;
}
