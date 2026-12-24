/** Unit portraits from the battlefield's own renderer, in a scene of their own: other lights, other materials, no fog. */
import { type BakedModel, UnitBatch, clipRow } from '@pocketrts/three';
import { portraitCamera } from '@pocketrts/three/scene/core';
import { PortraitKit, type PortraitKitOptions } from '@pocketrts/three/portraits/kit';
import * as THREE from 'three';
import { TEAMS } from './battle.js';

export interface PortraitSpec {
  model: number;
  team: number;
  /** Pixels */
  size: number;
}

export interface PortraitCounts {
  drawn: number;
}

/** One batch per model for all its portraits, so its shader is linked once. */
class Studio extends PortraitKit<PortraitSpec> {
  constructor(renderer: THREE.WebGLRenderer, options: PortraitKitOptions<PortraitSpec, HTMLCanvasElement>, private readonly sitters: UnitBatch[]) {
    super(renderer, options);
  }

  override dispose(): void {
    super.dispose();
    for (const batch of this.sitters) batch.dispose();
  }
}

export function portraitKit(renderer: THREE.WebGLRenderer, models: BakedModel[], counts: PortraitCounts): PortraitKit<PortraitSpec> {
  const scene = new THREE.Scene();
  const light = new THREE.DirectionalLight(0xfff0dd, 2.4);
  light.position.set(2, 3, 2.5);
  scene.add(new THREE.HemisphereLight(0xeef2ff, 0x8a7f6a, 2.4), light);
  const sitters = models.map(model => new UnitBatch(model, new THREE.MeshStandardMaterial({ roughness: 0.7 }), {
    capacity: 1, castShadow: false, receiveShadow: false,
  }));
  const cameras = models.map(({ bounds }) => portraitCamera(bounds.getBoundingSphere(new THREE.Sphere()), new THREE.Vector3(1, 0.4, 0.8), 1));
  return new Studio(renderer, {
    scene,
    key: ({ model, team, size }) => `${model}/${team}/${size}`,
    create({ model: index, team, size }, stage) {
      counts.drawn++;
      const batch = sitters[index];
      batch.begin();
      batch.add({ x: 0, y: 0, z: 0, yaw: 0, row: clipRow(models[index].clips.idle, 0), tint: TEAMS[team] });
      batch.end();
      return stage.shoot(batch.mesh, cameras[index], size);
    },
  }, sitters);
}
