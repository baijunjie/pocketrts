import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { RigBaker, UnitBatch, UnitLodBatches } from '../src/index.js';
import { blockFigure } from './fixtures.js';

function figure(): ReturnType<RigBaker['build']> {
  const { baker, arm } = blockFigure();
  baker.clip('swing', 1, (_t, p) => arm.rotation.set(0, 0, p));
  return baker.build();
}

function lib(name: string): { vertexShader: string; fragmentShader: string } {
  const s = (THREE.ShaderLib as Record<string, { vertexShader: string; fragmentShader: string }>)[name];
  if (!s) throw new Error(`no ShaderLib.${name}`);
  return s;
}

/** Runs a material's onBeforeCompile on three.js's own shader source, as the renderer would. */
function compile(m: THREE.Material, libName: string): { vertexShader: string; fragmentShader: string; uniforms: Record<string, THREE.IUniform> } {
  const { vertexShader, fragmentShader } = lib(libName);
  const shader = { vertexShader, fragmentShader, uniforms: {} as Record<string, THREE.IUniform> };
  m.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer);
  return shader;
}

describe('UnitBatch instances', () => {
  it.each([true, false])('leaves picking to the game (pack %s)', pack => {
    const b = new UnitBatch(figure(), new THREE.MeshLambertMaterial(), { pack });
    b.begin();
    b.add({ x: 50, y: 0, z: 50, yaw: 0, row: 0 });
    b.end();
    for (const x of [0.2, 50.2]) {
      const ray = new THREE.Raycaster(new THREE.Vector3(x, 10, x), new THREE.Vector3(0, -1, 0));
      expect(ray.intersectObject(b.mesh)).toHaveLength(0);
    }
    b.dispose();
  });

  it('writes interleaved instances, grows without losing them and clears three.js’s cached instance limit', () => {
    const model = figure();
    const b = new UnitBatch(model, new THREE.MeshLambertMaterial(), { capacity: 2 });
    const geo = b.mesh.geometry as THREE.InstancedBufferGeometry & { _maxInstanceCount?: number };
    b.begin();
    const tint = new THREE.Color(1, 0, 0);
    for (let i = 0; i < 2; i++) b.add({ x: i, y: 0, z: 0, yaw: 0, row: 1, tint });
    // What three.js stores on the first bind
    geo._maxInstanceCount = 2;
    for (let i = 2; i < 5; i++) b.add({ x: i, y: 0, z: 0, yaw: 0.5, row: 2, scale: 2, custom: [1, 2, 3, 4] });
    b.end();
    expect(b.capacity).toBe(8);
    expect(geo._maxInstanceCount).toBeUndefined();
    expect(geo.instanceCount).toBe(5);
    expect(b.mesh.visible).toBe(true);
    const inst = geo.getAttribute('aInst') as THREE.InterleavedBufferAttribute;
    const anim = geo.getAttribute('aAnim') as THREE.InterleavedBufferAttribute;
    const tintA = geo.getAttribute('aTint') as THREE.InterleavedBufferAttribute;
    const custom = geo.getAttribute('aCustom') as THREE.InterleavedBufferAttribute;
    expect([0, 1, 2, 3, 4].map(i => inst.getX(i))).toEqual([0, 1, 2, 3, 4]);
    expect([tintA.getX(0), tintA.getY(0), tintA.getZ(0)]).toEqual([1, 0, 0]);
    expect([tintA.getX(4), tintA.getY(4), tintA.getZ(4)]).toEqual([1, 1, 1]);
    expect([anim.getX(4), anim.getW(4), custom.getW(4)]).toEqual([2, 2, 4]);
    expect(inst.data.updateRanges).toEqual([{ start: 0, count: 5 * 15 }]);
    b.begin();
    b.end();
    expect(b.mesh.visible).toBe(false);
  });

  it('draws the index prefix of its level and packs blocky models', () => {
    const model = figure();
    const lods = new UnitLodBatches(model, () => new THREE.MeshLambertMaterial());
    expect(lods.batches.map(b => b.mesh.geometry.drawRange.count)).toEqual([108, 72, 36]);
    expect(lods.at(7)).toBe(lods.batches[2]);
    expect(lods.at(NaN)).toBe(lods.batches[0]);
    expect(lods.at(2.5)).toBe(lods.batches[2]);
    expect(lods.at(Infinity)).toBe(lods.batches[2]);
    expect(lods.group.children).toHaveLength(3);
    expect(lods.batches[0].mesh.geometry.getAttribute('aQuant')).toBeDefined();
    expect(lods.batches[0].mesh.geometry.getAttribute('position')).toBeUndefined();
    const plain = new UnitBatch(model, new THREE.MeshLambertMaterial(), { pack: false, level: 1 });
    expect(plain.mesh.geometry.getAttribute('position')).toBeDefined();
    expect(plain.level).toBe(1);
  });

  it('frees the model’s shared buffers only with the model’s last batch', () => {
    const model = figure();
    const a = new UnitBatch(model, new THREE.MeshLambertMaterial());
    const b = new UnitBatch(model, new THREE.MeshLambertMaterial());
    const seen: string[][] = [];
    const watch = (g: THREE.BufferGeometry): void => {
      g.addEventListener('dispose', () => seen.push(Object.keys(g.attributes).concat(g.getIndex() ? ['index'] : [])));
    };
    watch(a.mesh.geometry);
    watch(b.mesh.geometry);
    a.dispose();
    a.dispose();
    b.dispose();
    expect(seen).toHaveLength(2);
    expect(seen[0].sort()).toEqual(['aAnim', 'aCustom', 'aInst', 'aTint']);
    expect(seen[1]).toContain('aQuant');
    expect(seen[1]).toContain('index');
  });

  it('counts packed and unpacked batches of one model separately', () => {
    const model = figure();
    const packed = new UnitBatch(model, new THREE.MeshLambertMaterial());
    const plain = new UnitBatch(model, new THREE.MeshLambertMaterial(), { pack: false });
    const seen: string[][] = [];
    for (const b of [packed, plain]) {
      b.mesh.geometry.addEventListener('dispose', e => {
        const g = e.target as THREE.BufferGeometry;
        seen.push(Object.keys(g.attributes).concat(g.getIndex() ? ['index'] : []));
      });
    }
    packed.dispose();
    plain.dispose();
    // Each is the last user of its own vertex data, so each frees it; the index they share goes with the last one
    expect(seen[0]).toContain('aQuant');
    expect(seen[0]).not.toContain('index');
    expect(seen[1]).toContain('position');
    expect(seen[1]).toContain('index');
  });
});

