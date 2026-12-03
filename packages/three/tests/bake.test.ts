import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { RigBaker, TEAM_ATTRIBUTE, sortByLod } from '../src/index.js';
import { blockFigure, box } from './fixtures.js';

/** The 4×4 matrix of a bone column in a texture row. */
function boneAt(tex: THREE.DataTexture, col: number, row: number): THREE.Matrix4 {
  const data = tex.image.data as Float32Array, w = tex.image.width;
  return new THREE.Matrix4().fromArray(data, (row * w + col * 4) * 4);
}

describe('RigBaker', () => {
  it('records one texture row per frame step plus the end pose, with each node’s world matrix', () => {
    const { baker, arm } = blockFigure();
    const clip = baker.clip('swing', 1, (_t, p) => arm.rotation.set(0, 0, (p * Math.PI) / 2), 10);
    baker.clip('idle', 0.5, () => arm.rotation.set(0, 0, 0), 10);
    const model = baker.build();
    expect(clip).toEqual({ start: 0, n: 10, seconds: 1 });
    expect(model.clips.idle).toEqual({ start: 11, n: 5, seconds: 0.5 });
    expect(model.bones.image.height).toBe(17);
    // Columns: body, arm — the arm's two parts share their node's column
    expect(model.bones.image.width).toBe(2 * 4);
    const end = boneAt(model.bones, 1, 10);
    const p = new THREE.Vector3(1, 0, 0).applyMatrix4(end);
    // The arm's tip turned a quarter about Z around the shoulder at y = 1.5
    expect(p.x).toBeCloseTo(0, 5);
    expect(p.y).toBeCloseTo(2.5, 5);
    expect(boneAt(model.bones, 0, 4).equals(new THREE.Matrix4())).toBe(true);
  });

  it('marks team vertices, merges flat blocky parts without normals and keeps the bounds of the first frame', () => {
    const { baker, arm } = blockFigure();
    baker.clip('swing', 1, (_t, p) => arm.rotation.set(0, 0, (p * Math.PI) / 2));
    const model = baker.build();
    expect(model.flat).toBe(true);
    expect(model.influences).toBe(1);
    expect(model.geometry.getAttribute('normal')).toBeUndefined();
    const team = model.geometry.getAttribute('aTeam'), pos = model.geometry.getAttribute('position');
    let teamCount = 0;
    for (let i = 0; i < team.count; i++) {
      if (team.getX(i) === 1) {
        teamCount++;
        expect(pos.getY(i)).toBeGreaterThanOrEqual(0);
        expect(pos.getY(i)).toBeLessThanOrEqual(2);
      }
    }
    // A box has 8 corners; merged per face color/bone they stay 8 for a single-color block
    expect(teamCount).toBe(8);
    expect(model.height).toBeCloseTo(2, 5);
    expect(model.bounds.max.x).toBeCloseTo(1.05, 5);
  });

  it('sorts triangles coarsest first and reports the index count of each level', () => {
    const { baker, arm } = blockFigure();
    baker.clip('swing', 1, (_t, p) => arm.rotation.set(0, 0, p));
    const model = baker.build();
    // Each box has 12 triangles = 36 indices: body at level 2, arm at 1, detail at 0
    expect(model.lods).toEqual([108, 72, 36]);
    expect(model.levels).toBe(3);
    // The first 36 indices are the body's (column 0)
    const index = model.geometry.getIndex()!, bone = model.geometry.getAttribute('aBone');
    for (let i = 0; i < 36; i++) expect(bone.getX(index.getX(i))).toBe(0);
    expect(model.geometry.getAttribute('_lod')).toBeUndefined();
  });

  it('without LOD attributes has a single level', () => {
    const baker = new RigBaker();
    const node = new THREE.Group();
    baker.root.add(node);
    baker.addRigid(box(1, 1, 1, [0, 0.5, 0]), node);
    baker.clip('rest', 0, () => {});
    const model = baker.build();
    expect(model.lods).toEqual([36]);
    expect(sortByLod(new THREE.BoxGeometry())).toEqual([36]);
  });

  it('bakes skinned meshes with their two strongest bones and the team attribute of the source', () => {
    const baker = new RigBaker();
    const root = new THREE.Bone(), tip = new THREE.Bone();
    root.name = 'root';
    tip.name = 'tip';
    tip.position.y = 1;
    root.add(tip);
    const g = box(0.5, 2, 0.5, [0, 1, 0]);
    const n = g.getAttribute('position').count;
    const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4), team = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const y = g.getAttribute('position').getY(i);
      si.set([0, 1, 0, 0], i * 4);
      // Top vertices mostly follow the tip, with a third weight that must be dropped
      sw.set(y > 1 ? [0.3, 0.6, 0.1, 0] : [1, 0, 0, 0], i * 4);
      team[i] = y > 1 ? 1 : 0;
    }
    g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
    g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
    g.setAttribute(TEAM_ATTRIBUTE, new THREE.BufferAttribute(team, 1));
    const mesh = new THREE.SkinnedMesh(g, new THREE.MeshLambertMaterial());
    const scene = new THREE.Group();
    scene.add(root, mesh);
    baker.root.add(scene);
    baker.root.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton([root, tip]));
    const bones: string[] = [];
    baker.addSkinned(scene, { paint: v => bones.push(v.bone) });
    baker.clip('bend', 1, (_t, p) => tip.rotation.set(0, 0, p));
    const model = baker.build();
    expect(model.influences).toBe(2);
    expect(model.flat).toBe(false);
    expect(new Set(bones)).toEqual(new Set(['root', 'tip']));
    const w = model.geometry.getAttribute('aWeight'), t = model.geometry.getAttribute('aTeam'), p = model.geometry.getAttribute('position');
    for (let i = 0; i < w.count; i++) {
      if (p.getY(i) > 1) {
        expect(w.getX(i) + w.getY(i)).toBeCloseTo(1, 5);
        // The strongest bone comes first
        expect(w.getX(i)).toBeCloseTo(0.6 / 0.9, 4);
        expect(t.getX(i)).toBe(1);
      } else {
        expect(w.getX(i)).toBe(1);
        expect(t.getX(i)).toBe(0);
      }
    }
  });

  it('refuses to build without clips or with parts added after recording', () => {
    const { baker, arm } = blockFigure();
    expect(() => baker.build()).toThrow(/clip/);
    baker.clip('swing', 1, () => {});
    // A part on a node already recorded is fine; a new node has no recorded poses
    baker.addRigid(box(1, 1, 1, [0, 0, 0]), arm);
    expect(() => baker.build()).not.toThrow();
    const late = new THREE.Group();
    arm.add(late);
    baker.addRigid(box(1, 1, 1, [0, 0, 0]), late);
    expect(() => baker.build()).toThrow(/after a clip/);
  });

  it('aliases share the recorded rows', () => {
    const { baker } = blockFigure();
    baker.clip('walk', 1, () => {});
    baker.alias('run', 'walk');
    expect(baker.build().clips.run).toBe(baker.build().clips.walk);
    expect(() => baker.alias('x', 'nope')).toThrow();
  });
});

