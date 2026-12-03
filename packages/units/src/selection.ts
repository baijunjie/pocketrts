import { liveSlots, liveUids, pruneUnits, rememberUnits, type UnitFilter, type UnitIdentity, type UnitRefs } from './refs.js';

/** How `UnitSelection.set` combines the given units with the current selection. */
export type SelectionMode = 'replace' | 'add' | 'toggle';

/** A control group that has members the filter accepts, as `UnitSelection.occupiedGroups` lists it. */
export interface ControlGroup {
  group: number;
  slots: number[];
}

/**
 * One player's current selection and control groups over the game's unit slots. Members are remembered with their
 * UIDs, so a slot reused by a new unit never inherits a selection or a group. The optional filter is the game's own
 * rule on top of being alive; it is asked again whenever members are read, so a unit it rejects for a while stays in
 * its control groups and comes back when the filter accepts it again.
 *
 * The slot range is fixed at construction (`units.uid.length`).
 */
export class UnitSelection {
  /** 1 for each slot in the selection as of the last `set`, `clear` or `prune`; for drawing selection rings. */
  readonly marks: Uint8Array;
  private current: UnitRefs = { slots: [], uids: [] };
  private readonly groups = new Map<number, UnitRefs>();
  // Kept in a field so that prune() creates no closure per call
  private readonly unmark = (slot: number): void => {
    this.marks[slot] = 0;
  };

  constructor(private readonly units: UnitIdentity, private readonly filter?: UnitFilter) {
    this.marks = new Uint8Array(units.uid.length);
  }

  /**
   * The selected slots, in selection order, as of the last `set`, `clear` or `prune`. Units may have died or been
   * replaced since; read `liveSlots()` / `liveUids()` when that matters, or `prune()` once per frame.
   */
  get slots(): readonly number[] {
    return this.current.slots;
  }

  get size(): number {
    return this.current.slots.length;
  }

  /** The selected slots that still hold their unit and pass the filter, in selection order. Does not change the selection. */
  liveSlots(): number[] {
    return liveSlots(this.units, this.current, this.filter);
  }

  /**
   * The UIDs of the selected units that are still alive and pass the filter, in selection order: what an order should
   * carry, so a slot reused between issuing and executing it is not ordered by mistake.
   */
  liveUids(): number[] {
    return liveUids(this.units, this.current, this.filter);
  }

  /**
   * Change the selection with `slots`, ignoring slots that hold no living unit or that the filter rejects, and repeats.
   * `replace` selects exactly them, in their given order; `add` keeps the current members first and appends the new
   * ones; `toggle` removes those already selected and appends the others. Returns the new size.
   */
  set(slots: readonly number[], mode: SelectionMode = 'replace'): number {
    const next = mode === 'replace' ? [] : liveSlots(this.units, this.current, this.filter);
    const members = new Set(next);
    const seen = new Set<number>();
    const removed = new Set<number>();
    for (const s of slots) {
      if (seen.has(s)) continue;
      seen.add(s);
      if (!this.units.alive[s] || (this.filter && !this.filter(s))) continue;
      if (!members.has(s)) {
        members.add(s);
        next.push(s);
      } else if (mode === 'toggle') removed.add(s);
    }
    this.replace(removed.size ? next.filter(s => !removed.has(s)) : next);
    return this.current.slots.length;
  }

  clear(): void {
    this.replace([]);
  }

  /**
   * Drop in place the members that died, were replaced or are rejected by the filter, keeping the order of the rest.
   * Allocation-free and linear in the selection's size, for calling once per frame (or once per new world state).
   * Returns whether anything was dropped.
   */
  prune(): boolean {
    return pruneUnits(this.units, this.current, this.filter, this.unmark);
  }

  /** Whether control group `g` has a member still alive (the filter may reject it for now). */
  hasGroup(g: number): boolean {
    return this.stored(g) !== undefined;
  }

  /** The members of control group `g` that are alive and pass the filter, in the group's order. */
  group(g: number): number[] {
    const refs = this.stored(g);
    return refs ? liveSlots(this.units, refs, this.filter) : [];
  }

  /** The UIDs of `group(g)`'s members, in the same order. */
  groupUids(g: number): number[] {
    const refs = this.stored(g);
    return refs ? liveUids(this.units, refs, this.filter) : [];
  }

  /** The control groups with members the filter accepts, by ascending group number. */
  occupiedGroups(): ControlGroup[] {
    const out: ControlGroup[] = [];
    for (const g of [...this.groups.keys()].sort((a, b) => a - b)) {
      const slots = this.group(g);
      if (slots.length) out.push({ group: g, slots });
    }
    return out;
  }

  /**
   * Select control group `g`'s members with `mode`, in the group's order. A group with no member the filter accepts
   * leaves the selection unchanged, so a key for an empty group does not deselect everything. Returns the selection size.
   */
  recallGroup(g: number, mode: SelectionMode = 'replace'): number {
    const slots = this.group(g);
    return slots.length ? this.set(slots, mode) : this.current.slots.length;
  }

  /**
   * Make control group `g` the current live selection, in selection order; an empty selection removes the group.
   * Returns the group's size.
   */
  assignGroup(g: number): number {
    const slots = this.liveSlots();
    if (slots.length) this.groups.set(g, rememberUnits(this.units, slots));
    else this.groups.delete(g);
    return slots.length;
  }

  /**
   * Append the current live selection to control group `g`, after its existing members and without repeats. Members
   * the filter rejects for now stay in the group. Returns how many units were added.
   */
  appendGroup(g: number): number {
    const refs = this.stored(g) ?? { slots: [], uids: [] };
    const members = new Set(refs.slots);
    let added = 0;
    for (const s of this.liveSlots()) {
      if (members.has(s)) continue;
      refs.slots.push(s);
      refs.uids.push(this.units.uid[s]);
      added++;
    }
    if (refs.slots.length) this.groups.set(g, refs);
    return added;
  }

  clearGroup(g: number): void {
    this.groups.delete(g);
  }

  clearGroups(): void {
    this.groups.clear();
  }

  /** Group `g` with its dead or replaced members dropped for good, or undefined when none is left. */
  private stored(g: number): UnitRefs | undefined {
    const refs = this.groups.get(g);
    if (!refs) return undefined;
    pruneUnits(this.units, refs);
    if (refs.slots.length) return refs;
    this.groups.delete(g);
    return undefined;
  }

  private replace(slots: number[]): void {
    for (const s of this.current.slots) this.marks[s] = 0;
    this.current = rememberUnits(this.units, slots);
    for (const s of this.current.slots) this.marks[s] = 1;
  }
}
