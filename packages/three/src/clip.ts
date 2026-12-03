/** A recorded animation in a baked model's bone texture. */
export interface Clip {
  /** Bone-texture row of the clip's first frame */
  start: number;
  /**
   * Number of frame steps. The texture holds n + 1 rows for the clip: row start + n is the pose at the clip's end
   * (equal to the first frame for a looping motion), so interpolating between frames never reads past the clip
   */
  n: number;
  /** Duration in seconds */
  seconds: number;
}

/**
 * The bone-texture row (with a fraction, interpolated by the shader) for a clip at a phase in [0, 1]: 0 is the first
 * frame, 1 the last. Phases outside the range are clamped, so a one-shot clip holds its end pose.
 */
export function clipRow(clip: Clip, phase: number): number {
  const p = phase <= 0 ? 0 : phase >= 1 ? 1 : phase;
  return clip.start + p * clip.n;
}

/** The phase in [0, 1) of a looping clip after `seconds` of playback (negative times wrap around too). */
export function loopPhase(clip: Clip, seconds: number): number {
  if (!(clip.seconds > 0)) return 0;
  const p = seconds / clip.seconds;
  return p - Math.floor(p);
}

const NEVER = -1e300;

/**
 * Smooth changes of clip, per instance slot: when a slot's clip changes, the last pose drawn under the old clip is
 * frozen and faded out over a given time, so the pose does not jump. The results go into a batch's `prevRow` and
 * `blend`. Slots are any small non-negative integers (unit slots, for example); storage grows as needed.
 *
 * Time is whatever clock drives the animation (simulation seconds keep transitions paused with the game). A slot not
 * updated for longer than `stale` seconds (off screen, hidden) starts its next clip without a transition, rather than
 * fading from a pose that is long gone.
 */
export class ClipTransitions {
  /** The frozen row of the previous clip, from the latest update() */
  prevRow = 0;
  /** Its weight in [0, 1] from the latest update(), eased; 0 means no transition */
  weight = 0;
  /** Seconds without an update after which a slot's next clip starts without a transition */
  readonly stale: number;

  private cur = new Int32Array(0);
  private lastRow = new Float32Array(0);
  private lastT = new Float64Array(0);
  private from = new Float32Array(0);
  private t0 = new Float64Array(0);
  private len = new Float32Array(0);

  constructor(options: { capacity?: number; stale?: number } = {}) {
    this.stale = options.stale ?? 1;
    this.grow(Math.max(1, options.capacity ?? 64));
  }

  private grow(cap: number): void {
    const ext = <T extends Int32Array | Float32Array | Float64Array>(a: T, make: (n: number) => T, fill: number): T => {
      const b = make(cap);
      b.fill(fill);
      b.set(a);
      return b;
    };
    this.cur = ext(this.cur, k => new Int32Array(k), -1);
    this.lastRow = ext(this.lastRow, k => new Float32Array(k), 0);
    this.lastT = ext(this.lastT, k => new Float64Array(k), NEVER);
    this.from = ext(this.from, k => new Float32Array(k), 0);
    this.t0 = ext(this.t0, k => new Float64Array(k), 0);
    this.len = ext(this.len, k => new Float32Array(k), 0);
  }

  /** Forgets a slot's history (a new unit took the slot): its next clip starts without a transition. */
  reset(slot: number): void {
    if (slot >= this.cur.length) return;
    this.cur[slot] = -1;
    this.lastT[slot] = NEVER;
    this.len[slot] = 0;
  }

  /**
   * Records the clip and row drawn for a slot at `time` and computes the transition into `prevRow` and `weight`.
   * @param blendSeconds how long to fade out the previous clip when the clip changes here
   * @param restart treat this update as a change of clip even if the clip is the same (an attack started again)
   */
  update(slot: number, clip: Clip, row: number, time: number, blendSeconds: number, restart = false): void {
    if (slot >= this.cur.length) {
      let cap = this.cur.length;
      while (cap <= slot) cap *= 2;
      this.grow(cap);
    }
    const fresh = time - this.lastT[slot] > this.stale;
    this.lastT[slot] = time;
    if (this.cur[slot] !== clip.start || restart) {
      if (this.cur[slot] >= 0 && !fresh && blendSeconds > 0) {
        this.from[slot] = this.lastRow[slot];
        this.t0[slot] = time;
        this.len[slot] = blendSeconds;
      } else this.len[slot] = 0;
      this.cur[slot] = clip.start;
    }
    const len = this.len[slot];
    const w = len > 0 ? 1 - (time - this.t0[slot]) / len : 0;
    this.prevRow = this.from[slot];
    this.weight = w > 0 ? (w >= 1 ? 1 : w * w * (3 - 2 * w)) : 0;
    // The pose mostly on screen: a change of clip in the middle of a transition fades from what was visible
    this.lastRow[slot] = this.weight > 0.5 ? this.from[slot] : row;
  }
}
