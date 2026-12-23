import * as THREE from 'three';
import { expect, it, vi } from 'vitest';
import * as scene from '@pocketrts/three/scene';
import * as core from '@pocketrts/three/scene/core';
import { SceneKit } from '@pocketrts/three/scene/kit';
import { blockFigure } from './fixtures.js';

const draw = { x: 0, y: 0, z: 0, row: 0, yaw: 0 };
const camera = new THREE.OrthographicCamera(-5, 5, 5, -5, 0.1, 20);
camera.position.set(0, 1, 10);
camera.updateMatrixWorld();
const ray = new THREE.Ray(camera.position, new THREE.Vector3(0, 0, -1));

function setup() {
  const { baker } = blockFigure();
  baker.clip('idle', 1, () => {});
  const model = baker.build();
  const kit = new SceneKit<number>();
  const batches = kit.addModel(model, () => new THREE.MeshBasicMaterial(), {
    radius: 2, pickRadius: 0.6, thresholdsPx: [40, 20],
  });
  return { kit, model, batches };
}

it('retains the original scene helpers at the Core entry point', () => {
  expect(core.staticBatches).toBe(scene.staticBatches);
});

it('tracks projected detail by ID, clamps overrides and hides newly vacant batches', () => {
  const { kit, model, batches } = setup();
  // The two-unit model spans one fifth of the viewport. At exactly 40 px either prior level should hold.
  kit.begin(camera, 150);
  expect(kit.add(1, model, draw)).toBe(1);
  kit.end();
  expect(batches.at(1).mesh.visible).toBe(true);
  kit.begin(camera, 200);
  expect(kit.add(2, model, draw)).toBe(0);
  expect(kit.add(1, model, draw)).toBe(1);
  kit.end();
  kit.begin(camera, 50);
  expect(kit.add(1, model, draw)).toBe(2);
  expect(kit.add(2, model, draw, 0)).toBe(0);
  expect(kit.add(3, model, draw, 99)).toBe(2);
  kit.end();
  expect(batches.batches.map(b => b.count)).toEqual([1, 0, 2]);
  expect(batches.at(1).mesh.visible).toBe(false);
  kit.dispose();
  model.dispose();
});

it('picks the nearest current body, snapshots a reused draw and drops culled or absent IDs', () => {
  const { kit, model, batches } = setup();
  const pose = { ...draw };
  kit.begin(camera, 500);
  kit.add(1, model, pose);
  pose.z = 4;
  kit.add(0, model, pose);
  pose.x = 20;
  expect(kit.add(2, model, pose)).toBeUndefined();
  kit.end();
  expect(batches.at(0).count).toBe(2);
  expect(kit.pick(ray)).toBe(0);
  kit.begin(camera, 500);
  expect(kit.pick(ray)).toBeUndefined();
  kit.add(0, model, pose);
  kit.add(1, model, draw);
  kit.end();
  expect(kit.pick(ray)).toBe(1);
  expect(kit.pick(new THREE.Ray(new THREE.Vector3(20, 1, 10), ray.direction))).toBeUndefined();
  kit.begin(camera, 500);
  kit.end();
  expect(kit.pick(ray)).toBeUndefined();
  expect(batches.at(0).mesh.visible).toBe(false);
  kit.dispose();
  model.dispose();
});

it('detaches both kinds of batches exactly once and leaves reusable assets with the caller', () => {
  const { kit, model, batches } = setup();
  const parent = new THREE.Scene();
  parent.add(kit.group);
  const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
  const props = kit.addStatic([{ geometry, material, matrix: new THREE.Matrix4() }]);
  const released = vi.fn(), shared = vi.fn();
  (props.children[0] as THREE.InstancedMesh).addEventListener('dispose', released);
  for (const batch of batches.batches) batch.mesh.material.addEventListener('dispose', released);
  geometry.addEventListener('dispose', shared);
  material.addEventListener('dispose', shared);
  model.bones.addEventListener('dispose', shared);
  kit.begin(camera, 500);
  kit.add(9, model, draw);
  kit.end();
  expect(kit.pick(ray)).toBe(9);
  kit.dispose();
  kit.dispose();
  expect(parent.children).toHaveLength(0);
  expect(kit.group.children).toHaveLength(0);
  expect(kit.pick(ray)).toBeUndefined();
  expect(released).toHaveBeenCalledTimes(1 + model.levels);
  expect(shared).not.toHaveBeenCalled();
  expect(() => kit.begin(camera, 500)).toThrow();
  geometry.dispose();
  material.dispose();
  model.dispose();
});

it('rejects invalid dimensions and frame ordering', () => {
  const { kit, model } = setup();
  expect(() => kit.add(1, model, draw)).toThrow();
  expect(() => kit.begin(camera, 0)).toThrow(RangeError);
  kit.begin(camera, 100);
  expect(() => kit.begin(camera, 100)).toThrow();
  expect(() => kit.add(1, model, { ...draw, scale: NaN })).toThrow(RangeError);
  kit.add(1, model, draw);
  expect(() => kit.add(1, model, draw)).toThrow();
  kit.end();
  expect(() => kit.end()).toThrow();
  kit.dispose();
  model.dispose();
});

it('uses scaled body spheres independently of the larger culling bounds', () => {
  const { kit, model } = setup();
  const grazing = new THREE.Ray(new THREE.Vector3(1, 2, 10), ray.direction);
  kit.begin(camera, 150);
  kit.add(3, model, draw);
  kit.end();
  expect(kit.pick(grazing)).toBeUndefined();
  kit.begin(camera, 150);
  expect(kit.add(3, model, { ...draw, scale: 2 })).toBe(0);
  kit.end();
  expect(kit.pick(grazing)).toBe(3);
  kit.dispose();
  model.dispose();
});

it('validates the model bounds and detail thresholds before taking materials', () => {
  const { kit, model } = setup();
  const other = new SceneKit<number>();
  const make = vi.fn(() => new THREE.MeshBasicMaterial());
  for (const options of [
    { radius: 0 }, { radius: Infinity }, { radius: 1, pickRadius: 2 },
    { radius: 1, thresholdsPx: [20, 40] }, { radius: 1, thresholdsPx: [NaN] },
  ]) {
    expect(() => other.addModel(model, make, options)).toThrow(RangeError);
  }
  expect(make).not.toHaveBeenCalled();
  other.dispose();
  kit.dispose();
  model.dispose();
});

it('uploads direct batch writes without creating pick targets or retaining a previous ID', () => {
  const { kit, model, batches } = setup();
  kit.begin(camera, 500);
  kit.add(1, model, draw);
  kit.end();
  expect(kit.pick(ray)).toBe(1);

  kit.begin(camera, 500);
  batches.at(1).add(draw);
  kit.end();
  expect(batches.at(1).mesh.visible).toBe(true);
  expect(batches.at(1).count).toBe(1);
  expect(kit.pick(ray)).toBeUndefined();

  kit.begin(camera, 500);
  kit.end();
  expect(batches.at(1).mesh.visible).toBe(false);
  kit.dispose();
  model.dispose();
});
