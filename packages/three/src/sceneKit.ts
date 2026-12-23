import { ScreenOutline, checkOutlineSupport, type ScreenOutlineOptions, type OutlineIssue } from './screenOutline.js';
import * as THREE from 'three';
import type { BakedModel } from './bake.js';
import { type UnitBatchOptions, type UnitDraw, UnitLodBatches } from './batch.js';
import { lodLevel, screenHeight } from './lod.js';
import { type StaticInstance, staticBatches } from './scene.js';

export interface SceneModelOptions extends Omit<UnitBatchOptions, 'level'> {
  /** In model units, around (0, model.height / 2, 0). Cover all animated poses. */
  radius: number;
  /** Body sphere for picking, with the same center. Defaults to radius. */
  pickRadius?: number;
  /** Decreasing projected heights for automatic detail. Defaults to [] (full detail). */
  thresholdsPx?: readonly number[];
}

interface Layer {
  batches: UnitLodBatches;
  radius: number;
  pickRadius: number;
  thresholds: readonly number[];
}

interface VisibleUnit {
  model: BakedModel;
  sphere: THREE.Sphere;
  level: number;
  seen: boolean;
}

/**
 * Static scenery and per-frame animated units. Attach group at the world origin without rotation or scaling.
 * Supply stable, unique unit IDs. The application owns shared assets, the camera and the renderer.
 */
export class SceneKit<Id> {
  private outline?: { renderer: THREE.WebGLRenderer; pass: ScreenOutline };
  readonly group = new THREE.Group();
  private readonly scenery: ReturnType<typeof staticBatches>[] = [];
  private readonly layers = new Map<BakedModel, Layer>();
  private readonly visible = new Map<Id, VisibleUnit>();
  private readonly frustum = new THREE.Frustum();
  private readonly projection = new THREE.Matrix4();
  private readonly bounds = new THREE.Sphere();
  private readonly hit = new THREE.Vector3();
  private camera?: THREE.Camera;
  private viewportPx = 0;
  private disposed = false;

  private requireIdle(): void {
    if (this.disposed) throw new Error('SceneKit has been disposed');
    if (this.camera) throw new Error('End the current frame first');
  }

  /** One call per culling region. Geometry and materials remain caller-owned. */
  addStatic(items: Iterable<StaticInstance>): THREE.Group {
    this.requireIdle();
    const props = staticBatches(items);
    this.scenery.push(props);
    this.group.add(props.group);
    return props.group;
  }

  /** Configure canvas outlines between frames. Omit options to disable. A failed probe leaves direct rendering active. */
  setOutline(renderer: THREE.WebGLRenderer, options?: ScreenOutlineOptions): OutlineIssue | undefined {
    this.requireIdle();
    const issue = options && checkOutlineSupport(renderer);
    const pass = options && !issue ? new ScreenOutline(options) : undefined;
    this.outline?.pass.dispose();
    this.outline = pass && { renderer, pass };
    return issue;
  }

  /** Draw a finished frame. Without an outline configured for this renderer, draw the scene directly. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, samples = 4): void {
    this.requireIdle();
    if (this.outline?.renderer === renderer) this.outline.pass.render(renderer, scene, camera, samples);
    else renderer.render(scene, camera);
  }

  /** Register once per model. Each level takes ownership of a fresh material. */
  addModel(model: BakedModel, material: (level: number) => THREE.Material, options: SceneModelOptions): UnitLodBatches {
    this.requireIdle();
    if (this.layers.has(model)) throw new Error('Model already registered');
    const { radius, pickRadius = radius, thresholdsPx = [], ...batchOptions } = options;
    if (!(Number.isFinite(radius) && radius > 0 && pickRadius > 0 && pickRadius <= radius)) {
      throw new RangeError('radius must be positive and finite and pickRadius in (0, radius]');
    }
    if (thresholdsPx.some((v, i) => !(v > 0 && v < (i ? thresholdsPx[i - 1] : Infinity)))) {
      throw new RangeError('thresholdsPx must contain decreasing, finite positive heights');
    }
    const batches = new UnitLodBatches(model, material, batchOptions);
    this.layers.set(model, { batches, radius, pickRadius, thresholds: [...thresholdsPx] });
    this.group.add(batches.group);
    return batches;
  }

  /** Use a WebGL camera with current matrices and the viewport height in pixels. */
  begin(camera: THREE.Camera, viewportPx: number): void {
    this.requireIdle();
    if (!(viewportPx > 0 && Number.isFinite(viewportPx))) throw new RangeError('viewportPx must be positive and finite');
    this.camera = camera;
    this.viewportPx = viewportPx;
    this.frustum.setFromProjectionMatrix(this.projection.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const { batches } of this.layers.values()) batches.begin();
    for (const unit of this.visible.values()) unit.seen = false;
  }

  /** Returns the submitted detail level or undefined if culled. Omit level for automatic detail. */
  add(id: Id, model: BakedModel, draw: UnitDraw, level?: number): number | undefined {
    if (!this.camera) throw new Error('Call begin before adding units');
    const layer = this.layers.get(model);
    if (!layer) throw new Error('Register the model with addModel first');
    const scale = draw.scale ?? 1;
    if (!(scale > 0 && Number.isFinite(scale))) throw new RangeError('scale must be positive and finite');
    const height = model.height * scale;
    this.bounds.center.set(draw.x, draw.y + height / 2, draw.z);
    this.bounds.radius = layer.radius * scale;
    if (!this.frustum.intersectsSphere(this.bounds)) return undefined;

    let unit = this.visible.get(id);
    if (unit?.seen) throw new Error('Unit ID already submitted this frame');
    if (!unit || unit.model !== model) {
      unit = { model, level: 0, sphere: new THREE.Sphere(), seen: false };
      this.visible.set(id, unit);
    }
    const batch = layer.batches.at(level ?? lodLevel(
      screenHeight(this.camera, this.viewportPx, draw.x, draw.y, draw.z, height), unit.level, layer.thresholds,
    ));
    batch.add(draw);
    unit.sphere.set(this.bounds.center, layer.pickRadius * scale);
    unit.seen = true;
    unit.level = batch.level;
    return batch.level;
  }

  /** Finish uploads and forget IDs missing from this frame, including culled units. */
  end(): void {
    if (!this.camera) throw new Error('Call begin before end');
    for (const { batches } of this.layers.values()) batches.end();
    for (const [id, unit] of this.visible) if (!unit.seen) this.visible.delete(id);
    this.camera = undefined;
  }

  /** Nearest body sphere on a normalized world ray. No hits mid-frame or after disposal. */
  pick(ray: THREE.Ray): Id | undefined {
    if (this.camera) return undefined;
    let nearest = Infinity, result: Id | undefined;
    for (const [id, unit] of this.visible) {
      if (!ray.intersectSphere(unit.sphere, this.hit)) continue;
      const distance = ray.origin.distanceToSquared(this.hit);
      if (distance < nearest) {
        nearest = distance;
        result = id;
      }
    }
    return result;
  }

  /** Detach and free owned batches. Models and static assets may still be shared by other scenes. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.camera = undefined;
    this.visible.clear();
    this.outline?.pass.dispose();
    this.outline = undefined;
    this.group.removeFromParent();
    for (const props of this.scenery) props.dispose();
    this.scenery.length = 0;
    for (const { batches } of this.layers.values()) batches.dispose();
    this.layers.clear();
  }
}
