/**
 * The battlefield: a ground plane under a vision disc (everything outside it is darkened, like a fog of war), and an
 * army of spearmen and serpents walking in circles, stopping to attack and to rest. The fog lives in this scene's own
 * uniforms and its own material hooks; the portrait scene knows nothing of it.
 */
import { type BakedModel, ClipTransitions, type UnitDraw, type UnitLodBatches, clipRow, loopPhase } from '@pocketrts/three';
import { SceneKit } from '@pocketrts/three/scene/kit';
import { FRONT, IDS, ID_FRAGMENT, outlineOptions } from './outline.js';
import { forest } from './scenery.js';
import { BattleSprites } from './sprites.js';
import * as THREE from 'three';
import type { ClipName } from './models.js';

export const TEAMS = [new THREE.Color(0xd23c3c), new THREE.Color(0x2f6fd6), new THREE.Color(0xe0b02a), new THREE.Color(0x3aa65a)];
/** Screen heights (pixels) where units switch to the next coarser level */
export const LOD_PX = [52, 24];
const FIELD = 60;
const BLEND = 0.2;

/** This scene's fog uniforms, shared by its own materials only */
const fog = { uVisionCenter: { value: new THREE.Vector2(0, 0) }, uVisionRadius: { value: 20 }, uFogOn: { value: 1 } };

const FOG_FRAGMENT = /* glsl */ `
uniform vec2 uVisionCenter;
uniform float uVisionRadius;
uniform float uFogOn;
varying vec3 vFogPos;
float fogShade(){
  float d = length(vFogPos.xz - uVisionCenter);
  return mix(1.0, mix(1.0, 0.56, smoothstep(uVisionRadius - 2.0, uVisionRadius + 2.0, d)), uFogOn);
}
`;

/** Turns this scene's fog on or off. */
export function setFog(on: boolean): void {
  fog.uFogOn.value = on ? 1 : 0;
}

const GROUND = /* glsl */ `
vec2 p = vFogPos.xz;
float grass = sin(p.y * 1.7 + sin(p.x)) * sin(p.x * 2.6) + cos(p.x * 0.5 + p.y * 0.8);
float path = 1.0 - smoothstep(1.5, 2.7, abs(p.y * 0.58 + p.x - 3.0 * sin(p.y * 0.23)) + grass * 0.2);
gl_FragColor.rgb *= 1.0 + grass * 0.036;
gl_FragColor.rgb = mix(gl_FragColor.rgb, gl_FragColor.rgb * vec3(1.36, 1.02, 0.97), path);
`;

