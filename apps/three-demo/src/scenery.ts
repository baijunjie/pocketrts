import type { StaticInstance } from '@pocketrts/three/scene/core';
import * as THREE from 'three';

/** Faceted firs in small stands around the clearing. Each part shares its geometry and material across trees. */
export function forest() {
  const trunk = new THREE.CylinderGeometry(0.1, 0.18, 1.4, 6).translate(0, 0.7, 0);
  const crown = new THREE.ConeGeometry(1, 2.5, 7).translate(0, 2, 0);
  const bark = new THREE.MeshLambertMaterial({ color: 0x734e32 });
  const pine = new THREE.MeshLambertMaterial({ color: 0x245044 });
  const tips = new THREE.MeshLambertMaterial({ color: 0x508058 });
  const items: StaticInstance[] = [];
  for (let i = 0; i < 80; i++) {
    const angle = i * 2.4, radius = 28 + 4 * Math.cos(i * 5);
    const x = radius * Math.cos(angle), z = radius * Math.sin(angle);
    const size = 1.1 + 0.35 * Math.sin(i * 9);
    const matrix = new THREE.Matrix4().makeScale(size, size, size).setPosition(x, 0, z);
    items.push({ geometry: trunk, material: bark, matrix }, { geometry: crown, material: pine, matrix });
    items.push({
      geometry: crown, material: tips,
      matrix: matrix.clone().scale(new THREE.Vector3(0.78, 0.88, 0.78)).setPosition(x, size * 1.1, z),
    });
  }
  return {
    items,
    dispose() {
      for (const resource of [trunk, crown, bark, pine, tips]) resource.dispose();
    },
  };
}
