import * as THREE from 'three';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';

/** One layer of a pose: a clip sampled at a time, optionally on some nodes only. */
export interface PoseLayer {
  clip: string;
  /** Seconds; times outside [0, duration] wrap around it, so the clip's end (t = duration) is its last keyframe */
  t: number;
  /** Only nodes whose name matches */
  only?: RegExp;
  /** Not nodes whose name matches */
  except?: RegExp;
}

/**
 * A posable copy of a rigged model (a loaded glTF's scene and animations, for example), for recording clips with
 * RigBaker: `pose()` resets every node to its rest transform and applies clip layers sampled at given times, so
 * upper and lower body can come from different clips.
 */
export class Puppet {
  /** The cloned scene; its root is left for the caller to place and is never reset */
  readonly scene: THREE.Object3D;
  /** Clip durations (seconds) by name */
  readonly durations = new Map<string, number>();
  private readonly rest: { o: THREE.Object3D; p: THREE.Vector3; q: THREE.Quaternion; s: THREE.Vector3 }[] = [];
  private readonly tracks = new Map<string, { node: THREE.Object3D; prop: string; ip: THREE.Interpolant }[]>();

  /**
   * @param source the rigged scene and its clips; the scene is cloned, skeletons included
   * @param libraries more clips, bound to this skeleton by node name; a name already taken keeps the earlier clip
   */
  constructor(source: { scene: THREE.Object3D; animations: readonly THREE.AnimationClip[] }, libraries: readonly (readonly THREE.AnimationClip[])[] = []) {
    this.scene = cloneSkinned(source.scene);
    this.scene.traverse(o => {
      if (o !== this.scene) this.rest.push({ o, p: o.position.clone(), q: o.quaternion.clone(), s: o.scale.clone() });
    });
    for (const clip of [...source.animations, ...libraries.flat()]) {
      if (this.tracks.has(clip.name)) continue;
      const list = [];
      for (const tr of clip.tracks) {
        const parsed = THREE.PropertyBinding.parseTrackName(tr.name);
        const node = this.scene.getObjectByName(parsed.nodeName);
        if (!node || !['quaternion', 'position', 'scale'].includes(parsed.propertyName)) continue;
        // createInterpolant is set at runtime by setInterpolation(); the type declarations omit it
        const ip = (tr as THREE.KeyframeTrack & { createInterpolant(): THREE.Interpolant }).createInterpolant();
        list.push({ node, prop: parsed.propertyName, ip });
      }
      this.tracks.set(clip.name, list);
      this.durations.set(clip.name, clip.duration);
    }
  }

  /** A node of the cloned scene by name; throws when there is none. */
  node(name: string): THREE.Object3D {
    const n = this.scene.getObjectByName(name);
    if (!n) throw new Error(`Puppet: no node named ${name}`);
    return n;
  }

  /** Resets every node to its rest transform, then applies the layers in order. */
  pose(layers: readonly PoseLayer[]): void {
    for (const r of this.rest) {
      r.o.position.copy(r.p);
      r.o.quaternion.copy(r.q);
      r.o.scale.copy(r.s);
    }
    for (const l of layers) {
      const list = this.tracks.get(l.clip);
      if (!list) throw new Error(`Puppet: no clip named ${l.clip}`);
      const dur = this.durations.get(l.clip)!;
      const t = dur > 0 ? (l.t >= 0 && l.t <= dur ? l.t : ((l.t % dur) + dur) % dur) : 0;
      for (const tr of list) {
        if (l.only && !l.only.test(tr.node.name)) continue;
        if (l.except && l.except.test(tr.node.name)) continue;
        const v = tr.ip.evaluate(t) as unknown as number[];
        if (tr.prop === 'quaternion') tr.node.quaternion.fromArray(v);
        else if (tr.prop === 'position') tr.node.position.fromArray(v);
        else tr.node.scale.fromArray(v);
      }
    }
  }
}
