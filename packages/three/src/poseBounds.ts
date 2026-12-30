import type { Frustum } from 'three';
import type { BakedModel } from './bake.js';
import type { UnitDraw } from './batch.js';
import { QUANT_MAX } from './pack.js';

// Leave room for float32 matrix interpolation, placement and dot products at the scale of their operands.
const ROUNDING = 32 * 2 ** -23;

/** One immutable model, shared by its packed and plain batches at every detail level. */
export class PoseBounds {
  private readonly extent: Float64Array;
  private readonly radii: Float64Array;

  constructor(private readonly model: BakedModel) {
    const { width, height } = model.bones.image;
    const extent = this.extent = new Float64Array(width / 4 * 3);
    this.radii = new Float64Array(height).fill(-1);
    const pos = model.geometry.getAttribute('position'), bone = model.geometry.getAttribute('aBone');
    if (!pos || !bone || pos.count !== bone.count) {
      this.radii.fill(Infinity);
      return;
    }
    for (let i = 0; i < pos.count; i++) {
      const column = bone.getX(i);
      if (!Number.isInteger(column) || column < 0 || column >= width / 4) {
        this.radii.fill(Infinity);
        return;
      }
      // The named accessors decode half-float attributes.
      const j = column * 3;
      extent[j] = Math.max(extent[j], Math.abs(pos.getX(i)));
      extent[j + 1] = Math.max(extent[j + 1], Math.abs(pos.getY(i)));
      extent[j + 2] = Math.max(extent[j + 2], Math.abs(pos.getZ(i)));
    }
    // Packing rounds across the whole mesh. Even a tiny part can move by half a step before
    // its bone amplifies the error. One full step of the enclosing symmetric box covers decoding too.
    if (model.flat) {
      for (let axis = 0; axis < 3; axis++) {
        let largest = 0;
        for (let j = axis; j < extent.length; j += 3) largest = Math.max(largest, extent[j]);
        for (let j = axis; j < extent.length; j += 3) extent[j] += 2 * largest / QUANT_MAX;
      }
    }
  }

  frame(row: number): number {
    if (this.radii[row] >= 0) return this.radii[row];
    const { data, width } = this.model.bones.image;
    if (!(data instanceof Float32Array)) return Infinity;
    const e = this.extent;
    let maxSq = 0;
    for (let j = 0, k = row * width * 4; j < e.length; j += 3, k += 16) {
      // Only affine transforms preserve the instance origin as the sphere's centre of placement.
      if (data[k + 3] !== 0 || data[k + 7] !== 0 || data[k + 11] !== 0 || data[k + 15] !== 1) {
        return this.radii[row] = Infinity;
      }
      // Bound each output component independently, including shears and nonuniform bone scales.
      let sq = 0;
      for (let a = k; a < k + 3; a++) {
        const v = Math.abs(data[a]) * e[j] + Math.abs(data[a + 4]) * e[j + 1]
          + Math.abs(data[a + 8]) * e[j + 2] + Math.abs(data[a + 12]);
        sq += v * v;
      }
      maxSq = Math.max(maxSq, sq);
    }
    return this.radii[row] = Number.isFinite(maxSq) ? Math.sqrt(maxSq) * (1 + ROUNDING) : Infinity;
  }
}

/**
 * Conservative test against a normalized frustum in batch mesh space. Keeps transitions and
 * two-bone skinning. Use a widened frustum if projection precision is limited.
 * Skip the test for custom vertex motion or passes needing offscreen casters.
 */
export function unitInFrustum(model: BakedModel, draw: UnitDraw, frustum: Frustum): boolean {
  if ((draw.blend ?? 0) !== 0 || model.influences !== 1) return true;
  const x = Math.fround(draw.x), y = Math.fround(draw.y), z = Math.fround(draw.z);
  let outside = 0;
  for (let i = 0; i < 6; i++) {
    const plane = frustum.planes[i], n = plane.normal;
    const distance = n.x * x + n.y * y + n.z * z + plane.constant;
    if (-distance > outside) outside = -distance;
  }
  if (outside === 0) return true;
  const radius = model.poseRadius(draw.row) * Math.abs(Math.fround(draw.scale ?? 1));
  const margin = ROUNDING * (Math.abs(x) + Math.abs(y) + Math.abs(z));
  return !(outside > radius + margin);
}
