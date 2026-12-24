/**
 * Checks the page runs on the GPU it is open in, by reading back rendered pixels: animation, team colors, a batch
 * growing after it was first drawn, levels of detail, and the portrait and battlefield drawn in turn by one renderer.
 */
import { type BakedModel, UnitBatch, clipRow } from '@pocketrts/three';
import { SceneKit } from '@pocketrts/three/scene/kit';
import * as THREE from 'three';
import { type Battle, setFog } from './battle.js';
import { outlineChecks } from './outlineChecks.js';
import { portraitKit } from './portraits.js';
import { spriteChecks } from './spriteChecks.js';

export interface CheckResult {
  name: string;
  ok: boolean;
  /** Not run in the page's current state; ok is false */
  skipped?: boolean;
  detail: string;
}

/** Renders a scene into an offscreen target and returns its RGBA pixels (bottom row first). */
function snap(r: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, w: number, h: number): Uint8Array {
  const target = new THREE.WebGLRenderTarget(w, h, { colorSpace: THREE.SRGBColorSpace });
  const prev = r.getRenderTarget();
  r.setRenderTarget(target);
  r.clear();
  r.render(scene, camera);
  const px = new Uint8Array(w * h * 4);
  r.readRenderTargetPixels(target, 0, 0, w, h, px);
  r.setRenderTarget(prev);
  target.dispose();
  return px;
}

const differing = (a: ArrayLike<number>, b: ArrayLike<number>): number => {
  let n = 0;
  for (let i = 0; i < a.length; i += 4) if (a[i] !== b[i] || a[i + 1] !== b[i + 1] || a[i + 2] !== b[i + 2] || a[i + 3] !== b[i + 3]) n++;
  return n;
};
const lit = (px: Uint8Array, i: number): boolean => px[i] + px[i + 1] + px[i + 2] > 30;

/** An unlit black scene holding one batch of `model`, drawn with a plain MeshBasicMaterial. */
function stage(model: BakedModel, level = 0, capacity = 64): { scene: THREE.Scene; batch: UnitBatch } {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0);
  const batch = new UnitBatch(model, new THREE.MeshBasicMaterial(), { level, capacity, castShadow: false });
  scene.add(batch.mesh);
  return { scene, batch };
}

function side(model: BakedModel, aspect = 1): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(30, aspect, 0.1, 100);
  const h = model.bounds.max.y;
  c.position.set(0.3, h * 0.55, h * 3.2 * Math.max(1, 1 / aspect));
  c.lookAt(0.3, h * 0.5, 0);
  c.updateMatrixWorld();
  return c;
}

function animation(r: THREE.WebGLRenderer, model: BakedModel, name: string): CheckResult {
  const { scene, batch } = stage(model);
  const cam = side(model);
  const shot = (row: number, prevRow = 0, blend = 0): Uint8Array => {
    batch.begin();
    batch.add({ x: 0, y: 0, z: 0, yaw: 0, row, prevRow, blend });
    batch.end();
    return snap(r, scene, cam, 160, 160);
  };
  const atk = model.clips.attack;
  const start = shot(clipRow(atk, 0)), mid = shot(clipRow(atk, 0.5)), again = shot(clipRow(atk, 0.5));
  const faded = shot(clipRow(atk, 0.5), clipRow(atk, 0), 1);
  batch.dispose();
  const moved = differing(start, mid), repeat = differing(mid, again), fade = differing(start, faded);
  return {
    name,
    ok: moved > 200 && repeat === 0 && fade < 40,
    detail: `${moved} pixels change between the attack’s start and middle; the same row twice differs in ${repeat}; a full fade back to the start differs from it in ${fade}`,
  };
}

