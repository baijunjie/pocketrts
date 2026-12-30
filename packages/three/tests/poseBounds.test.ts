import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { type BakedModel, RigBaker, UnitBatch, type UnitDraw, UnitLodBatches, unitInFrustum } from '../src/index.js';
import { blockFigure, box } from './fixtures.js';

const view = new THREE.Frustum().setFromProjectionMatrix(new THREE.OrthographicCamera(-4, 4, 4, -4, 1, 9).projectionMatrix);
const draw: UnitDraw = { x: 0, y: 0, z: -5, row: 0, yaw: 0 };

function reach(): BakedModel {
  const b = new RigBaker(), part = new THREE.Group();
  b.root.add(part);
  b.addRigid(box(1, 1, 1, [0, 0, 0]), part);
  b.clip('reach', 1, (_, t) => part.position.x = -12 * t, 1);
  b.clip('rest', 1, () => part.position.x = 0, 1);
  return b.build();
}

describe('unitInFrustum', () => {
  it('keeps tangent spheres and rejects separated spheres on all six planes', () => {
    const model = reach(), radius = model.poseRadius(0);
    expect(radius).toBeLessThan(1);
    for (const axis of ['x', 'y', 'z'] as const) {
      for (const sign of [-1, 1]) {
        const at = (gap: number) => ({ ...draw, [axis]: draw[axis] + sign * (4 + gap) });
        expect(unitInFrustum(model, at(0), view)).toBe(true);
        expect(unitInFrustum(model, at(radius), view)).toBe(true);
        expect(unitInFrustum(model, at(radius + 0.1), view)).toBe(false);
      }
    }
    model.dispose();
  });

  it('tests a turned, scaled pose in the space of a rotated perspective camera', () => {
    const model = reach(), camera = new THREE.PerspectiveCamera(90, 1, 1, 50);
    camera.position.set(12, 0, 0);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld();
    const frustum = new THREE.Frustum().setFromProjectionMatrix(
      new THREE.Matrix4().multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse),
    );
    for (const scale of [-2, 2]) {
      // At x = 0 the view spans z = -12 to 12. The turned part reaches z = ±6.
      const pose = { ...draw, row: 1, yaw: Math.PI / 2, z: Math.sign(scale) * 30, scale };
      expect(unitInFrustum(model, pose, frustum)).toBe(true);
      expect(unitInFrustum(model, { ...pose, scale: scale / 4 }, frustum)).toBe(false);
    }
    model.dispose();
  });

  it('keeps unbounded poses and transitions even with a distant origin', () => {
    const model = reach();
    for (const row of [-1, 3.1, NaN, Infinity]) {
      expect(model.poseRadius(row)).toBe(Infinity);
      expect(unitInFrustum(model, { ...draw, x: 90, row }, view)).toBe(true);
    }
    for (const blend of [0.5, 1, -1, NaN]) {
      expect(unitInFrustum(model, { ...draw, x: 90, prevRow: 1, blend }, view)).toBe(true);
    }
    model.dispose();
  });

  it('keeps a pose without an affine bone transform, including either adjacent segment', () => {
    const model = reach();
    const data = model.bones.image.data as Float32Array;
    data[16 + 15] = 0;
    for (const row of [0.5, 1, 1.5]) {
      expect(unitInFrustum(model, { ...draw, row, x: 90 }, view)).toBe(true);
    }
    expect(unitInFrustum(model, { ...draw, x: 90 }, view)).toBe(false);
    model.dispose();
  });

  it('retains a skinned mesh pulled into view by its second bone', () => {
    const b = new RigBaker(), a = new THREE.Bone(), tip = new THREE.Bone();
    const g = box(1, 1, 1, [0, 0, 0]), n = g.getAttribute('position').count;
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(Array(n).fill([0, 1, 0, 0]).flat(), 4));
    g.setAttribute('skinWeight', new THREE.Float32BufferAttribute(Array(n).fill([0.5, 0.5, 0, 0]).flat(), 4));
    const mesh = new THREE.SkinnedMesh(g);
    b.root.add(a, tip, mesh);
    mesh.bind(new THREE.Skeleton([a, tip]));
    b.addSkinned(b.root);
    b.clip('pull', 1, () => tip.position.x = -60, 1);
    const model = b.build();
    expect(model.influences).toBe(2);
    expect(model.poseRadius(0)).toBe(Infinity);
    expect(unitInFrustum(model, { ...draw, x: 30 }, view)).toBe(true);
    model.dispose();
  });
});