function fogged(m: THREE.MeshLambertMaterial, level?: number, mode?: THREE.IUniform<number>): THREE.MeshLambertMaterial {
  const tint = ['0.2, 0.95, 1.0', '1.0, 0.82, 0.08', '0.98, 0.32, 0.84'][level ?? 0];
  m.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, fog);
    if (mode) shader.uniforms.uPass = mode;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vFogPos;')
      .replace('#include <project_vertex>', '#include <project_vertex>\nvFogPos = (modelMatrix * vec4(transformed, 1.0)).xyz;');
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FOG_FRAGMENT}${mode ? ID_FRAGMENT + 'varying vec4 vUnitCustom;' : ''}`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>
${level === undefined ? GROUND : `if (vUnitCustom.x > 0.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(${tint}), 0.78);`}
gl_FragColor.rgb *= fogShade();
${level === undefined ? '' : 'if (vUnitCustom.y > 0.5) gl_FragColor.rgb = mix(gl_FragColor.rgb, vec3(1.0, 1.0, 0.64), 0.8);'}`);
    if (mode) {
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
          if (uPass == 2.0) { gl_FragColor = objectId(vUnitCustom.w); return; }`)
        .replace('#include <dithering_fragment>', `#include <dithering_fragment>
          if (uPass == 1.0) gl_FragColor.a = 0.0;`);
    }
  };
  m.customProgramCacheKey = () => `demo-fog:${level}`;
  return m;
}

interface Unit {
  cx: number; cz: number; r: number; w: number; off: number; team: number;
  label: string;
  id: number;
  level?: number;
}

interface Army {
  model: BakedModel;
  lods: UnitLodBatches;
  units: Unit[];
  transitions: ClipTransitions;
}

export class Battle {
  readonly scene = new THREE.Scene();
  readonly camera = new THREE.PerspectiveCamera(40, 16 / 9, 0.5, 400);
  readonly armies: Army[];
  /** Units per level of detail drawn in the last frame */
  readonly perLevel = [0, 0, 0];
  overlap = false;
  private readonly mode = { value: 0 };
  readonly outline = outlineOptions(this.mode);
  readonly shield = new THREE.Mesh(
    new THREE.SphereGeometry(4.2, 48, 24),
    new THREE.MeshBasicMaterial({ color: 0x36d2ff, opacity: 0.38, transparent: true, depthWrite: false }),
  );
  private readonly cover = new THREE.Mesh(
    new THREE.BoxGeometry(1.4, 3.8, 1.4),
    new THREE.MeshLambertMaterial({ color: 0x525c63 }),
  );
  readonly kit = new SceneKit<Unit>();
  readonly sprites = new BattleSprites();
  private readonly sun = new THREE.DirectionalLight(0xfff1d6, 2.2);
  private readonly trees = forest();
  readonly props = this.kit.addStatic(this.trees.items);
  private readonly ground = new THREE.Mesh(
    new THREE.PlaneGeometry(FIELD * 3, FIELD * 3).rotateX(-Math.PI / 2),
    fogged(new THREE.MeshLambertMaterial({ color: 0x88a66b })),
  );
  private readonly marker = new THREE.Mesh(
    new THREE.RingGeometry(0.95, 1.13, 48).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ color: 0xfff39b, depthTest: false, transparent: true }),
  );
  selected?: Unit;
  central?: Unit;
  showLevels = false;
  level?: number;
  angle = 0;
  distance = 0.21;
  private rand = 1;
  private readonly draw: UnitDraw = { x: 0, y: 0, z: 0, yaw: 0, row: 0, tint: TEAMS[0], custom: [0, 0, 0, 0] };

  constructor(models: BakedModel[]) {
    this.scene.background = new THREE.Color(0x9fb6a6);
    this.scene.add(new THREE.HemisphereLight(0xf2f6ff, 0x5a6a48, 1.6));
    const sun = this.sun;
    sun.position.set(-20, 40, 15);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    Object.assign(sun.shadow.camera, { left: -32, right: 32, top: 32, bottom: -32, near: 1, far: 120 });
    this.scene.add(sun);
    this.ground.receiveShadow = true;
    // Below the ground sprites, which draw without a depth test
    this.ground.renderOrder = -2;
    for (const mesh of this.props.children) mesh.castShadow = true;
    this.marker.visible = false;
    this.cover.position.set(-1.3, 1.9, 1.7);
    this.cover.visible = this.shield.visible = false;
    this.shield.layers.set(FRONT);
    this.camera.layers.enable(FRONT);
    this.scene.add(this.ground, this.kit.group, this.marker, this.cover, this.shield, this.sprites.kit.group);
    this.armies = models.map((model, i) => {
      const lods = this.kit.addModel(model, level => fogged(new THREE.MeshLambertMaterial(), level, this.mode), {
        radius: i === 0 ? 2.4 : 1.7, pickRadius: i === 0 ? 0.79 : 1, thresholdsPx: LOD_PX, capacity: 16,
      });
      for (const batch of lods.batches) batch.mesh.layers.enable(IDS);
      return { model, lods, units: [], transitions: new ClipTransitions() };
    });
    this.view(this.distance, this.angle);
  }

  dispose(): void {
    this.selected = undefined;
    this.kit.dispose();
    this.sprites.dispose();
    this.trees.dispose();
    this.sun.dispose();
    this.ground.geometry.dispose();
    this.ground.material.dispose();
    this.shield.geometry.dispose();
    this.shield.material.dispose();
    this.cover.geometry.dispose();
    this.cover.material.dispose();
    this.marker.geometry.dispose();
    this.marker.material.dispose();
    this.scene.clear();
  }

  private random(): number {
    this.rand = (Math.imul(this.rand, 1664525) + 1013904223) >>> 0;
    return this.rand / 2 ** 32;
  }

  /** Sets how many units each army has; new units start without a transition. */
  populate(counts: number[]): void {
    this.armies.forEach((a, k) => {
      while (a.units.length > counts[k]) {
        if (a.units.pop() === this.selected) this.selected = undefined;
      }
      while (a.units.length < counts[k]) {
        const i = a.units.length;
        a.transitions.reset(i);
        a.units.push({
          cx: (this.random() - 0.5) * FIELD * 0.8, cz: (this.random() - 0.5) * FIELD * 0.8,
          r: 1.5 + this.random() * 5, w: (this.random() < 0.5 ? -1 : 1) * (0.15 + this.random() * 0.25),
          off: this.random() * 40, team: i % TEAMS.length,
          id: 1 + 2 * i + k, label: `${k === 0 ? 'Spearman' : 'Serpent'} #${i + 1}`,
        });
      }
    });
  }

  /** 0 = close, 1 = far */
  view(distance: number, angle: number): void {
    this.distance = distance;
    this.angle = angle;
    const d = 12 + distance * 70;
    this.camera.position.set(d * 0.72 * Math.sin(angle), d * 0.7, d * 0.72 * Math.cos(angle));
    this.camera.lookAt(0, 0, 0);
    this.camera.updateMatrixWorld();
  }

  /**
   * Writes every unit for simulation time t: each walks its circle for 6 s, attacks for 1.4 s, rests for 2 s. The
   * clip changes fade through ClipTransitions. Width and height are the view's in CSS pixels.
   */
  update(t: number, viewportPx: number, width: number, height: number): void {
    this.kit.begin(this.camera, viewportPx);
    this.sprites.begin();
    this.cover.visible = this.overlap;
    this.central = undefined;
    let closest = Infinity;
    this.perLevel.fill(0);
    this.marker.visible = false;
    const d = this.draw;
    for (const a of this.armies) {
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
        const featured = this.overlap && a === this.armies[0] && i < 2;
        d.scale = featured ? 2.3 : 1;
        if (featured) {
          d.x = i === 0 ? -0.4 : 0.6;
          d.z = i === 0 ? -0.6 : 0.5;
          d.yaw = i === 0 ? 0 : Math.PI;
        }
        const phase = name === 'walk' ? loopPhase(clip, (u.r * Math.abs(walked)) / 1.6) : name === 'attack' ? (local - 6) / clip.seconds : loopPhase(clip, local);
        d.row = clipRow(clip, phase);
        a.transitions.update(i, clip, d.row, t, BLEND);
        d.prevRow = a.transitions.prevRow;
        d.blend = a.transitions.weight;
        d.tint = TEAMS[u.team];
        (d.custom as number[])[0] = this.showLevels ? 1 : 0;
        (d.custom as number[])[1] = this.selected === u ? 1 : 0;
        (d.custom as number[])[3] = u.id;
        u.level = this.kit.add(u, a.model, d, this.level);
        if (u.level === undefined) return;
        this.perLevel[u.level]++;
        this.sprites.unit(u, d, a.model.height);
        const distance = d.x * d.x + d.z * d.z;
        if (distance < closest) {
          this.central = u;
          closest = distance;
        }
        if (this.selected === u) {
          this.marker.visible = true;
          this.marker.position.set(d.x, 0.05, d.z);
          this.marker.scale.setScalar(Math.max(1, this.distance * 1.8));
        }
      });
    }
    this.kit.end();
    this.sprites.end(t, this.camera, width, height);
  }
}