function teams(r: THREE.WebGLRenderer, model: BakedModel): CheckResult {
  const { scene, batch } = stage(model);
  const cam = new THREE.OrthographicCamera(-2, 2, 2.2, -0.2, 0.1, 50);
  cam.position.set(0, 1, 10);
  cam.updateMatrixWorld();
  batch.begin();
  // Yaw π/2 turns the +X front toward +Z, facing the camera
  batch.add({ x: -1, y: 0, z: 0, yaw: Math.PI / 2, row: 0, tint: new THREE.Color(1, 0, 0) });
  batch.add({ x: 1, y: 0, z: 0, yaw: Math.PI / 2, row: 0, tint: new THREE.Color(0, 0, 1) });
  batch.end();
  const w = 200, h = 110, px = snap(r, scene, cam, w, h);
  batch.dispose();
  const count = { lr: 0, lb: 0, rr: 0, rb: 0 };
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4, red = px[i] > 120 && px[i + 2] < 40, blue = px[i + 2] > 120 && px[i] < 40;
      if (x < w / 2) {
        if (red) count.lr++;
        if (blue) count.lb++;
      } else {
        if (red) count.rr++;
        if (blue) count.rb++;
      }
    }
  }
  return {
    name: 'Team colors per instance',
    ok: count.lr > 100 && count.rb > 100 && count.lb === 0 && count.rr === 0,
    detail: `red team: ${count.lr} red, ${count.lb} blue pixels; blue team: ${count.rb} blue, ${count.rr} red pixels`,
  };
}

function growth(r: THREE.WebGLRenderer, model: BakedModel): CheckResult {
  // The coarsest level has no spear, so each unit stays inside its cell
  const { scene, batch } = stage(model, model.levels - 1, 16);
  const cols = 40, rows = 30, cell = 1.6;
  const cam = new THREE.OrthographicCamera(0, cols * cell, 0, -rows * cell, 0.1, 50);
  cam.position.set(0, 10, 0);
  cam.up.set(0, 0, -1);
  cam.lookAt(0, 0, 0);
  cam.updateMatrixWorld();
  const fill = (n: number): void => {
    batch.begin();
    for (let i = 0; i < n; i++) batch.add({ x: (i % cols + 0.5) * cell, y: 0, z: (Math.floor(i / cols) + 0.5) * cell, yaw: 0, row: 0 });
    batch.end();
  };
  // First draw binds the batch at its first capacity, then the batch grows to hold every cell
  fill(10);
  snap(r, scene, cam, 64, 48);
  fill(cols * rows);
  const pw = cols * 8, ph = rows * 8, px = snap(r, scene, cam, pw, ph);
  const capacity = batch.capacity;
  batch.dispose();
  let missing = 0;
  for (let i = 0; i < cols * rows; i++) {
    const cx = i % cols, cz = Math.floor(i / cols);
    let any = false;
    for (let y = 0; y < 8 && !any; y++) {
      for (let x = 0; x < 8 && !any; x++) {
        // Bottom row first: cell row cz (z grows toward the bottom of the view) is pixel rows from the top
        const py = ph - 1 - (cz * 8 + y);
        if (lit(px, (py * pw + cx * 8 + x) * 4)) any = true;
      }
    }
    if (!any) missing++;
  }
  return {
    name: 'A grown batch draws every unit',
    ok: missing === 0 && capacity >= cols * rows,
    detail: `${cols * rows} units after a first draw of 10 at capacity 16 (now ${capacity}): ${missing} missing`,
  };
}

function levels(r: THREE.WebGLRenderer, model: BakedModel): CheckResult {
  const counts: number[] = [];
  const cam = side(model, 1.6);
  for (let k = 0; k < model.levels; k++) {
    const { scene, batch } = stage(model, k);
    batch.begin();
    batch.add({ x: 0, y: 0, z: 0, yaw: 0.4, row: 0 });
    batch.end();
    const px = snap(r, scene, cam, 256, 160);
    batch.dispose();
    let n = 0;
    for (let i = 0; i < px.length; i += 4) if (lit(px, i)) n++;
    counts.push(n);
  }
  return {
    name: 'Levels of detail drop parts',
    ok: counts.length === 3 && counts[0] > counts[1] && counts[1] > counts[2] && counts[2] > 0,
    detail: `pixels covered at levels 0, 1, 2: ${counts.join(', ')}`,
  };
}

