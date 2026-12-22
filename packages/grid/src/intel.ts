import { FogOfWar, stampDisc } from './vision.js';

/** Simulation state. Allies share a side (1 through sides). Keys must survive slot reuse. */
export class SideVision<K> {
  readonly visible: Uint8Array[];
  readonly detected: Set<K>[];
  private readonly stamps: Uint16Array[];

  constructor(readonly w: number, readonly h: number, readonly sides: number) {
    if (![w, h, sides].every(v => Number.isSafeInteger(v) && v > 0)) {
      throw new RangeError('w, h and sides must be positive integers');
    }
    this.visible = Array.from({ length: sides + 1 }, () => new Uint8Array(w * h));
    this.stamps = this.visible.map(() => new Uint16Array(w * h));
    this.detected = this.visible.map(() => new Set<K>());
  }

  clear(): void {
    for (let s = 1; s <= this.sides; s++) {
      this.visible[s].fill(0);
      this.stamps[s].fill(0);
      this.detected[s].clear();
    }
  }

  reveal(side: number, x: number, y: number, radius: number): void {
    if (!Number.isInteger(side) || side < 1 || side > this.sides) throw new RangeError('side must be in 1..sides');
    if (!Number.isInteger(x) || x < 0 || x >= this.w || !Number.isInteger(y) || y < 0 || y >= this.h) {
      throw new RangeError('x and y must address a cell inside the raster');
    }
    if (!Number.isInteger(radius) || radius < 0 || radius > 65535) throw new RangeError('radius must be an integer in 0..65535');
    if (radius === 0) this.visible[side][y * this.w + x] = 1;
    else stampDisc(this.visible[side], this.stamps[side], this.w, this.h, x, y, radius);
  }

  /** Run after all reveals. By default a visible cell exposes the entity. */
  detect(key: K, cell: number, test: (side: number, visible: boolean) => boolean = (_, visible) => visible): void {
    if (!Number.isInteger(cell) || cell < 0 || cell >= this.w * this.h) throw new RangeError('cell must be in the raster');
    for (let s = 1; s <= this.sides; s++) {
      if (test(s, !!this.visible[s][cell])) this.detected[s].add(key);
      else this.detected[s].delete(key);
    }
  }
}

export interface Sighting<T> {
  readonly value: T;
  readonly version: number;
  readonly current: boolean;
}

/** Local observer only. Inject a deep copy function such as structuredClone.
 * Side zero reads live game data separately and has no memory. */
export class LastSeen<K, T> {
  readonly fog: FogOfWar;
  private readonly history: Map<K, Sighting<T>>[];

  constructor(w: number, h: number, sides: number, private readonly copy: (value: T) => T) {
    this.fog = new FogOfWar(w, h, sides);
    this.history = Array.from({ length: sides + 1 }, () => new Map());
  }

  /** Read detected entities only. An explicit undefined reports a witnessed removal.
   * Advance the version whenever area visibility, detection or observed data changes. */
  update(vision: Pick<SideVision<K>, 'visible' | 'detected'>, version: number,
    read: (key: K, side: number) => T | undefined): boolean {
    if (!Number.isFinite(version)) throw new RangeError('version must be finite');
    if (vision.detected.length !== this.history.length) throw new RangeError('detected must match the side count');
    if (version === this.fog.version) return false;
    // Capture before committing either layer so a failed game callback can retry this version.
    const captures = this.history.map((_, s) => {
      const values = new Map<K, T | undefined>();
      if (s) for (const key of vision.detected[s]) {
        const value = read(key, s);
        values.set(key, value === undefined ? undefined : this.copy(value));
      }
      return values;
    });
    this.fog.update(vision.visible, version);
    for (let s = 1; s <= this.fog.sides; s++) {
      const records = this.history[s];
      for (const [key, entry] of records) {
        if (entry.current && !vision.detected[s].has(key)) records.set(key, { ...entry, current: false });
      }
      for (const [key, value] of captures[s]) {
        if (value === undefined) records.delete(key);
        else records.set(key, { value, version, current: true });
      }
    }
    return true;
  }

  get(key: K): Sighting<T> | undefined { return this.history[this.fog.side].get(key); }

  reset(): void {
    this.fog.reset();
    for (const records of this.history) records.clear();
  }
}
