/** The eight neighbour offsets, clockwise from east in screen coordinates (y down): even = straight, odd = diagonal. */
export const DIRX: readonly number[] = [1, 1, 0, -1, -1, -1, 0, 1];
export const DIRY: readonly number[] = [0, 1, 1, 1, 0, -1, -1, -1];
/** Flow direction of a goal cell: already there. */
export const DIR_HERE = 8;
/** Flow direction of a cell not reached (yet, or at all). */
export const DIR_NONE = 255;
