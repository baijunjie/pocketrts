/**
 * The demo's two models, built in code (no asset files): a blocky spearman of rigid parts, which bakes into a flat
 * model and the packed vertex format, and a smooth skinned serpent with two bones per vertex. Both face +X, stand on
 * y = 0 and use meters.
 */
import { type BakedModel, LOD_ATTRIBUTE, RigBaker, TEAM_ATTRIBUTE } from '@pocketrts/three';
import * as THREE from 'three';

/** Clip names both models record */
export type ClipName = 'idle' | 'walk' | 'attack';

const team = new THREE.MeshLambertMaterial({ color: 0xffffff, name: 'team' });
const isTeam = (m: THREE.Material): boolean => m.name === 'team';
const paint = (hex: number): THREE.MeshLambertMaterial => new THREE.MeshLambertMaterial({ color: hex });

/** A non-indexed box whose vertices carry a level of detail: drawn from full detail down to `lod`. */
function block(w: number, h: number, d: number, x: number, y: number, z: number, lod: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.deleteAttribute('uv');
  g.translate(x, y, z);
  g.setAttribute(LOD_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count).fill(lod), 1));
  return g;
}

/**
 * Levels of detail: 0 draws everything, 1 drops the spear tip and plume, 2 also drops the head, arm and spear. The
 * torso (team colored) and legs remain at every level.
 */
export function spearman(): BakedModel {
  const b = new RigBaker();
  const hips = new THREE.Group(), legL = new THREE.Group(), legR = new THREE.Group(), torso = new THREE.Group(), arm = new THREE.Group();
  hips.position.y = 0.9;
  legL.position.z = -0.15;
  legR.position.z = 0.15;
  arm.position.set(0, 0.6, 0.38);
  b.root.add(hips);
  hips.add(legL, legR, torso);
  torso.add(arm);
  const part = (g: THREE.BufferGeometry, m: THREE.Material, node: THREE.Object3D): void => b.addRigid(new THREE.Mesh(g, m), node, { team: isTeam });
  part(block(0.24, 0.9, 0.24, 0, -0.45, 0, 2), paint(0x3b3b44), legL);
  part(block(0.24, 0.9, 0.24, 0, -0.45, 0, 2), paint(0x3b3b44), legR);
  part(block(0.42, 0.72, 0.6, 0, 0.36, 0, 2), team, torso);
  part(block(0.3, 0.3, 0.3, 0, 0.88, 0, 1), paint(0xe0b48c), torso);
  part(block(0.08, 0.16, 0.08, 0, 1.1, 0, 0), paint(0xf2c230), torso);
  part(block(0.16, 0.56, 0.16, 0, -0.26, 0, 1), team, arm);
  part(block(1.9, 0.06, 0.06, 0.35, -0.5, 0, 1), paint(0x7a5230), arm);
  part(block(0.22, 0.1, 0.1, 1.38, -0.5, 0, 0), paint(0xd6dde4), arm);
  const rest = (): void => {
    for (const n of [legL, legR, torso, arm]) n.rotation.set(0, 0, 0);
    arm.position.x = 0;
    hips.position.y = 0.9;
  };
  b.clip('idle', 1.6, (_t, p) => {
    rest();
    hips.position.y = 0.9 - 0.025 * (1 - Math.cos(p * Math.PI * 2));
    arm.rotation.z = 0.05 * Math.sin(p * Math.PI * 2);
  });
  b.clip('walk', 0.8, (_t, p) => {
    rest();
    const s = Math.sin(p * Math.PI * 2);
    legL.rotation.z = 0.55 * s;
    legR.rotation.z = -0.55 * s;
    arm.rotation.z = -0.3 * s;
    hips.position.y = 0.9 - 0.04 * Math.abs(Math.cos(p * Math.PI * 2));
  });
  b.clip('attack', 0.7, (_t, p) => {
    rest();
    // Draw back, then thrust past the start and recover
    const k = p < 0.35 ? -p / 0.35 : p < 0.55 ? -1 + 2.6 * ((p - 0.35) / 0.2) : 1.6 * (1 - (p - 0.55) / 0.45);
    arm.position.x = 0.32 * k;
    torso.rotation.z = -0.12 * k;
    legL.rotation.z = 0.25;
    legR.rotation.z = -0.2;
  });
  return b.build();
}

/** A serpent: a smooth body over three bones (two per vertex), a team band around its middle, and eyes on the head bone. */
export function serpent(): BakedModel {
  const b = new RigBaker();
  const scene = new THREE.Group();
  const bones = [new THREE.Bone(), new THREE.Bone(), new THREE.Bone()];
  bones[0].position.set(-1.1, 0.45, 0);
  bones[1].position.x = 1.1;
  bones[2].position.x = 1.1;
  bones[0].add(bones[1]);
  bones[1].add(bones[2]);
  bones.forEach((bone, i) => (bone.name = `spine${i}`));
  const g = new THREE.CylinderGeometry(0.34, 0.26, 2.6, 18, 12).rotateZ(-Math.PI / 2).translate(0, 0.45, 0);
  const pos = g.getAttribute('position');
  const n = pos.count;
  const si = new Uint16Array(n * 4), sw = new Float32Array(n * 4), band = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = Math.max(-1.1, Math.min(1.1, pos.getX(i)));
    const seg = x < 0 ? 0 : 1, f = (x - (seg === 0 ? -1.1 : 0)) / 1.1;
    si.set([seg, seg + 1, 0, 0], i * 4);
    sw.set([1 - f, f, 0, 0], i * 4);
    band[i] = Math.abs(pos.getX(i)) < 0.45 ? 1 : 0;
  }
  g.setAttribute('skinIndex', new THREE.BufferAttribute(si, 4));
  g.setAttribute('skinWeight', new THREE.BufferAttribute(sw, 4));
  g.setAttribute(TEAM_ATTRIBUTE, new THREE.BufferAttribute(band, 1));
  const mesh = new THREE.SkinnedMesh(g, paint(0x5f8f4e));
  scene.add(bones[0], mesh);
  b.root.add(scene);
  b.root.updateMatrixWorld(true);
  mesh.bind(new THREE.Skeleton(bones));
  for (const z of [-0.17, 0.17]) {
    const eye = new THREE.Mesh(new THREE.SphereGeometry(0.07, 8, 6).translate(0.42, 0.12, z), paint(0x111111));
    bones[2].add(eye);
  }
  b.addSkinned(scene, { team: isTeam });
  const rest = (): void => {
    for (const bone of bones) bone.rotation.set(0, 0, 0);
    bones[0].position.y = 0.45;
  };
  b.clip('idle', 2, (_t, p) => {
    rest();
    bones[2].rotation.z = 0.12 + 0.06 * Math.sin(p * Math.PI * 2);
  });
  b.clip('walk', 1, (_t, p) => {
    rest();
    const a = p * Math.PI * 2;
    bones[0].rotation.y = 0.35 * Math.sin(a);
    bones[1].rotation.y = -0.6 * Math.sin(a + 1);
    bones[2].rotation.y = 0.5 * Math.sin(a + 2);
  });
  b.clip('attack', 0.8, (_t, p) => {
    rest();
    const k = Math.sin(Math.min(1, p * 1.4) * Math.PI);
    bones[1].rotation.z = 0.35 * k;
    bones[2].rotation.z = 0.5 * k - 0.2 * (1 - k);
  });
  return b.build();
}