function isolation(r: THREE.WebGLRenderer, battle: Battle, model: BakedModel): CheckResult {
  const name = 'Battlefield and portrait stay apart';
  if (battle.armies.every(a => a.units.length === 0)) return { name, ok: false, skipped: true, detail: 'skipped: the battlefield has no units to compare; raise the army size and run again' };
  const w = 320, h = 180;
  const studio = portraitKit(r, [model], { drawn: 0 });
  const field = (): Uint8Array => snap(r, battle.scene, battle.camera, w, h);
  const portrait = (): Uint8ClampedArray => {
    studio.invalidate();
    return studio.get({ model: 0, team: 3, size: 128 }).getContext('2d')!.getImageData(0, 0, 128, 128).data;
  };
  const a = field();
  const p1 = portrait();
  // A batch of the battlefield's model drawn and disposed elsewhere must not take the model's vertex data with it
  const extra = stage(model);
  extra.batch.begin();
  extra.batch.add({ x: 0, y: 0, z: 0, yaw: 0, row: 0 });
  extra.batch.end();
  snap(r, extra.scene, side(model), 32, 32);
  extra.batch.dispose();
  const b = field();
  setFog(false);
  const p2 = portrait();
  setFog(true);
  studio.dispose();
  const c = field();
  const fieldDiff = differing(a, b) + differing(a, c), portraitDiff = differing(p1, p2);
  let covered = 0;
  for (let i = 0; i < p1.length; i += 4) if (p1[i + 3] > 0) covered++;
  return {
    name,
    ok: fieldDiff === 0 && portraitDiff === 0 && covered > 500,
    detail: `the battlefield’s frame differs in ${fieldDiff} pixels after portraits of its model and a batch of it drawn and disposed; a portrait shot with the battlefield’s fog off differs in ${portraitDiff} (${covered} pixels of unit)`,
  };
}

/** Exercise disposal on the live renderer while the battlefield still draws the same model. */
function lifecycle(r: THREE.WebGLRenderer, model: BakedModel): CheckResult {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0);
  const camera = new THREE.OrthographicCamera(-3, 3, 2, -2, 0.1, 20);
  camera.position.set(0, model.height / 2, 10);
  camera.updateMatrixWorld();
  const ray = new THREE.Ray(camera.position, new THREE.Vector3(0, 0, -1));
  const shot = () => snap(r, scene, camera, 120, 80);
  const empty = shot();
  const memory = () => `${r.info.memory.geometries} / ${r.info.memory.textures}`;
  const baseline = memory();
  let ok = true;
  for (let pass = 0; pass < 2; pass++) {
    const kit = new SceneKit<number>();
    scene.add(kit.group);
    const geometry = new THREE.BoxGeometry(), material = new THREE.MeshBasicMaterial();
    kit.addStatic([{ geometry, material, matrix: new THREE.Matrix4().makeTranslation(2, 1, 0) }]);
    kit.addModel(model, () => new THREE.MeshBasicMaterial(), { radius: 2.4 });
    kit.begin(camera, 80);
    kit.add(pass, model, { x: 0, y: 0, z: 0, yaw: 0, row: 0 });
    kit.end();
    const both = shot();
    const picked = kit.pick(ray);
    kit.begin(camera, 80);
    kit.end();
    const props = shot();
    ok &&= picked === pass && kit.pick(ray) === undefined && differing(both, props) > 0 && differing(props, empty) > 0;
    kit.dispose();
    geometry.dispose();
    material.dispose();
    const after = shot();
    ok &&= differing(empty, after) === 0 && memory() === baseline;
  }
  return {
    name: 'Clear and rebuild without stale picks or retained resources',
    ok,
    detail: `Two cycles with a unit and a static prop. Geometries / textures before: ${baseline}, after: ${memory()}.`,
  };
}

/** Runs every check synchronously on the battle's current frame; the isolation check is skipped when the battlefield has no units. */
export function runChecks(r: THREE.WebGLRenderer, battle: Battle, spearman: BakedModel, serpent: BakedModel): CheckResult[] {
  return [
    animation(r, spearman, 'Baked animation plays'),
    animation(r, serpent, 'Baked animation plays (skinned, two bones per vertex)'),
    teams(r, spearman),
    growth(r, spearman),
    levels(r, spearman),
    isolation(r, battle, spearman),
    lifecycle(r, spearman),
    ...outlineChecks(r),
    ...spriteChecks(r),
  ];
}
