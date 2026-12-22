import { isLiveUnit, type UnitIdentity } from './refs.js';
import type { Position } from './combat.js';

export type Destination =
  | { kind: 'point'; point: Position }
  | { kind: 'unit'; slot: number; uid: number };

export interface Order<T> {
  destination: Destination;
  command: T;
}

/** Queues are ordinary arrays owned by the game. Append with shift-click, replace by default. */
export function issueOrder<T>(queue: Order<T>[], order: Order<T>, append = false): void {
  if (!append) queue.length = 0;
  queue.push(order);
}

export interface RouteView extends UnitIdentity {
  /** Use the observer's view. Return undefined to omit a hidden target's location. */
  position(slot: number): Position | undefined;
}

/** Never resolve a recycled slot. Simulation callers decide when to drop or complete a live order. */
export function destinationPoint(view: RouteView, destination: Destination): Position | undefined {
  if (destination.kind === 'point') return destination.point;
  return isLiveUnit(view, destination.slot, destination.uid) ? view.position(destination.slot) : undefined;
}

/** Remove completed or invalid leading orders. Call with authoritative data only. */
export function advanceOrders<T>(
  queue: Order<T>[], units: UnitIdentity, complete: (order: Order<T>) => boolean,
): Order<T> | undefined {
  let count = 0;
  for (const order of queue) {
    const d = order.destination;
    if ((d.kind === 'point' || isLiveUnit(units, d.slot, d.uid)) && !complete(order)) break;
    count++;
  }
  if (count) queue.splice(0, count);
  return queue[0];
}

export interface RouteSegment<T> {
  from: Position;
  to: Position;
  command: T;
  count: number;
}

/**
 * Collect drawable segments without editing queues. Matching keys combine origins at their centroid.
 * Use a key per destination, command style and group. Omit the key to keep individual lines.
 */
export function orderRoutes<T>(
  view: RouteView, groups: Iterable<{ from: Position; orders: readonly Order<T>[] }>,
  key?: (segment: Readonly<RouteSegment<T>>) => string,
): RouteSegment<T>[] {
  const segments: RouteSegment<T>[] = [];
  const shared = new Map<string, RouteSegment<T>>();
  for (const group of groups) {
    let from = group.from;
    for (const order of group.orders) {
      const to = destinationPoint(view, order.destination);
      if (!to) continue;
      const segment = { from: { x: from.x, y: from.y }, to: { x: to.x, y: to.y }, command: order.command, count: 1 };
      const id = key?.(segment);
      const existing = id === undefined ? undefined : shared.get(id);
      if (existing) {
        existing.count++;
        existing.from.x += (from.x - existing.from.x) / existing.count;
        existing.from.y += (from.y - existing.from.y) / existing.count;
      } else {
        segments.push(segment);
        if (id !== undefined) shared.set(id, segment);
      }
      from = segment.to;
    }
  }
  return segments;
}
