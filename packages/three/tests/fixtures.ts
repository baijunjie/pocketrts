import * as THREE from 'three';
import { LOD_ATTRIBUTE, RigBaker } from '../src/index.js';

/** A box geometry, non-indexed, optionally with a constant LOD_ATTRIBUTE. */
export function box(w: number, h: number, d: number, at: [number, number, number], lod?: number): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
  g.translate(...at);
  g.deleteAttribute('uv');
  if (lod !== undefined) g.setAttribute(LOD_ATTRIBUTE, new THREE.BufferAttribute(new Float32Array(g.getAttribute('position').count).fill(lod), 1));
  return g;
}

/**
 * A blocky figure of rigid parts: a team-colored body on `body`, and an arm on `arm` that swings a quarter turn about
 * Z over the "swing" clip. The arm's detail block is only drawn at full detail (lod 0); the rest down to level 2.
 */
export function blockFigure(): { baker: RigBaker; arm: THREE.Object3D } {
  const baker = new RigBaker();
  const body = new THREE.Group();
  const arm = new THREE.Group();
  arm.position.set(0, 1.5, 0);
  baker.root.add(body);
  body.add(arm);
  const team = new THREE.MeshLambertMaterial({ color: 0xffffff, name: 'team' });
  baker.addRigid(new THREE.Mesh(box(1, 2, 1, [0, 1, 0], 2), team), body, { team: m => m.name === 'team' });
  baker.addRigid(new THREE.Mesh(box(1, 0.2, 0.2, [0.5, 0, 0], 1), new THREE.MeshLambertMaterial({ color: 0x808080 })), arm);
  baker.addRigid(box(0.1, 0.1, 0.1, [1, 0, 0], 0), arm);
  return { baker, arm };
}
