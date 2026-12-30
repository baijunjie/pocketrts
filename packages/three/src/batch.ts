/**
 * Instanced drawing of a baked model: one mesh per model and level of detail, one instance per unit, all teams in
 * one batch (the team color is per instance). The instance data is rewritten every frame between begin() and end().
 */
import * as THREE from 'three';
import type { BakedModel } from './bake.js';
import { unitInFrustum } from './poseBounds.js';
import { patchUnitMaterial, unitShadowMaterials } from './shader.js';

/** One unit to draw. Reuse one object for every add() call rather than allocating per unit. */
export interface UnitDraw {
  /** Position in the batch mesh's space (world space for a mesh left at the origin) */
  x: number;
  y: number;
  z: number;
  /** Radians, turning the model's +X front toward +Z */
  yaw: number;
  /** Bone-texture row, fractional (see clipRow) */
  row: number;
  /** The previous clip's frozen row and its weight in [0, 1] while fading it out (see ClipTransitions); default none */
  prevRow?: number;
  blend?: number;
  /** Uniform scale; default 1 */
  scale?: number;
  /** Team color, linear rgb (a THREE.Color works); multiplies the model's team-colored vertices. Default white */
  tint?: { r: number; g: number; b: number };
  /** Four values for the caller's own shader code (`aCustom` in the vertex shader, `vUnitCustom` after); default zeros */
  custom?: ArrayLike<number>;
}

export interface UnitBatchOptions {
  /** Level of detail drawn (0 = full); clamped to the model's coarsest level */
  level?: number;
  /** Use the compact vertex format when the model allows it (BakedModel.packed); default true */
  pack?: boolean;
  /** Initial instance capacity; default 64. The batch grows as needed */
  capacity?: number;
  /** Default true */
  castShadow?: boolean;
  /** Default true */
  receiveShadow?: boolean;
}

// Interleaved per-instance layout (floats): aInst 4, aAnim 4, aTint 3, aCustom 4
const STRIDE = 15;

/**
 * How many live batches draw each shared vertex or index attribute (a model's geometry and its packed form share the
 * index). GPU buffers belong to attributes, and three.js frees every attribute of a geometry when it is disposed, even
 * attributes other geometries still draw (their cached vertex array objects keep pointing at the freed buffers). So a
 * disposed batch detaches each shared attribute still drawn by another batch before disposing its geometry. Getting
 * this wrong does not show on screen: WebGL keeps a deleted buffer's data while a vertex array object holds it, so
 * other batches keep drawing (from a buffer three.js no longer tracks). Check changes here by reading, not by pixels.
 */
const users = new WeakMap<THREE.BufferAttribute | THREE.InterleavedBufferAttribute, number>();

/**
 * Clears the instance limit three.js caches on an instanced geometry. On the first bind three.js stores the instance
 * capacity of the instanced attributes in the private field `_maxInstanceCount`, only when it is unset, and clamps
 * every draw's instance count to it; after the attributes are replaced by larger ones, instances past the old
 * capacity would silently not draw. three.js deletes the field itself when a geometry is disposed. Verified for
 * three.js 0.170 to 0.187 (WebGLBindingStates.js and WebGLRenderer.js); recheck when widening the supported range.
 */
function resetInstanceLimit(geo: THREE.BufferGeometry): void {
  delete (geo as { _maxInstanceCount?: number })._maxInstanceCount;
}

export class UnitBatch {
  /** Add this to the scene that draws these units */
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.Material>;
  /** Level of detail actually drawn */
  readonly level: number;
  /** Instances added since begin() */
  count = 0;
  private cap = 0;
  private data = new Float32Array(0);
  private buffer: THREE.InstancedInterleavedBuffer | null = null;
  private readonly geo = new THREE.InstancedBufferGeometry();
  private readonly shared: string[];
  private disposed = false;

  /**
   * @param material the caller's material for this batch (a built-in mesh material: Lambert, Phong, Standard,
   *   Physical, Toon, Basic…), with the caller's own parameters, uniforms and onBeforeCompile. The batch patches it to
   *   draw the model and takes it over: give each batch its own material, and do not share one between models.
   *   Scenes that need different looks (a battlefield with fog, an offscreen portrait with its own lighting) each use
   *   their own batch and material; nothing is shared between batches but the model's read-only data.
   */
  constructor(readonly model: BakedModel, material: THREE.Material, options: UnitBatchOptions = {}) {
    this.level = Math.max(0, Math.min(model.levels - 1, options.level ?? 0));
    const packed = options.pack === false ? null : model.packed();
    const src = packed?.geometry ?? model.geometry;
    this.shared = Object.keys(src.attributes);
    for (const k of this.shared) this.geo.setAttribute(k, src.getAttribute(k));
    this.geo.setIndex(src.getIndex());
    this.geo.setDrawRange(0, model.lods[this.level]);
    this.geo.instanceCount = 0;
    patchUnitMaterial(material, model, packed);
    this.mesh = new THREE.Mesh(this.geo, material);
    const { depth, distance } = unitShadowMaterials(model, packed);
    this.mesh.customDepthMaterial = depth;
    this.mesh.customDistanceMaterial = distance;
    this.mesh.castShadow = options.castShadow ?? true;
    this.mesh.receiveShadow = options.receiveShadow ?? true;
    // Instances spread over the whole map; cull units on the CPU before adding them instead
    this.mesh.frustumCulled = false;
    // Only the shader places the units. Mesh.raycast would pick the bind pose at the origin.
    this.mesh.raycast = () => {};
    this.mesh.visible = false;
    for (const a of this.sharedAttributes()) users.set(a, (users.get(a) ?? 0) + 1);
    this.grow(Math.max(1, options.capacity ?? 64));
  }