describe('pose bounds', () => {
  it('rounds rows like the instance buffer and includes both ends of a linear segment', () => {
    const model = reach();
    expect(model.poseRadius(0.75)).toBeGreaterThan(12);
    expect(model.poseRadius(1.25)).toBeGreaterThan(12);
    expect(model.poseRadius(2 - 1e-8)).toBeLessThan(1);
    expect(model.poseRadius(3)).toBeLessThan(1);
    model.dispose();
  });

  it('encloses every plain and decoded vertex through rotation, translation and nonuniform scaling', () => {
    const { baker, arm } = blockFigure();
    baker.clip('turn', 1, (_, p) => {
      arm.rotation.set(-p, p * 4, p * 2);
      arm.scale.set(4, 2, 0.5);
      arm.position.set(-2 * p, 1, p);
    }, 8);
    const model = baker.build(), { data, width } = model.bones.image;
    const packed = model.packed()!, q = packed.geometry.getAttribute('aQuant');
    const pos = model.geometry.getAttribute('position'), bone = model.geometry.getAttribute('aBone');
    for (let row = 0; row <= 8; row += 0.25) {
      let farthest = 0;
      for (let i = 0; i < pos.count; i++) {
        const plain = new THREE.Vector3().fromBufferAttribute(pos, i);
        const decoded = new THREE.Vector3().fromBufferAttribute(q, i).multiply(packed.scale).add(packed.offset);
        for (const point of [plain, decoded]) {
          const at = (f: number) => point.clone().applyMatrix4(new THREE.Matrix4().fromArray(
            data as Float32Array, f * width * 4 + bone.getX(i) * 16,
          ));
          farthest = Math.max(farthest, at(Math.floor(row)).lerp(at(Math.ceil(row)), row % 1).length());
        }
      }
      expect(model.poseRadius(row)).toBeGreaterThanOrEqual(farthest);
      expect(Number.isFinite(model.poseRadius(row))).toBe(true);
    }
    model.dispose();
  });

  it('uses decoded half-float positions even when the raw bits understate the coordinate', () => {
    const model = reach(), pos = model.geometry.getAttribute('position');
    const half = new THREE.Float16BufferAttribute(new Uint16Array(pos.count * 3), 3);
    for (let i = 0; i < pos.count; i++) half.setXYZ(i, 60000, pos.getY(i) + 0.5, pos.getZ(i) + 0.5);
    model.geometry.setAttribute('position', half);
    expect(half.getX(0)).toBe(60000);
    expect(unitInFrustum(model, { ...draw, x: -60000 }, view)).toBe(true);
    model.dispose();
  });

  it('covers mesh-wide quantization error before a small part is magnified', () => {
    const b = new RigBaker(), tiny = new THREE.Group(), large = new THREE.Group();
    b.root.add(tiny, large);
    b.addRigid(box(1, 1, 1, [0.5, 0, 0]), tiny);
    b.addRigid(box(100000, 1, 1, [50000, 0, 0]), large);
    b.clip('resize', 1, () => {
      tiny.scale.x = 100;
      large.scale.x = 0.00001;
    }, 1);
    const model = b.build(), packed = model.packed()!;
    // x = 1 rounds up to one packed step, then stretches past x = 150.
    const end = 100 * packed.scale.x;
    expect(end).toBeGreaterThan(150);
    expect(model.poseRadius(0)).toBeGreaterThanOrEqual(end);
    expect(unitInFrustum(model, { ...draw, x: -end }, view)).toBe(true);
    model.dispose();
  });

  it('shares lazy bounds across levels, releases them on model disposal and skips inside centres', () => {
    const { baker, arm } = blockFigure();
    baker.clip('turn', 1, (_, p) => arm.rotation.y = p, 1);
    const model = baker.build(), lods = new UnitLodBatches(model, () => new THREE.MeshBasicMaterial());
    const scan = vi.spyOn(model.geometry.getAttribute('aBone'), 'getX');
    lods.begin();
    lods.at(0).addIfVisible(draw, view);
    expect(scan).not.toHaveBeenCalled();
    const distant = { ...draw, x: 80 };
    lods.at(0).addIfVisible(distant, view);
    expect(scan).toHaveBeenCalled();
    scan.mockClear();
    lods.at(1).addIfVisible(distant, view);
    lods.end();
    lods.dispose();
    model.poseRadius(1);
    expect(scan).not.toHaveBeenCalled();
    model.dispose();
    model.poseRadius(0);
    expect(scan).toHaveBeenCalled();
    model.dispose();
  });
});

it.each([true, false])('filters only requested submissions, preserving order and instance indices (pack %s)', pack => {
  const model = reach(), batch = new UnitBatch(model, new THREE.MeshBasicMaterial(), { pack, capacity: 1 });
  const outside = { ...draw, x: 12 };
  batch.begin();
  expect(batch.addIfVisible(outside, view)).toBeUndefined();
  expect(batch.addIfVisible({ ...outside, row: 0.75 }, view)).toBe(0);
  expect(batch.addIfVisible({ ...outside, row: 2 }, view)).toBeUndefined();
  expect(batch.capacity).toBe(1);
  expect(batch.addIfVisible({ ...outside, x: 40 })).toBe(1);
  expect(batch.add({ ...outside, x: 41 })).toBe(2);
  batch.end();
  const geo = batch.mesh.geometry;
  expect(geo.instanceCount).toBe(3);
  expect([0, 1, 2].map(i => geo.getAttribute('aInst').getX(i))).toEqual([12, 40, 41]);
  batch.begin();
  batch.addIfVisible(outside, view);
  batch.end();
  expect(batch.mesh.visible).toBe(false);
  batch.dispose();
  model.dispose();
});
