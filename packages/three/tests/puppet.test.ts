import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Puppet } from '../src/index.js';

/** A rig of two nodes, `upper` and `lower`, and two clips turning them about Z. */
function rig(): { scene: THREE.Object3D; animations: THREE.AnimationClip[] } {
  const scene = new THREE.Group();
  const upper = new THREE.Group(), lower = new THREE.Group();
  upper.name = 'upper';
  lower.name = 'lower';
  lower.position.set(0, 1, 0);
  scene.add(upper, lower);
  const turn = (node: string, from: number, to: number, seconds: number): THREE.KeyframeTrack => {
    const q0 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, from)), q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, to));
    return new THREE.QuaternionKeyframeTrack(`${node}.quaternion`, [0, seconds], [...q0.toArray(), ...q1.toArray()]);
  };
  const swing = new THREE.AnimationClip('swing', 1, [turn('upper', 0, 1, 1), turn('lower', 0, -1, 1)]);
  const lift = new THREE.AnimationClip('lift', 2, [new THREE.VectorKeyframeTrack('lower.position', [0, 2], [0, 1, 0, 0, 3, 0])]);
  return { scene, animations: [swing, lift] };
}

const angle = (o: THREE.Object3D): number => new THREE.Euler().setFromQuaternion(o.quaternion).z;

describe('Puppet', () => {
  it('samples the end of a clip at its last keyframe and wraps times outside it', () => {
    const p = new Puppet(rig());
    p.pose([{ clip: 'swing', t: 1 }]);
    expect(angle(p.node('upper'))).toBeCloseTo(1, 5);
    p.pose([{ clip: 'swing', t: 1.25 }]);
    expect(angle(p.node('upper'))).toBeCloseTo(0.25, 5);
    p.pose([{ clip: 'swing', t: -0.25 }]);
    expect(angle(p.node('upper'))).toBeCloseTo(0.75, 5);
    expect(p.durations.get('lift')).toBe(2);
  });

  it('resets to rest before applying layers, filtered by node name', () => {
    const p = new Puppet(rig());
    p.pose([{ clip: 'lift', t: 2 }]);
    expect(p.node('lower').position.y).toBeCloseTo(3, 5);
    p.pose([{ clip: 'swing', t: 0.5, only: /upper/ }, { clip: 'lift', t: 1, except: /upper/ }]);
    expect(angle(p.node('upper'))).toBeCloseTo(0.5, 5);
    expect(angle(p.node('lower'))).toBeCloseTo(0, 5);
    expect(p.node('lower').position.y).toBeCloseTo(2, 5);
    p.pose([]);
    expect(p.node('lower').position.y).toBe(1);
    expect(angle(p.node('upper'))).toBeCloseTo(0, 9);
  });

  it('keeps the first clip of a name, clones the scene and names missing things', () => {
    const src = rig();
    const extra = new THREE.AnimationClip('swing', 5, []);
    const p = new Puppet(src, [[extra]]);
    expect(p.durations.get('swing')).toBe(1);
    expect(p.scene).not.toBe(src.scene);
    expect(() => p.node('nope')).toThrow(/nope/);
    expect(() => p.pose([{ clip: 'nope', t: 0 }])).toThrow(/nope/);
  });
});
