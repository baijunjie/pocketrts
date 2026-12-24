/** Interactive demo of @pocketrts/three: the battlefield, the portraits beside it, and the pixel checks. */
import * as THREE from 'three';
import { Battle, LOD_PX, TEAMS } from './battle.js';
import { type CheckResult, runChecks } from './checks.js';
import { interact } from './interact.js';
import { serpent, spearman } from './models.js';
import { type PortraitSpec, portraitKit } from './portraits.js';
import './style.css';

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;

const TEAM_NAMES = ['Red', 'Blue', 'Gold', 'Green'], MODEL_NAMES = ['Spearman', 'Serpent'], SIZES = [64, 128, 256];
const team = $<HTMLSelectElement>('#team'), model = $<HTMLSelectElement>('#model'), size = $<HTMLSelectElement>('#size');
// Filled before the renderer exists, so the selects read properly even when WebGL is missing
TEAM_NAMES.forEach((name, i) => team.add(new Option(name, String(i))));
MODEL_NAMES.forEach((name, i) => model.add(new Option(name, String(i))));
SIZES.forEach(px => size.add(new Option(`${px} px`, String(px), px === 128, px === 128)));

const canvas = $<HTMLCanvasElement>('#field');

function display(selector: string, value: string): void {
  const el = $(selector);
  if (el.textContent !== value) el.textContent = value;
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

function createScene(renderer: THREE.WebGLRenderer) {
  const models = [spearman(), serpent()];
  const battle = new Battle(models);
  const counts = { drawn: 0, hits: 0 };
  const studio = portraitKit(renderer, models, counts);
  return {
    battle, models, studio, counts,
    dispose() {
      battle.dispose();
      studio.dispose();
      for (const model of models) model.dispose();
    },
  };
}

function mount(renderer: THREE.WebGLRenderer): void {
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  renderer.shadowMap.enabled = true;
  // Reset just before the field pass so its shadow calls count and the portraits never do.
  renderer.info.autoReset = false;
  const count = $<HTMLInputElement>('#count'), zoom = $<HTMLInputElement>('#zoom');
  const paused = $<HTMLInputElement>('#paused'), levels = $<HTMLInputElement>('#levels');
  const detail = $<HTMLSelectElement>('#detail'), every = $<HTMLInputElement>('#every');
  const outline = $<HTMLInputElement>('#outline'), overlap = $<HTMLInputElement>('#overlap');
  const shield = $<HTMLInputElement>('#shield'), samples = $<HTMLSelectElement>('#samples');
  const resolution = $<HTMLSelectElement>('#resolution');
  const outlineHint = $('#outline-status').textContent;
  const bars = $<HTMLInputElement>('#bars'), effects = $<HTMLInputElement>('#effects');
  const portrait = $<HTMLCanvasElement>('#portrait'), atlas = $<HTMLCanvasElement>('#atlas');
  const roster = $('#roster'), warm = $<HTMLButtonElement>('#warm');
  const controls = document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, #clear, #run-checks, #name-more, #redraw, #warm');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  paused.checked = reduced.matches;
  reduced.addEventListener('change', () => { if (reduced.matches) paused.checked = true; });
  $('#thresholds').textContent = LOD_PX.join(' and ');
  let scene: ReturnType<typeof createScene> | undefined;
  let angle = 0;
  let t = 0, last = 0, frames = 0, fpsAt = 0, request = 0;
  const cancelGesture = interact(canvas, () => scene?.battle, zoom);

  function populate(): void {
    if (!scene) return;
    const n = count.valueAsNumber, snakes = Math.round(n / 8);
    if (n === 0) overlap.checked = false;
    overlap.disabled = n === 0;
    scene.battle.populate([n, snakes]);
    $('#count-out').textContent = `${n} spearmen + ${snakes} serpents`;
    count.setAttribute('aria-valuetext', `${n} spearmen and ${snakes} serpents`);
  }

  /** Every combination the page offers, in the order they are warmed */
  const specs: PortraitSpec[] = SIZES.flatMap(px => MODEL_NAMES.flatMap((_m, m) => TEAMS.map((_c, i) => ({ model: m, team: i, size: px }))));
  let cancelWarm: (() => void) | undefined;
  const nameMore = $<HTMLButtonElement>('#name-more');
  let shownAtlas = -1, shownRoster = '';

  function drawPortrait(): void {
    // A lost context keeps the last picture
    if (!scene || renderer.getContext().isContextLost()) return;
    const { studio, counts } = scene;
    const spec: PortraitSpec = { model: Number(model.value), team: Number(team.value), size: Number(size.value) };
    if (every.checked) studio.invalidate(s => s.model === spec.model && s.team === spec.team && s.size === spec.size);
    else if (studio.has(spec)) counts.hits++;
    const image = studio.get(spec);
    portrait.width = portrait.height = spec.size;
    portrait.getContext('2d')!.drawImage(image, 0, 0);
    const label = `${TEAM_NAMES[spec.team]} ${MODEL_NAMES[spec.model].toLowerCase()}`;
    portrait.setAttribute('aria-label', `${label} portrait`);
    display('#portrait-label', `${label}, ${spec.size} px`);
  }

  /** The cached portraits and their counts, redrawn only when the cache changed */
  function showCache(): void {
    const { studio, counts } = scene!;
    const cached = specs.filter(s => studio.has(s)), state = cached.map(s => specs.indexOf(s)).join();
    display('#portrait-stats', `${counts.drawn} drawn, ${counts.hits} from the cache, ${cached.length} of ${specs.length} cached`);
    if (state === shownRoster) return;
    shownRoster = state;
    // Copies: drawing them must not count as use of the cached images
    roster.replaceChildren(...cached.map(s => {
      const copy = document.createElement('canvas');
      copy.width = copy.height = 40;
      copy.getContext('2d')!.drawImage(studio.get(s), 0, 0, 40, 40);
      return copy;
    }));
  }

  function stopWarming(): void {
    cancelWarm?.();
    cancelWarm = undefined;
    warm.textContent = 'Draw all when idle';
  }

  function showAtlas(battle: Battle): void {
    const { sprites } = battle, { layers } = sprites.kit;
    const { canvas: picture } = sprites.kit.atlas, list = Object.values(layers);
    display('#sprite-stats', `${list.reduce((n, b) => n + b.count, 0)} sprites in ${list.filter(b => b.count).length} draw calls`);
    nameMore.disabled = !sprites.capNames(battle.armies);
    const waiting = sprites.full ? '. No room for more names'
      : sprites.pending ? `. ${sprites.pending} names wait for units to come into view` : '';
    display('#atlas-stats', `Atlas ${picture.width} × ${picture.height} texels, ${sprites.drawn} images${waiting}`);
    if (shownAtlas === sprites.revision) return;
    shownAtlas = sprites.revision;
    atlas.width = picture.width;
    atlas.height = picture.height;
    atlas.getContext('2d')!.drawImage(picture, 0, 0);
  }

  function configureOutline(): void {
    if (!scene) return;
    const { battle } = scene;
    const issue = battle.kit.setOutline(renderer, outline.checked ? battle.outline : undefined);
    if (issue) outline.checked = false;
    outline.disabled = !!issue;
    samples.disabled = !outline.checked;
    $('#outline-status').textContent = issue ? 'Outlines are unavailable on this renderer. The scene still draws normally.' : outlineHint;
  }

  function update(battle: Battle): void {
    const ratio = Math.min(2, window.devicePixelRatio) * Number(resolution.value);
    if (ratio !== renderer.getPixelRatio()) renderer.setPixelRatio(ratio);
    battle.overlap = overlap.checked;
    battle.shield.visible = shield.checked;
    const w = Math.max(1, canvas.clientWidth), h = Math.max(1, canvas.clientHeight);
    if (canvas.width !== Math.floor(w * renderer.getPixelRatio()) || canvas.height !== Math.floor(h * renderer.getPixelRatio())) {
      renderer.setSize(w, h, false);
    }
    if (battle.camera.aspect !== w / h) {
      battle.camera.aspect = w / h;
      battle.camera.updateProjectionMatrix();
    }
    if (battle.distance !== zoom.valueAsNumber) battle.view(zoom.valueAsNumber, battle.angle);
    battle.showLevels = levels.checked;
    battle.level = detail.value === 'auto' ? undefined : Number(detail.value);
    battle.sprites.show.bars = bars.checked;
    battle.sprites.show.effects = effects.checked;
    battle.update(t, canvas.height, w, h);
  }

  function stats(): void {
    const battle = scene?.battle;
    const { geometries, textures } = renderer.info.memory;
    const units = battle?.armies.reduce((n, a) => n + a.units.length, 0) ?? 0;
    const batches = battle?.armies.reduce((n, a) => n + a.lods.batches.filter(b => b.count > 0).length, 0) ?? 0;
    const [full, mid, low] = battle?.perLevel ?? [0, 0, 0];
    display('#calls', String(renderer.info.render.calls));
    display('#visible', `${full + mid + low} / ${units}`);
    display('#batches', `${batches} / ${battle?.props.children.length ?? 0}`);
    display('#memory', `${geometries} / ${textures}`);
    display('#capacity', battle?.armies[0].lods.batches.map(b => b.capacity).join(' / ') ?? '–');
    display('#full', String(full));
    display('#mid', String(mid));
    display('#low', String(low));
    $('.levels').classList.toggle('tint', levels.checked);
    const unit = battle?.selected;
    const label = unit ? `${team.options[unit.team].text} · ${unit.label}` : 'No unit selected';
    display('#selection', label);
    display('#selected-level', unit ? unit.level === undefined ? 'Outside view' : ['Full', 'Mid', 'Low'][unit.level] : '');
    display('#zoom-out', battle ? `${battle.camera.position.length().toFixed(1)} m` : '–');
  }

  function frame(now: number): void {
    if (!scene) return;
    const { battle } = scene;
    if (!paused.checked) t += Math.max(0, Math.min(0.1, (now - last) / 1000));
    last = now;
    update(battle);
    renderer.info.reset();
    battle.kit.render(renderer, battle.scene, battle.camera, Number(samples.value));
    stats();
    showAtlas(battle);
    if (every.checked) drawPortrait();
    showCache();
    frames++;
    if (now - fpsAt >= 500) {
      $('#fps').textContent = String(Math.round(frames * 1000 / (now - fpsAt)));
      frames = 0;
      fpsAt = now;
    }
    request = requestAnimationFrame(frame);
  }

  function check(): CheckResult[] {
    if (!scene) return [];
    const { battle, models } = scene;
    update(battle);
    const results = runChecks(renderer, battle, models[0], models[1]);
    showChecks(results);
    return results;
  }

  function release(): void {
    cancelAnimationFrame(request);
    cancelGesture();
    stopWarming();
    shownAtlas = -1;
    shownRoster = '';
    if (scene) angle = scene.battle.angle;
    scene?.dispose();
    scene = undefined;
    renderer.renderLists.dispose();
    renderer.info.reset();
    renderer.clear();
    stats();
    display('#sprite-stats', '');
    display('#atlas-stats', '');
    display('#portrait-stats', '');
    atlas.width = atlas.height = 1;
    $('#fps').textContent = '–';
    $('#checks').replaceChildren();
    $('#checks-status').textContent = 'Rebuild the scene to run checks.';
  }

  function rebuild(reset = false): void {
    release();
    scene = createScene(renderer);
    scene.battle.view(zoom.valueAsNumber, reset ? 0 : angle);
    t = frames = 0;
    for (const control of controls) control.disabled = false;
    configureOutline();
    canvas.tabIndex = 0;
    $('#empty').hidden = true;
    $('.portraits').hidden = false;
    populate();
    drawPortrait();
    $('#checks-status').textContent = 'Run the checks on this scene.';
    last = fpsAt = performance.now();
    request = requestAnimationFrame(frame);
  }

  outline.addEventListener('change', configureOutline);
  count.addEventListener('input', () => {
    populate();
    if (scene) update(scene.battle);
  });
  for (const select of [model, team, size]) select.addEventListener('change', drawPortrait);
  canvas.addEventListener('webglcontextrestored', drawPortrait);
  $('#redraw').addEventListener('click', () => {
    stopWarming();
    scene?.studio.invalidate();
    drawPortrait();
  });
  warm.addEventListener('click', () => {
    if (cancelWarm) stopWarming();
    else if (scene) {
      if (specs.every(s => scene!.studio.has(s))) return;
      warm.textContent = 'Stop drawing';
      cancelWarm = scene.studio.warm(specs, stopWarming);
    }
  });
  nameMore.addEventListener('click', () => scene?.battle.sprites.nameMore(60));
  $('#run-checks').addEventListener('click', check);
  (window as unknown as { threeDemoChecks: () => CheckResult[] }).threeDemoChecks = check;
  $('#clear').addEventListener('click', () => {
    release();
    for (const control of controls) control.disabled = true;
    canvas.tabIndex = -1;
    $('#empty').hidden = false;
    $('.portraits').hidden = true;
    $('#scene-status').textContent = renderer.info.memory.textures
      ? 'Scene cleared. The renderer keeps a lighting texture for reuse.'
      : 'Scene cleared. The renderer is ready to reuse.';
    $('#rebuild').focus({ preventScroll: true });
  });
  $('#rebuild').addEventListener('click', () => {
    rebuild();
    $('#scene-status').textContent = 'Scene rebuilt with your settings. Pick a unit to inspect it.';
  });
  $('#reset').addEventListener('click', () => {
    count.value = count.defaultValue;
    zoom.value = zoom.defaultValue;
    levels.checked = every.checked = outline.checked = shield.checked = overlap.checked = false;
    samples.selectedIndex = resolution.selectedIndex = 0;
    team.selectedIndex = model.selectedIndex = detail.selectedIndex = 0;
    size.value = '128';
    bars.checked = effects.checked = true;
    paused.checked = reduced.matches;
    rebuild(true);
    $('#scene-status').textContent = 'Default army, camera and detail restored.';
  });
  window.addEventListener('pagehide', e => {
    if (e.persisted) return;
    release();
    renderer.dispose();
  });
  rebuild();
  check();
  last = fpsAt = performance.now();
}

function createRenderer(): THREE.WebGLRenderer | undefined {
  try {
    const context = canvas.getContext('webgl2', { antialias: true });
    if (context) return new THREE.WebGLRenderer({ canvas, context });
  } catch {
    // A browser may expose WebGL 2 but fail to initialize the driver.
  }
}

const renderer = createRenderer();
if (renderer) {
  mount(renderer);
} else {
  $('#no-webgl').hidden = false;
  $('main .workbench').hidden = $('.portraits').hidden = true;
  for (const el of document.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>('input, select, button')) el.disabled = true;
  $('#checks-status').textContent = 'The checks could not run without WebGL 2.';
}
