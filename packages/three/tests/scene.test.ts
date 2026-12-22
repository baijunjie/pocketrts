import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import { EffectPool, outlineMaterial, portraitCamera, staticBatches } from '../src/scene.js';

it('groups repeated props, snapshots reused transforms and frees only instance resources', () => {
  const geometry = new THREE.BoxGeometry(2, 2, 2);
  const material = new THREE.MeshBasicMaterial();
  const matrix = new THREE.Matrix4();
  function* props() {
    yield { geometry, material, matrix };
    yield { geometry, material, matrix: matrix.makeTranslation(10, 0, 0) };
    yield { geometry, material: material.clone(), matrix };
  }
  const batches = staticBatches(props());
  const [first, other] = batches.group.children as THREE.InstancedMesh[];
  expect([first.count, other.count]).toEqual([2, 1]);
  expect(first.boundingBox?.min.x).toBe(-1);
  expect(first.boundingBox?.max.x).toBe(11);
  const released = vi.fn(), shared = vi.fn();
  first.addEventListener('dispose', released);
  geometry.addEventListener('dispose', shared);
  material.addEventListener('dispose', shared);
  batches.dispose();
  batches.dispose();
  expect(released).toHaveBeenCalledTimes(1);
  expect(shared).not.toHaveBeenCalled();
  expect(batches.group.children).toHaveLength(0);
});

it('frames wide and tall portraits from above and in front without cropping', () => {
  const sphere = new THREE.Sphere(new THREE.Vector3(10, -2, 1), 3);
  for (const aspect of [0.5, 2]) {
    for (const direction of [new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)]) {
      const camera = portraitCamera(sphere, direction, aspect);
      expect(sphere.center.clone().project(camera).length()).toBeCloseTo(0);
      expect(camera.right / camera.top).toBe(aspect);
      expect(Math.min(camera.right, camera.top)).toBe(3);
    }
  }
  expect(() => portraitCamera(sphere, new THREE.Vector3(), 1)).toThrow(RangeError);
});

it('uses a back-face shell with per-material width', () => {
  const outline = outlineMaterial('red', 0.2);
  const shader = { vertexShader: '#include <begin_vertex>', uniforms: {} };
  outline.onBeforeCompile(shader as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  expect(shader.uniforms).toEqual({ uOutlineWidth: { value: 0.2 } });
  expect(shader.vertexShader).toContain('normal * uOutlineWidth');
  expect(outline.side).toBe(THREE.BackSide);
  expect(() => outlineMaterial(0, 0)).toThrow(RangeError);
});

it('drops overflow, detaches expired effects and releases both idle and active nodes exactly once', () => {
  const pool = new EffectPool(2, () => new THREE.Group());
  const first = pool.spawn(0, 100)!;
  pool.spawn(20, 200);
  expect(pool.spawn(40, 100)).toBeUndefined();
  pool.update(50, (node, age) => { node.scale.setScalar(age); });
  expect(first.scale.x).toBe(0.5);
  pool.update(100, () => {});
  expect(first.parent).toBeNull();
  expect(pool.spawn(100, 200)).toBe(first);
  pool.update(220, () => {});
  const release = vi.fn();
  pool.dispose(release);
  expect(release).toHaveBeenCalledTimes(2);
  expect(pool.group.children).toHaveLength(0);
});

it('rejects a nonfinite portrait center before constructing a camera', () => {
  const bounds = new THREE.Sphere(new THREE.Vector3(NaN, 0, 0), 1);
  expect(() => portraitCamera(bounds, new THREE.Vector3(1, 0, 0), 1)).toThrow(RangeError);
});

it('reclaims before callbacks, defers new spawns and stops on disposal', () => {
  const pool = new EffectPool(2, () => new THREE.Group());
  const short = pool.spawn(0, 10)!;
  const long = pool.spawn(0, 100)!;
  const animated: THREE.Group[] = [];
  pool.update(10, node => {
    animated.push(node);
    expect(short.parent).toBeNull();
    expect(pool.spawn(10, 20)).toBe(short);
  });
  expect(animated).toEqual([long]);
  const released = vi.fn(), stop = vi.fn(() => pool.dispose(released));
  pool.update(15, stop);
  expect(stop).toHaveBeenCalledTimes(1);
  expect(released).toHaveBeenCalledTimes(2);
});