  /** The model's attributes this batch draws, index included */
  private sharedAttributes(): (THREE.BufferAttribute | THREE.InterleavedBufferAttribute)[] {
    const list = this.shared.map(k => this.geo.getAttribute(k));
    const index = this.geo.getIndex();
    return index ? [...list, index] : list;
  }

  /** Current instance capacity */
  get capacity(): number {
    return this.cap;
  }

  private grow(cap: number): void {
    const data = new Float32Array(cap * STRIDE);
    data.set(this.data.subarray(0, Math.min(this.data.length, data.length)));
    this.data = data;
    // A buffer cannot be resized in place: three.js refuses an array of a different size for an uploaded buffer.
    // The old buffer's GPU memory is not reclaimed; capacity doubles, so the waste stays below the final size
    const buffer = new THREE.InstancedInterleavedBuffer(data, STRIDE, 1);
    buffer.setUsage(THREE.DynamicDrawUsage);
    this.geo.setAttribute('aInst', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
    this.geo.setAttribute('aAnim', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
    this.geo.setAttribute('aTint', new THREE.InterleavedBufferAttribute(buffer, 3, 8));
    this.geo.setAttribute('aCustom', new THREE.InterleavedBufferAttribute(buffer, 4, 11));
    this.buffer = buffer;
    resetInstanceLimit(this.geo);
    this.cap = cap;
  }

  /** Starts a frame: forgets the previous frame's instances. */
  begin(): void {
    this.count = 0;
  }

  /**
   * Like add(), skipping units wholly outside a normalized frustum in mesh space (returns undefined).
   * Omit the frustum to submit unconditionally, e.g. for custom deformation or offscreen shadows.
   */
  addIfVisible(draw: UnitDraw, frustum?: THREE.Frustum): number | undefined {
    if (frustum && !unitInFrustum(this.model, draw, frustum)) return undefined;
    return this.add(draw);
  }

  /** Adds one unit; returns its instance index. */
  add(d: UnitDraw): number {
    if (this.count >= this.cap) this.grow(this.cap * 2);
    const i = this.count++;
    const a = this.data, o = i * STRIDE;
    a[o] = d.x;
    a[o + 1] = d.y;
    a[o + 2] = d.z;
    a[o + 3] = d.yaw;
    a[o + 4] = d.row;
    a[o + 5] = d.prevRow ?? 0;
    a[o + 6] = d.blend ?? 0;
    a[o + 7] = d.scale ?? 1;
    const t = d.tint;
    a[o + 8] = t ? t.r : 1;
    a[o + 9] = t ? t.g : 1;
    a[o + 10] = t ? t.b : 1;
    const c = d.custom;
    a[o + 11] = c ? c[0] ?? 0 : 0;
    a[o + 12] = c ? c[1] ?? 0 : 0;
    a[o + 13] = c ? c[2] ?? 0 : 0;
    a[o + 14] = c ? c[3] ?? 0 : 0;
    return i;
  }

  /** Ends a frame: uploads the instances added since begin(); a batch with none is hidden. */
  end(): void {
    this.geo.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    const b = this.buffer!;
    b.clearUpdateRanges();
    b.addUpdateRange(0, this.count * STRIDE);
    b.needsUpdate = true;
  }

  /** Frees this batch's GPU resources and materials (the caller's material included). The model stays; dispose it separately. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const a of this.sharedAttributes()) {
      const left = (users.get(a) ?? 1) - 1;
      users.set(a, left);
      if (left > 0) {
        if (a === this.geo.getIndex()) this.geo.setIndex(null);
        else for (const k of this.shared) if (this.geo.getAttribute(k) === a) this.geo.deleteAttribute(k);
      }
    }
    this.geo.dispose();
    this.mesh.material.dispose();
    this.mesh.customDepthMaterial?.dispose();
    this.mesh.customDistanceMaterial?.dispose();
  }
}

/**
 * One batch per level of detail of a model, sharing its vertex data and bone texture. Add `group` to the scene, put
 * each unit in the batch of its level (see lodLevel), and call begin() / end() once per frame.
 */
export class UnitLodBatches {
  /** The batches, full detail first; one per level of the model */
  readonly batches: UnitBatch[] = [];
  /** Holds every level's mesh */
  readonly group = new THREE.Group();

  /**
   * @param material makes each level's material (see UnitBatch); called once per level
   */
  constructor(readonly model: BakedModel, material: (level: number) => THREE.Material, options: Omit<UnitBatchOptions, 'level'> = {}) {
    for (let k = 0; k < model.levels; k++) {
      const b = new UnitBatch(model, material(k), { ...options, level: k });
      this.batches.push(b);
      this.group.add(b.mesh);
    }
  }

  /** The batch of a level; a level past the model's coarsest gives the coarsest. */
  at(level: number): UnitBatch {
    return this.batches[Math.max(0, Math.min(Math.trunc(level) || 0, this.batches.length - 1))];
  }

  begin(): void {
    for (const b of this.batches) b.begin();
  }

  end(): void {
    for (const b of this.batches) b.end();
  }

  dispose(): void {
    this.group.removeFromParent();
    for (const b of this.batches) b.dispose();
  }
}
