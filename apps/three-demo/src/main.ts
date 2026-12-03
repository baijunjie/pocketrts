/** Interactive demo of @pocketrts/three: the battlefield, the portraits beside it, and the pixel checks. */
import * as THREE from 'three';
import { Battle, LOD_PX, TEAMS } from './battle.js';
import { type CheckResult, runChecks } from './checks.js';
import { serpent, spearman } from './models.js';
import { PortraitStudio } from './portrait.js';
import './style.css';

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

const team = $<HTMLSelectElement>('#team');
// Filled before the renderer exists, so the select reads properly even when WebGL is missing
TEAMS.forEach((_c, i) => team.add(new Option(['Red', 'Blue', 'Gold', 'Green'][i], String(i))));

const canvas = $<HTMLCanvasElement>('#field');
let renderer: THREE.WebGLRenderer;
try {
  renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
} catch (e) {
  $('#no-webgl').hidden = false;
  canvas.hidden = true;
  $('.portraits').hidden = true;
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) el.disabled = true;
  $('#checks-status').textContent = 'The checks could not run without WebGL 2.';
  throw e;
}
renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
renderer.shadowMap.enabled = true;

const models = [spearman(), serpent()];
const battle = new Battle(models);
const studio = new PortraitStudio(renderer);

const count = $<HTMLInputElement>('#count'), zoom = $<HTMLInputElement>('#zoom'), paused = $<HTMLInputElement>('#paused');
const showLevels = $<HTMLInputElement>('#levels'), every = $<HTMLInputElement>('#every');

function populate(): void {
  const n = Number(count.value);
  battle.populate([n, Math.round(n / 8)]);
  $('#count-out').textContent = `${n} spearmen, ${Math.round(n / 8)} serpents`;
}
count.addEventListener('input', populate);
zoom.addEventListener('input', () => battle.zoom(Number(zoom.value)));
showLevels.addEventListener('change', () => (battle.showLevels = showLevels.checked));
populate();

const portraits = [$<HTMLCanvasElement>('#portrait-0'), $<HTMLCanvasElement>('#portrait-1')];
function drawPortraits(): void {
  const name = team.selectedOptions[0]?.text ?? '';
  models.forEach((m, i) => {
    PortraitStudio.paint(portraits[i], studio.shoot(m, TEAMS[Number(team.value)]), studio.size);
    portraits[i].setAttribute('aria-label', `${name} ${['spearman', 'serpent'][i]} portrait`);
  });
}
team.addEventListener('change', drawPortraits);

function resize(): void {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * renderer.getPixelRatio()) || canvas.height !== Math.round(h * renderer.getPixelRatio())) {
    renderer.setSize(w, h, false);
    battle.camera.aspect = w / h;
    battle.camera.updateProjectionMatrix();
  }
}

let t = 0, last = performance.now(), frames = 0, fpsAt = last;
function frame(now: number): void {
  const dt = Math.min(0.1, (now - last) / 1000);
  last = now;
  if (!paused.checked) t += dt;
  resize();
  battle.update(t, canvas.height);
  renderer.render(battle.scene, battle.camera);
  const calls = renderer.info.render.calls;
  if (every.checked) drawPortraits();
  frames++;
  if (now - fpsAt > 500) {
    $('#stats').textContent = `${Math.round((frames * 1000) / (now - fpsAt))} fps · battlefield draw calls (shadows included): ${calls} · units per level ${battle.perLevel.join(' / ')} (switching at ${LOD_PX.join(' and ')} px tall) · batch capacity ${battle.armies[0].lods.batches.map(b => b.capacity).join(' / ')}`;
    frames = 0;
    fpsAt = now;
  }
  requestAnimationFrame(frame);
}

function showChecks(results: CheckResult[]): void {
  const list = $('#checks');
  list.replaceChildren(...results.map(r => {
    const li = document.createElement('li');
    li.className = r.skipped ? 'skipped' : r.ok ? 'ok' : 'bad';
    li.innerHTML = `<strong>${r.skipped ? '–' : r.ok ? '✓' : '✗'} ${r.name}</strong><br><span class="muted"></span>`;
    li.querySelector('span')!.textContent = r.detail;
    return li;
  }));
  const passed = results.filter(r => r.ok && !r.skipped).length, skipped = results.filter(r => r.skipped).length;
  $('#checks-status').textContent = `${passed} of ${results.length} passed${skipped ? `, ${skipped} skipped` : ''} at ${new Date().toLocaleTimeString()}`;
}

/**
 * Runs the checks on the battle's current frame: they run synchronously, so the battle is not updated between their
 * snapshots. Exposed for automated browser runs.
 */
function check(): CheckResult[] {
  resize();
  battle.update(t, canvas.height);
  const results = runChecks(renderer, battle, studio, models[0], models[1]);
  showChecks(results);
  return results;
}
$('#run-checks').addEventListener('click', check);
(window as unknown as { threeDemoChecks: () => CheckResult[] }).threeDemoChecks = check;

resize();
battle.update(0, canvas.height);
drawPortraits();
check();
requestAnimationFrame(frame);