describe('BakedModel.packed', () => {
  it('packs a blocky model into 8 bytes a vertex with a team-flagged palette', () => {
    const { baker } = blockFigure();
    baker.clip('rest', 0, () => {});
    const model = baker.build();
    const packed = model.packed()!;
    expect(packed).not.toBeNull();
    expect(model.packed()).toBe(packed);
    const q = packed.geometry.getAttribute('aQuant'), pos = model.geometry.getAttribute('position');
    expect(q.count).toBe(pos.count);
    expect((q.array as Uint16Array).BYTES_PER_ELEMENT * q.itemSize).toBe(8);
    for (let i = 0; i < q.count; i++) {
      expect(packed.offset.y + q.getY(i) * packed.scale.y).toBeCloseTo(pos.getY(i), 3);
    }
    const pal = packed.palette.image.data as Float32Array;
    const entries = pal.length / 4;
    expect(entries).toBe(3);
    expect([...Array(entries).keys()].filter(k => pal[k * 4 + 3] === 1)).toHaveLength(1);
  });

  it('is null for a model with normals', () => {
    const baker = new RigBaker();
    const node = new THREE.Group();
    baker.root.add(node);
    baker.addRigid(new THREE.SphereGeometry(1, 8, 6), node);
    baker.clip('rest', 0, () => {});
    expect(baker.build().packed()).toBeNull();
  });
});
