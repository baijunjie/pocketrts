const COMPUTER_FRAMES = 4;
export const GOAL = 24;

/** The whole match: one lane per seat, raced by pressing Advance. */
export interface Race { frame: number; lanes: number[] }
export const isRace = (v: unknown, lanes = 3): v is Race => {
  const r = v as Race | null;
  return !!r && typeof r === 'object' && Number.isSafeInteger(r.frame) && Array.isArray(r.lanes) && r.lanes.length === lanes &&
    r.lanes.every(n => Number.isSafeInteger(n) && n >= 0 && n <= GOAL);
};

export const advance = (race: Race, lane: number): Race | null =>
  Math.max(...race.lanes) >= GOAL || !(lane in race.lanes) ? null
    : { ...race, lanes: race.lanes.map((n, i) => (i === lane ? n + 1 : n)) };

export function tick(race: Race, unattended: number[]): Race | null {
  if (race.lanes.includes(GOAL)) return null;
  let next = { ...race, frame: race.frame + 1 };
  if (next.frame % COMPUTER_FRAMES === 0) {
    for (const lane of unattended) next = advance(next, lane) ?? next;
  }
  return next;
}

/** Digest of the locally rebuilt game (FNV-1a). */
export function checksum(race: Race | null): number {
  let h = 0x811c9dc5;
  for (const n of race ? [race.frame, ...race.lanes] : []) h = Math.imul(h ^ n, 0x01000193);
  return h | 0;
}
