/** Smoothstep: 0 for t ≤ 0, 1 for t ≥ 1, 3t² − 2t³ in between, with zero slope at both ends. */
export const smooth = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));
