import * as THREE from 'three';

export interface StaticInstance {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
  /** Relative to the returned group. Use positive scales as required by InstancedMesh. */
  matrix: THREE.Matrix4;
}

/** Group repeated rigid props by geometry and material identity. Create one group per culling region. */
export function staticBatches(items: Iterable<StaticInstance>): { group: THREE.Group; dispose(): void } {
  const byGeometry = new Map<THREE.BufferGeometry, Map<THREE.Material, THREE.Matrix4[]>>();
  for (const { geometry, material, matrix } of items) {
    let batches = byGeometry.get(geometry);
    if (!batches) byGeometry.set(geometry, batches = new Map());
    let transforms = batches.get(material);
    if (!transforms) batches.set(material, transforms = []);
    transforms.push(matrix.clone());
  }
  const group = new THREE.Group();
  const owned: THREE.InstancedMesh[] = [];
  for (const [geometry, batches] of byGeometry) {
    for (const [material, transforms] of batches) {
      const mesh = new THREE.InstancedMesh(geometry, material, transforms.length);
      transforms.forEach((matrix, index) => mesh.setMatrixAt(index, matrix));
      mesh.instanceMatrix.needsUpdate = true;
      mesh.computeBoundingBox();
      mesh.computeBoundingSphere();
      owned.push(mesh);
      group.add(mesh);
    }
  }
  return {
    group,
    dispose() {
      group.removeFromParent();
      for (const mesh of owned) {
        mesh.removeFromParent();
        mesh.dispose();
      }
      owned.length = 0;
    },
  };
}

/**
 * Draw a second shell around an opaque, closed mesh with smooth unit normals, including static instances.
 * Width is in local geometry units. Use the same transforms for both draws and allow for expansion when culling.
 */
export function outlineMaterial(color: THREE.ColorRepresentation, width: number): THREE.MeshBasicMaterial {
  if (!(width > 0 && Number.isFinite(width))) throw new RangeError('width must be positive and finite');
  const material = new THREE.MeshBasicMaterial({ color, side: THREE.BackSide, toneMapped: false });
  material.customProgramCacheKey = () => 'pocketrts-outline';
  material.onBeforeCompile = shader => {
    const chunk = '#include <begin_vertex>';
    if (!shader.vertexShader.includes(chunk)) throw new Error('Outline requires the begin_vertex chunk');
    shader.uniforms.uOutlineWidth = { value: width };
    shader.vertexShader = 'uniform float uOutlineWidth;\n' +
      shader.vertexShader.replace(chunk, chunk + '\ntransformed += normal * uOutlineWidth;');
  };
  return material;
}

/**
 * Frame a world-space sphere in an unparented orthographic camera. Direction points from the center toward
 * the eye. Pass the viewport width / height and a padding factor of at least one (default 1).
 */
export function portraitCamera(
  bounds: THREE.Sphere, direction: THREE.Vector3, aspect: number, padding = 1,
): THREE.OrthographicCamera {
  if (!(bounds.radius > 0 && aspect > 0 && padding >= 1 && direction.lengthSq() > 0)
    || ![bounds.center.x, bounds.center.y, bounds.center.z, bounds.radius, aspect, padding, direction.lengthSq()].every(Number.isFinite)) {
    throw new RangeError('radius and aspect must be positive, padding at least one and direction nonzero, all including the center finite');
  }
  const r = bounds.radius, half = r * padding;
  const x = half * Math.max(1, aspect), y = half * Math.max(1, 1 / aspect);
  const camera = new THREE.OrthographicCamera(-x, x, y, -y, 0, 4 * r);
  const axis = direction.clone().normalize();
  if (Math.abs(axis.y) > 0.999) camera.up.set(0, 0, -1);
  camera.position.copy(bounds.center).addScaledVector(axis, 2 * r);
  camera.lookAt(bounds.center);
  camera.updateMatrixWorld();
  return camera;
}

interface Effect<T extends THREE.Object3D> {
  object: T;
  startMs: number;
  durationMs: number;
}

/** Bounded pool of short-lived scene nodes. Reset all per-use state when spawning. */
export class EffectPool<T extends THREE.Object3D> {
  readonly group = new THREE.Group();
  private readonly active: Effect<T>[] = [];
  private readonly free: T[] = [];

  /** The factory returns a distinct unparented object each time. */
  constructor(readonly capacity: number, private readonly create: () => T) {
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('capacity must be a positive integer');
  }

  /** Update before spawning. When full, drop the new effect and return undefined. */
  spawn(nowMs: number, durationMs: number): T | undefined {
    if (!Number.isFinite(nowMs) || !(durationMs > 0 && Number.isFinite(durationMs))) {
      throw new RangeError('nowMs must be finite and durationMs positive and finite');
    }
    if (this.active.length === this.capacity) return undefined;
    const object = this.free.pop() ?? this.create();
    this.group.add(object);
    this.active.push({ object, startMs: nowMs, durationMs });
    return object;
  }

  /**
   * Monotonic clock, normalized age in [0,1). Reclaim all expired nodes before animating survivors.
   * Spawns during animation wait until the next update. Disposal ends the pass. Do not nest updates.
   */
  update(nowMs: number, animate: (object: T, age: number) => void): void {
    if (!Number.isFinite(nowMs)) throw new RangeError('nowMs must be finite');
    let kept = 0;
    for (const effect of this.active) {
      if (nowMs - effect.startMs < effect.durationMs) this.active[kept++] = effect;
      else {
        effect.object.removeFromParent();
        this.free.push(effect.object);
      }
    }
    this.active.length = kept;
    for (let i = 0; i < kept; i++) {
      const effect = this.active[i];
      animate(effect.object, Math.max(0, (nowMs - effect.startMs) / effect.durationMs));
      if (this.active[i] !== effect) break;
    }
  }

  /** Release both idle and live objects. The caller owns geometry, textures and materials. */
  dispose(release: (object: T) => void): void {
    this.group.removeFromParent();
    for (const { object } of this.active) {
      object.removeFromParent();
      this.free.push(object);
    }
    this.active.length = 0;
    for (const object of this.free) release(object);
    this.free.length = 0;
  }
}

export { ScreenOutline, checkOutlineSupport, type ScreenOutlineOptions, type OutlineIssue } from './screenOutline.js';