describe('material patch', () => {
  const libs: Record<string, () => THREE.Material> = {
    lambert: () => new THREE.MeshLambertMaterial(),
    phong: () => new THREE.MeshPhongMaterial(),
    standard: () => new THREE.MeshStandardMaterial(),
    physical: () => new THREE.MeshPhysicalMaterial(),
    toon: () => new THREE.MeshToonMaterial(),
    basic: () => new THREE.MeshBasicMaterial(),
  };

  for (const [name, make] of Object.entries(libs)) {
    it(`patches three.js’s ${name} shader, packed and not`, () => {
      const model = figure();
      for (const pack of [true, false]) {
        const b = new UnitBatch(model, make(), { pack });
        const s = compile(b.mesh.material, name);
        expect(s.vertexShader).toContain('mat4 unitM = unitMatrix();');
        expect(s.vertexShader).toContain(pack ? 'unitPaint()' : 'aTeam');
        expect(s.vertexShader).toContain(pack ? '#define UNIT_PACKED' : 'attribute vec4 aBone');
        expect(s.uniforms.uBones.value).toBe(model.bones);
        expect(!!s.uniforms.uPalette).toBe(pack);
      }
    });
  }

  it('patches the shadow materials in their coarse variant', () => {
    const b = new UnitBatch(figure(), new THREE.MeshLambertMaterial());
    const depth = compile(b.mesh.customDepthMaterial!, 'depth');
    expect(depth.vertexShader).toContain('#define UNIT_COARSE');
    const distanceLib = 'distance' in THREE.ShaderLib ? 'distance' : 'distanceRGBA';
    expect(compile(b.mesh.customDistanceMaterial!, distanceLib).vertexShader).toContain('unitMatrix()');
  });

  it('runs the caller’s hook after the patch and keys programs by the caller’s hook', () => {
    const model = figure();
    const fogged = new THREE.MeshLambertMaterial();
    let seenPatched = false;
    fogged.onBeforeCompile = s => {
      seenPatched = s.vertexShader.includes('unitMatrix()');
      s.uniforms.uFog = { value: 1 };
    };
    const plain = new THREE.MeshLambertMaterial();
    const a = new UnitBatch(model, fogged), b = new UnitBatch(model, plain);
    const s = compile(a.mesh.material, 'lambert');
    expect(seenPatched).toBe(true);
    expect(s.uniforms.uFog.value).toBe(1);
    expect(a.mesh.material.customProgramCacheKey()).not.toBe(b.mesh.material.customProgramCacheKey());
    expect((a.mesh.material as THREE.MeshLambertMaterial).flatShading).toBe(true);
    expect((a.mesh.material as THREE.MeshLambertMaterial).vertexColors).toBe(true);

    const keyed = new THREE.MeshLambertMaterial();
    keyed.customProgramCacheKey = () => 'mine';
    expect(new UnitBatch(model, keyed).mesh.material.customProgramCacheKey()).toMatch(/^mine\|unit:/);
  });

  it('fails loudly on a material without the expected chunks', () => {
    const b = new UnitBatch(figure(), new THREE.MeshLambertMaterial());
    const shader = { vertexShader: 'void main() {}', fragmentShader: '', uniforms: {} };
    expect(() => b.mesh.material.onBeforeCompile(shader as unknown as THREE.WebGLProgramParametersWithUniforms, {} as THREE.WebGLRenderer)).toThrow(/#include <common>/);
  });
});
