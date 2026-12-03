/**
 * The battlefield: a ground plane under a vision disc (everything outside it is darkened, like a fog of war), and an
 * army of spearmen and serpents walking in circles, stopping to attack and to rest. The fog lives in this scene's own
 * uniforms and its own material hooks; the portrait scene knows nothing of it.
 */
import { type BakedModel, ClipTransitions, type UnitDraw, UnitLodBatches, clipRow, lodLevel, loopPhase, screenHeight } from '@pocketrts/three';
import * as THREE from 'three';
import type { ClipName } from './models.js';

export const TEAMS = [new THREE.Color(0xd23c3c), new THREE.Color(0x2f6fd6), new THREE.Color(0xe0b02a), new THREE.Color(0x3aa65a)];
/** Screen heights (pixels) where units switch to the next coarser level */
export const LOD_PX = [52, 24];
const FIELD = 60;
const BLEND = 0.2;

/** This scene's fog uniforms, shared by its own materials only */
const fog = { uVisionCenter: { value: new THREE.Vector2(0, 0) }, uVisionRadius: { value: 16 }, uFogOn: { value: 1 } };

const FOG_FRAGMENT = /* glsl */ `
uniform vec2 uVisionCenter;
uniform float uVisionRadius;
uniform float uFogOn;
varying vec3 vFogPos;
float fogShade(){
  float d = length(vFogPos.xz - uVisionCenter);
  return mix(1.0, mix(1.0, 0.42, smoothstep(uVisionRadius - 2.0, uVisionRadius + 2.0, d)), uFogOn);
}
`;

/** Turns this scene's fog on or off. */
export function setFog(on: boolean): void {
  fog.uFogOn.value = on ? 1 : 0;
}

/**
 * Adds the fog to a material through its own onBeforeCompile; for unit materials (`unit`) it also tints units by
 * their level of detail when `vUnitCustom.x` is set (1 + level), to show the switching.
 */
function fogged<M extends THREE.Material>(m: M, unit: boolean): M {
  m.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, fog);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFogPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvFogPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FOG_FRAGMENT}${unit ? 'varying vec4 vUnitCustom;' : ''}`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
${unit ? `if (vUnitCustom.x > 1.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, vUnitCustom.x > 2.5 ? vec3(0.9, 0.2, 0.9) : vec3(0.95, 0.85, 0.2), 0.55);` : ''}
gl_FragColor.rgb *= fogShade();`);
  };
  m.customProgramCacheKey = () => `demo-fog:${unit}`;
  return m;
}

interface Army {
  model: BakedModel;
  lods: UnitLodBatches;
  /** Per unit: circle center x, z, radius, angular speed, phase offset, team, level last frame */
  units: { cx: number; cz: number; r: number; w: number; off: number; team: number; level: number }[];
  transitions: ClipTransitions;
}

export class Battle {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.5, 400);
  readonly armies: Army[];
  /** Units per level of detail drawn in the last frame */
  readonly perLevel = [0, 0, 0];
  showLevels = false;
  private rand = 1;
  private readonly draw: UnitDraw = { x: 0, y: 0, z: 0, yaw: 0, row: 0, tint: TEAMS[0], custom: [0, 0, 0, 0] };

  constructor(models: BakedModel[]) {
    this.scene.background = new THREE.Color(0x9fb6a6);
    this.scene.add(new THREE.HemisphereLight(0xf2f6ff, 0x5a6a48, 1.6));
    const sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
    sun.position.set(-20, 40, 15);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -32, right: 32, top: 32, bottom: -32, near: 1, far: 120 });
    this.scene.add(sun);
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(FIELD + 10, FIELD + 10).rotateX(-Math.PI / 2), fogged(new THREE.MeshLambertMaterial({ color: 0x7c9a5c }), false));
    ground.receiveShadow = true;
    this.scene.add(ground);
    this.armies = models.map(model => {
      const lods = new UnitLodBatches(model, () => fogged(new THREE.MeshLambertMaterial(), true), { capacity: 16 });
      this.scene.add(lods.group);
      return { model, lods, units: [], transitions: new ClipTransitions() };
    });
    this.zoom(0.5);
  }

  private random(): number {
    this.rand = (Math.imul(this.rand, 1664525) + 1013904223) >>> 0;
    return this.rand / 2 ** 32;
  }

  /** Sets how many units each army has; new units start without a transition. */
  populate(counts: number[]): void {
    this.armies.forEach((a, k) => {
      while (a.units.length > counts[k]) a.units.pop();
      while (a.units.length < counts[k]) {
        const i = a.units.length;
        a.transitions.reset(i);
        a.units.push({
          cx: (this.random() - 0.5) * FIELD * 0.8, cz: (this.random() - 0.5) * FIELD * 0.8,
          r: 1.5 + this.random() * 5, w: (this.random() < 0.5 ? -1 : 1) * (0.15 + this.random() * 0.25),
          off: this.random() * 40, team: i % TEAMS.length, level: 0,
        });
      }
    });
  }

  /** 0 = close, 1 = far */
  zoom(z: number): void {
    const d = 12 + z * 70;
    this.camera.position.set(0, d * 0.8, d * 0.62);
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
  }

  /**
   * Writes every unit for simulation time t: each walks its circle for 6 s, attacks for 1.4 s, rests for 2 s. The
   * clip changes fade through ClipTransitions.
   */
  update(t: number, viewportPx: number): void {
    this.perLevel.fill(0);
    const d = this.draw;
    for (const a of this.armies) {
      a.lods.begin();
      const clips = a.model.clips as Record<ClipName, (typeof a.model.clips)[string]>;
      a.units.forEach((u, i) => {
        const local = (t + u.off) % 9.4;
        const name: ClipName = local < 6 ? 'walk' : local < 7.4 ? 'attack' : 'idle';
        const clip = clips[name];
        const walked = u.w * (Math.floor((t + u.off) / 9.4) * 6 + Math.min(local, 6));
        d.x = u.cx + u.r * Math.cos(walked);
        d.z = u.cz + u.r * Math.sin(walked);
        d.y = 0;
        d.yaw = walked + (u.w > 0 ? Math.PI / 2 : -Math.PI / 2);
        const phase = name === 'walk' ? loopPhase(clip, (u.r * Math.abs(walked)) / 1.6) : name === 'attack' ? (local - 6) / clip.seconds : loopPhase(clip, local);
        d.row = clipRow(clip, phase);
        a.transitions.update(i, clip, d.row, t, BLEND);
        d.prevRow = a.transitions.prevRow;
        d.blend = a.transitions.weight;
        d.tint = TEAMS[u.team];
        u.level = lodLevel(screenHeight(this.camera, viewportPx, d.x, d.y, d.z, a.model.height), u.level, LOD_PX);
        const level = Math.min(u.level, a.model.levels - 1);
        (d.custom as number[])[0] = this.showLevels ? 1 + level : 0;
        a.lods.at(level).add(d);
        this.perLevel[level]++;
      });
      a.lods.end();
    }
  }
}
