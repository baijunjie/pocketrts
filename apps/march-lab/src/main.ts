/**
 * The lab page: pick a scenario, it runs in a worker while the page replays the recorded steps (play, pause, step,
 * speed, timeline), draws the overlays and shows the metrics at the replayed step, over the whole run, in the
 * committed baseline (the march before the rebuild) and in the committed current results (`current.json`).
 */
import { ARMY } from '@pocketrts/grid-demo/armies';
import baselineJson from '../baseline.json';
import currentJson from '../current.json';
import type { ClassAtOpenings, Metrics } from './metrics.js';
import { NO_PLACE, type Frame } from './record.js';
import { CELL, DT } from './runner.js';
import { SCENARIOS, scenarioOf, type Scenario } from './scenarios.js';
import type { FromWorker, ToWorker } from './worker.js';
import './style.css';

const baseline = baselineJson as unknown as { scenarios: Record<string, Metrics> };
const current = currentJson as unknown as { scenarios: Record<string, Metrics> };
const Q = 8;

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector<T>(sel)!;
const canvas = $<HTMLCanvasElement>('#map');
const ctx = canvas.getContext('2d')!;
const select = $<HTMLSelectElement>('#scenario');
const variantSel = $<HTMLSelectElement>('#variant');
const variantField = $('#variant-field');
const playBtn = $<HTMLButtonElement>('#play');
const speedSel = $<HTMLSelectElement>('#speed');
const zoomSel = $<HTMLSelectElement>('#zoom');
const timeline = $<HTMLInputElement>('#timeline');
const timeOut = $<HTMLOutputElement>('#time');
const statusEl = $('#status');
const show = {
  places: $<HTMLInputElement>('#show-places'),
  links: $<HTMLInputElement>('#show-links'),
  trail: $<HTMLInputElement>('#show-trail'),
  band: $<HTMLInputElement>('#show-band'),
  spots: $<HTMLInputElement>('#show-spots'),
  openings: $<HTMLInputElement>('#show-openings'),
};

// Scenarios by family (`Scenario.family`, or one of its own), the families by group (`Scenario.step` of their first
// scenario), each group under its topic; the first choice picks a family, the second its variant
const GROUPS = ['', 'Width, bends and narrow crossings', 'Turning back', 'Cohesion and units standing apart', 'Narrow places', 'Scattered obstacles', 'Openings close together', 'The grand tour', 'Speed changes from the game', 'Meeting what the column cannot keep clear of'];
const familyOf = (sc: Scenario): string => sc.family ?? sc.id;
const families = new Map<string, Scenario[]>();
for (const sc of SCENARIOS) {
  const members = families.get(familyOf(sc));
  if (members) members.push(sc);
  else families.set(familyOf(sc), [sc]);
}
for (let s = 1; s < GROUPS.length; s++) {
  const group = document.createElement('optgroup');
  group.label = GROUPS[s];
  for (const [key, [first]] of families) if (first.step === s) group.append(new Option(first.family ?? first.name, key));
  select.append(group);
}

/** Shows the scenario's family and its variant in the two choices; the variant choice only for a family of several. */
function pick(sc: Scenario): void {
  const members = families.get(familyOf(sc))!;
  select.value = familyOf(sc);
  variantSel.replaceChildren(...members.map(m => new Option(m.variant ?? m.name, m.id)));
  variantSel.value = sc.id;
  variantField.hidden = members.length < 2;
}
const wanted = new URLSearchParams(location.search).get('s');
pick((wanted && scenarioOf(wanted)) || SCENARIOS[0]);

$('#legend').replaceChildren(...ARMY.classes.map(c => {
  const li = document.createElement('li');
  const dot = document.createElement('span');
  dot.className = 'dot';
  dot.style.background = c.color;
  li.append(dot, c.name);
  return li;
}));

// ---- The run being replayed ----
interface Loaded {
  id: string;
  N: number;
  ucls: Uint8Array;
  w: number;
  h: number;
  block: Uint8Array;
  mud: Uint8Array;
  frames: Frame[];
  spots: { tick: number; xy: Int32Array }[];
  snaps: { tick: number; m: Metrics }[];
  done: boolean;
}
let run: Loaded | null = null;
let worker: Worker | null = null;
/** What the status says once the run has failed (empty while it has not): it stays. */
let failure = '';
/** The replayed step, as a fraction while playing (drawn between the two steps it falls between); whole when paused. */
let at = 0;
let playing = true;
/** The replay's speed, in steps per second: the chosen speed, or less while the run is computed slower than that. */
let rate = 0;
/**
 * Seconds of replay kept computed ahead while the run is still computing: the replay slows down as the computed part
 * ahead of it shrinks below this, so it follows a run that computes slower than the chosen speed at the run's own
 * speed instead of catching up, standing still and jumping on with each batch.
 */
const LEAD = 1;
/** Seconds over which the replay's speed eases to a new one, so a change of speed does not jerk. */
const EASE = 0.25;

function load(id: string): void {
  worker?.terminate();
  run = null;
  at = 0;
  // Nothing of the scenario shown before stays on the page while this one starts
  tbody.replaceChildren();
  shownKey = '';
  timeline.max = '0';
  timeline.value = '0';
  timeOut.textContent = '0.0 s';
  statusEl.textContent = '(starting…)';
  history.replaceState(null, '', `?s=${id}`);
  $('#about').textContent = scenarioOf(id)?.about ?? '';
  worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  failure = '';
  const failed = (message: string): void => {
    const s = run ? (Math.max(0, run.frames.length - 1) * DT).toFixed(1) : '0.0';
    failure = `(run failed at ${s} s: ${message})`;
    statusEl.textContent = failure;
    if (run) {
      run.done = true;
      timeline.max = String(Math.max(0, run.frames.length - 1));
    }
    worker?.terminate();
  };
  worker.onerror = e => {
    e.preventDefault();
    failed(e.message || 'the worker stopped');
  };
  worker.onmessageerror = () => failed('a message from the worker could not be read');
  worker.onmessage = (e: MessageEvent<FromWorker>) => {
    const msg = e.data;
    if (msg.type === 'error') failed(msg.message);
    else if (msg.type === 'info') {
      run = { id, ...msg, frames: [], spots: [], snaps: [], done: false };
      resize();
    } else if (run) {
      run.frames.push(...msg.frames);
      run.spots.push(...msg.spots);
      run.snaps.push(...msg.snaps);
      run.done = msg.done;
      // While the run is still computing, the slider spans the run's length in current.json, so its thumb does not
      // slide back each time a batch lengthens the computed part
      const expected = run.done ? 0 : (current.scenarios[id]?.ticks ?? 0);
      timeline.max = String(Math.max(run.frames.length - 1, expected));
      showStatus();
    }
  };
  worker.postMessage({ type: 'run', id } satisfies ToWorker);
}
select.addEventListener('change', () => {
  pick(families.get(select.value)![0]);
  load(variantSel.value);
});
variantSel.addEventListener('change', () => load(variantSel.value));

function showStatus(): void {
  if (!run || failure) return;
  const s = ((run.frames.length - 1) * DT).toFixed(1);
  // (a replay that has caught up with the run stands still until more of it is computed: say so, it is not the army
  // that is stuck; and a replay slower than the chosen speed says how fast it goes)
  const waiting = playing && at >= run.frames.length - 1;
  const speed = rate * DT, slowed = playing && speed < 0.95 * Number(speedSel.value);
  const text = run.done
    ? `(run complete: ${s} s)`
    : waiting
      ? `(the replay is waiting for the run: computed ${s} s so far)`
      : slowed
        ? `(computing… ${s} s so far; replaying at ${speed.toFixed(1)}×, as fast as the run is computed)`
        : `(computing… ${s} s so far)`;
  if (statusEl.textContent !== text) statusEl.textContent = text;
}

// ---- Controls ----
const setPlaying = (p: boolean): void => {
  playing = p;
  playBtn.textContent = p ? 'Pause' : 'Play';
  // (paused, the picture is a whole step, the one the time, the timeline and the metrics show)
  if (!p) {
    at = Math.floor(at);
    rate = 0;
  }
};
playBtn.addEventListener('click', () => {
  if (run && !playing && at >= run.frames.length - 1 && run.done) {
    // A replay of a run computed to its end goes at the chosen speed from the start
    at = 0;
    rate = Number(speedSel.value) / DT;
  }
  setPlaying(!playing);
});
$('#step').addEventListener('click', () => {
  setPlaying(false);
  at = Math.floor(at) + 1;
});
$('#back').addEventListener('click', () => {
  setPlaying(false);
  at = Math.max(0, Math.ceil(at) - 1);
});
timeline.addEventListener('input', () => {
  setPlaying(false);
  at = Number(timeline.value);
});
zoomSel.addEventListener('change', () => resize());

// ---- Drawing ----
let scale = 1;
function resize(): void {
  if (!run) return;
  const view = $('#view');
  const fit = view.clientWidth / (run.w * CELL);
  const z = Number(zoomSel.value);
  scale = fit * z;
  const dpr = window.devicePixelRatio || 1;
  canvas.style.width = `${run.w * CELL * scale}px`;
  canvas.style.height = `${run.h * CELL * scale}px`;
  canvas.width = Math.round(run.w * CELL * scale * dpr);
  canvas.height = Math.round(run.h * CELL * scale * dpr);
}
new ResizeObserver(() => resize()).observe($('#view'));

const P = { bg: '#f4f1ea', wall: '#57534e', mud: '#c9b48a', place: 'rgba(20,20,20,0.55)', link: 'rgba(200,30,30,0.7)', trail: '#9a3412', band: '#c2410c', spot: 'rgba(0,0,0,0.3)', goal: '#d97706', opening: '#2563eb', outline: '#fff', probe: '#7c2d12' };

/**
 * `a` to `b` by `t`, element by element; an element that is `none` in either (a unit with no place) stays as in `a`,
 * and so does one `b` has none of.
 */
function lerp(a: ArrayLike<number>, b: ArrayLike<number>, t: number, none?: number): Float32Array {
  const out = Float32Array.from(a);
  for (let i = 0; i < out.length && i < b.length; i++) if (none === undefined || (a[i] !== none && b[i] !== none)) out[i] += (b[i] - a[i]) * t;
  return out;
}

/** What is drawn of the run at a step that may lie between two recorded ones. */
interface View {
  pos: ArrayLike<number>;
  place: ArrayLike<number>;
  bands: ArrayLike<number>[];
  probes: ArrayLike<number>;
  goal: number;
}

/**
 * The run at `at`: at a whole step as recorded, between two steps every unit, place, trail and probe on its way from
 * the one to the next, so the replay moves evenly at any speed and on any screen. (Trails and probes are taken as they
 * are at the earlier step where the columns on their way differ between the two.)
 */
function viewAt(r: Loaded, at: number): View {
  const k = Math.min(r.frames.length - 1, Math.floor(at));
  const a = r.frames[k], b = r.frames[k + 1], t = at - k;
  if (!b || t <= 0) return a;
  const same = a.bands.length === b.bands.length;
  return {
    pos: lerp(a.pos, b.pos, t),
    place: lerp(a.place, b.place, t, NO_PLACE),
    bands: same ? a.bands.map((x, n) => lerp(x, b.bands[n], t)) : a.bands,
    probes: same ? lerp(a.probes, b.probes, t) : a.probes,
    goal: a.goal,
  };
}

/** The goal spots at `at`, between two steps on their way from the one to the next, as the units are. */
function spotsAt(r: Loaded, at: number): ArrayLike<number> | null {
  const k = Math.floor(at), t = at - k;
  let a: Int32Array | null = null, b: Int32Array | null = null;
  for (const s of r.spots) {
    if (s.tick <= k) a = s.xy;
    if (s.tick <= k + 1) b = s.xy;
  }
  return a && b && a !== b && t > 0 && a[0] !== NO_PLACE && b[0] !== NO_PLACE ? lerp(a, b, t) : a;
}

function draw(): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = P.bg;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  if (!run || !run.frames.length) return;
  const r = run;
  const f = viewAt(r, at);
  const px = canvas.width / (r.w * CELL);
  ctx.setTransform(px, 0, 0, px, 0, 0);
  const cell = CELL;
  for (let c = 0; c < r.w * r.h; c++) {
    if (!r.block[c] && !r.mud[c]) continue;
    ctx.fillStyle = r.block[c] ? P.wall : P.mud;
    ctx.fillRect((c % r.w) * cell, ((c / r.w) | 0) * cell, cell + 0.5 / px, cell + 0.5 / px);
  }
  const css = (window.devicePixelRatio || 1) / px;
  const sc = scenarioOf(r.id);
  if (show.openings.checked && sc?.openings) {
    ctx.strokeStyle = P.opening;
    ctx.lineWidth = Math.max(1, 1.5 * css);
    ctx.setLineDash([4 * css, 3 * css]);
    for (const o of sc.openings) {
      const [x0, y0, x1, y1] = o.rect;
      ctx.strokeRect(x0 * cell, y0 * cell, (x1 - x0 + 1) * cell, (y1 - y0 + 1) * cell);
    }
    ctx.setLineDash([]);
  }
  if (f.goal >= 0) {
    ctx.strokeStyle = P.goal;
    ctx.lineWidth = Math.max(2, 2 * css);
    ctx.strokeRect((f.goal % r.w) * cell, ((f.goal / r.w) | 0) * cell, cell, cell);
  }
  if (show.spots.checked) {
    const sp = spotsAt(r, Math.min(r.frames.length - 1, at));
    if (sp && sp[0] !== NO_PLACE) {
      ctx.strokeStyle = P.spot;
      ctx.lineWidth = Math.max(0.5, css);
      ctx.beginPath();
      for (let i = 0; i < r.N; i++) {
        const rad = ARMY.classes[r.ucls[i]].radius;
        ctx.moveTo(sp[2 * i] / Q + rad, sp[2 * i + 1] / Q);
        ctx.arc(sp[2 * i] / Q, sp[2 * i + 1] / Q, rad, 0, Math.PI * 2);
      }
      ctx.stroke();
    }
  }
  // (every column on its way: one, or one per body of units where the army stood apart when it was ordered)
  f.bands.forEach((b, n) => {
    if (b.length && show.band.checked) {
      ctx.strokeStyle = P.band;
      ctx.lineWidth = Math.max(1, 1.25 * css);
      ctx.setLineDash([4 * css, 4 * css]);
      for (const o of [2, 4]) {
        ctx.beginPath();
        for (let j = 0; j < b.length; j += 6) ctx.lineTo(b[j + o], b[j + o + 1]);
        ctx.stroke();
      }
      ctx.setLineDash([]);
    }
    if (b.length && show.trail.checked) {
      ctx.strokeStyle = P.trail;
      ctx.lineWidth = Math.max(2, 2 * css);
      ctx.beginPath();
      for (let j = 0; j < b.length; j += 6) ctx.lineTo(b[j], b[j + 1]);
      ctx.stroke();
      const px = f.probes[2 * n], py = f.probes[2 * n + 1], d = 5 * css + 3;
      ctx.fillStyle = P.probe;
      ctx.beginPath();
      ctx.moveTo(px, py - d);
      ctx.lineTo(px + d, py);
      ctx.lineTo(px, py + d);
      ctx.lineTo(px - d, py);
      ctx.fill();
    }
  });
  if (show.links.checked) {
    // A unit more than a cell from its place: a red line to it
    ctx.strokeStyle = P.link;
    ctx.lineWidth = Math.max(0.75, css);
    ctx.beginPath();
    for (let i = 0; i < r.N; i++) {
      if (f.place[2 * i] === NO_PLACE) continue;
      const ux = f.pos[2 * i] / Q, uy = f.pos[2 * i + 1] / Q, qx = f.place[2 * i] / Q, qy = f.place[2 * i + 1] / Q;
      if (Math.hypot(ux - qx, uy - qy) < CELL) continue;
      ctx.moveTo(ux, uy);
      ctx.lineTo(qx, qy);
    }
    ctx.stroke();
  }
  ctx.lineWidth = Math.max(0.5, 0.75 * css);
  ctx.strokeStyle = P.outline;
  for (let i = 0; i < r.N; i++) {
    const c = ARMY.classes[r.ucls[i]];
    ctx.fillStyle = c.color;
    ctx.beginPath();
    ctx.arc(f.pos[2 * i] / Q, f.pos[2 * i + 1] / Q, c.radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
  }
  if (show.places.checked) {
    ctx.fillStyle = P.place;
    const d = Math.max(1, 1.5 * css);
    for (let i = 0; i < r.N; i++) {
      if (f.place[2 * i] === NO_PLACE) continue;
      ctx.fillRect(f.place[2 * i] / Q - d / 2, f.place[2 * i + 1] / Q - d / 2, d, d);
    }
  }
}

// ---- Metrics panel ----
type Dir = 1 | -1 | 0;
/** Two values as "a / b", or nothing where either is missing (an entry of the baseline made before it was measured). */
const pair = (a: number | undefined, b: number | undefined): string | undefined => (a === undefined || b === undefined ? undefined : `${a} / ${b}`);
/** Label, value, and which way is better (1 higher, -1 lower, 0 neither). */
const ROWS: (readonly [string] | readonly [string, (m: Metrics) => number | string | undefined, Dir])[] = [
  ['Time'],
  ['Finish time (s)', m => m.finishS, -1],
  ['Ideal time (s)', m => m.idealS, 0],
  ['Finish ÷ ideal', m => m.finishRatio, -1],
  ['Start delay (s)', m => m.startDelayS, -1],
  ['Last order: front rank sets off after (s)', m => m.frontGoS, -1],
  ['Longest front stall (s)', m => m.frontStallMaxS, -1],
  ['Longest wait at an entry (s)', m => m.entryWaitMaxS, -1],
  ['Longest held up on its own way (s)', m => m.heldMaxS, -1],
  ['Held up on its own way (unit-s)', m => m.heldUnitS, -1],
  ['Milling: units / unit-seconds', m => pair(m.millUnits, m.millUnitS), 0],
  ['Least share of an opening\'s capacity', m => m.openShareMin, 1],
  ['Openings used (5% of the units or more)', m => m.openingsUsed, 0],
  ['Share of units through other openings than the main one', m => m.openSideShare, 0],
  ['Arrival formation complete after (s)', m => m.formationS, -1],
  ['Finished / gave up', m => `${m.finished ? 'yes' : 'no'} / ${m.gaveUp}`, 0],
  ['Places'],
  ['Mean distance from place (cells)', m => m.placeDistMean, -1],
  ['Peak step mean distance (cells)', m => m.placeDistPeak, -1],
  ['Unit-seconds on the far side of an obstacle from its place', m => m.farSideUnitS, -1],
  ['Times a place came onto an obstacle from open ground', m => m.placeCrossings, -1],
  ['Place-seconds a body on the place would reach into an obstacle', m => m.placeBodyS, -1],
  ['Side steps out and back with the straight way clear', m => m.sideSteps, -1],
  ['Side steps: cells out, summed', m => m.sideStepCells, -1],
  ['Steps with places moving back', m => m.placeBackTicks, -1],
  ['Rank-end steps moving back', m => m.rankEndBackTicks, -1],
  ['Member-steps place faster than full speed', m => m.overSpeedMemberTicks, -1],
  ['Highest place speed ÷ full speed', m => m.overSpeedMax, -1],
  ['Since the last order'],
  ['Walked ÷ straight line to the spot (max)', m => m.walkRatioMax, -1],
  ['Walked ÷ straight line to the spot (95th percentile)', m => m.walkRatioP95, -1],
  ['Pairs that changed order along the way (share)', m => m.orderInvertShare, -1],
  ['Front pace'],
  ['Front pace on bends (share)', m => m.bendPaceShare, 1],
  ['Front pace on straights (share)', m => m.straightPaceShare, 1],
  ['Time on bends (s)', m => m.bendS, 0],
  ['Units'],
  [`Units cut off > 3 s (episodes)`, m => m.cutOffUnits, -1],
  ['Longest cut off (s)', m => m.cutOffMaxS, -1],
  ['Most at goal spots while column far', m => m.earlyHomeMax, -1],
  ['Speed after leaving ÷ pace (mean)', m => m.leftSpeedMean, 0],
  ['Speed after leaving ÷ pace (max)', m => m.leftSpeedMax, -1],
  ['Member-steps with disc over a wall', m => m.wallOverlapMemberTicks, -1],
  ['Steps with units overlapping over half', m => m.heavyOverlapTicks, -1],
  ['Most such pairs in one step', m => m.heavyOverlapPairsMax, -1],
  ['Pair-seconds of such overlaps', m => m.heavyOverlapPairS, -1],
  ['Steps with the probe off the map', m => m.probeOffMapTicks, -1],
  ['Largest gap behind a rank, front moving (cells)', m => m.rankGapMax, -1],
  ['Leaving: largest distance to spot across the facing (cells)', m => m.leaveLateralMax, -1],
  ['Leaving: largest distance to spot (cells)', m => m.leaveDistMax, -1],
  ['Deploying: speed on its place ÷ pace (max)', m => m.deployPaceMax, -1],
  ['Ranks on their spots before the rank ahead', m => m.rankHomeInversions, -1],
  ['Place speed across its way ÷ full speed (max)', m => m.placeSideSpeedMax, -1],
  ['Unit speed ÷ full speed (max)', m => m.unitSpeedMax, -1],
  ['Front rank stop-and-go cycles', m => m.frontStopGo, -1],
  ['Front rank speed change per second ÷ pace (mean)', m => m.frontSpeedChange, -1],
  ['Member-steps above full speed', m => m.unitOverSpeedTicks, -1],
  ['Motion reversals per member-second marching', m => m.jitterRate, -1],
  ['Motion reversals per second, worst unit', m => m.jitterWorst, -1],
  ['Walked ÷ shortest way to where it stands (max)', m => m.pathRatioMax, -1],
  ['Walked ÷ shortest way to where it stands (95th percentile)', m => m.pathRatioP95, -1],
  ['Unit-seconds at goal spots while column far', m => m.earlyHomeUnitS, -1],
  ['Share of steps after leaving above 1.1 × pace', m => m.leftFastShare, -1],
  ['Member-steps with places moving back', m => m.placeBackMemberTicks, -1],
  ['Most overlapping pairs on their places, front moving', m => m.marchOverlapPairsMax, -1],
  ['Furthest a place stood outside its room (cells)', m => m.placeOutsideMax, -1],
  ['Unit speed in or leaving a march ÷ pace (max)', m => m.unitPaceMax, -1],
  ['Column shape'],
  ['Seconds with a place outside the lane', m => m.laneOutS, -1],
  ['Lane cells over obstacles', m => m.laneWallCells, -1],
  ['Place-seconds on obstacles', m => m.placeInWallS, -1],
  ['Slanted neighbours while forming up (share)', m => m.formSlantShare, -1],
  ['Slanted neighbours over the march (share, max)', m => m.slantShareMax, -1],
  ['Places apart from their rank (share, max)', m => m.holeShareMax, -1],
  ['Row middle off the trail (spacings, max)', m => m.rankMidSwing, -1],
  ['Seconds with a row middle off the trail', m => m.rankMidSwingS, -1],
  ['Free half of a row off its line (spacings, max)', m => m.rankHoldSwing, -1],
  ['Seconds with a free half off its line', m => m.rankHoldSwingS, -1],
  ['Rows out of line (share)', m => m.rowBentShare, -1],
  ['Furthest from the goal a place goes over to its spot (formation sizes)', m => m.deployFarMax, -1],
  ['Least gap between places of a rank (spacings)', m => m.placeGapMin, 1],
  ['Speed changes from the game'],
  ['Unit speed ÷ its current full speed (max)', m => m.unitOverNowMax, -1],
  ['Front rank ÷ current pace (max)', m => m.paceOverMax, -1],
  ['Seconds the front rank was over the current pace', m => m.paceOverS, -1],
  ['Column drawn out (cells, max)', m => m.drawnOutMax, -1],
  ['Seconds drawn out', m => m.drawnOutS, -1],
  ['Longest closing up (s)', m => m.closeUpS, -1],
  ['Unit classes'],
  ['Places within another class\'s rows (share)', m => m.classMixShare, -1],
  ['Units among another class where they stand (share)', m => m.unitMixShare, -1],
  ['Every member on its place after (s)', m => m.formUpS, -1],
  ['Longest off its place after being on it (s)', m => m.offPlaceMaxS, -1],
  ['Units spread off the lane early', m => m.earlySpreadUnits, -1],
  ['Units with nobody of their class near (most / unit-s)', m => pair(m.looseEarlyMax, m.looseEarlyUnitS), 0],
  ['Standing apart and gathering'],
  ['Most columns on their way at once', m => m.columns, 0],
  ['Units walking alone from the order', m => m.aloneUnits, 0],
  ['Gathering: seconds until the last column sets off', m => m.gatherS, -1],
  ['Gathering: units of those columns', m => m.gatherUnits, 0],
  ['Furthest a unit went away from its spot (cells)', m => m.walkBackMax, -1],
  ['Units that left a column short of the goal', m => m.leftBehind, -1],
  ['Openings, by unit class'],
  ['Loosest class in the funnels ÷ its spacing', m => m.funnelLoose, -1],
  ['Fastest class inside the openings ÷ pace (mean)', m => m.gatePaceMean, 0],
  ['Fastest unit inside an opening ÷ pace', m => m.gatePaceMax, 0],
  ['Unit-steps inside above 2.1 × pace (share)', m => m.gateFastShare, 0],
  ['At rest'],
  ['Units with their body in an obstacle', m => m.restInWall, -1],
  ['Units with no neighbour of their class in line', m => m.restOffRowUnits, -1],
  ['Pieces the unit classes stand in, beyond one each', m => m.restClassPieces, -1],
  ['Furthest member from the goal (cells)', m => m.restFarCells, -1],
  ['Cost'],
  ['ms per step', m => m.msPerTick, -1],
  ['ms, costliest step', m => m.msPerTickMax, -1],
  ['Checksum', m => m.checksum.toString(16), 0],
];

const tbody = $('#metrics');
let shownKey = '';
function showMetrics(): void {
  if (!run) return;
  const k = Math.floor(at);
  let live: Metrics | null = null;
  for (const s of run.snaps) {
    if (s.tick > k) break;
    live = s.m;
  }
  const whole = run.done && !failure ? run.snaps[run.snaps.length - 1].m : null;
  const base = baseline.scenarios[run.id] ?? null, cur = current.scenarios[run.id] ?? null;
  const key = `${run.id}|${live ? run.snaps.indexOf(run.snaps.find(s => s.m === live)!) : -1}|${!!whole}`;
  if (key === shownKey) return;
  shownKey = key;
  const fmt = (v: number | string | undefined): string => (v === undefined ? '–' : String(v));
  const rows: string[] = [];
  for (const row of ROWS) {
    if (row.length === 1) {
      rows.push(`<tr class="group"><td colspan="5">${row[0]}</td></tr>`);
      continue;
    }
    const [label, get, dir] = row;
    const w = whole ? get(whole) : undefined, b = base ? get(base) : undefined;
    let cls = '';
    if (dir && typeof w === 'number' && typeof b === 'number' && Math.abs(w - b) > Math.max(0.05 * Math.abs(b), 1e-9)) cls = (w - b) * dir > 0 ? 'better' : 'worse';
    // (better or worse than the baseline is told by a mark as well as by colour)
    const cue = cls ? ` <span class="cue" title="${cls} than the baseline"><span aria-hidden="true">${cls === 'better' ? '✓' : '✗'}</span><span class="sr">${cls} than the baseline</span></span>` : '';
    rows.push(`<tr><td>${label}</td><td>${fmt(live ? get(live) : undefined)}</td><td class="${cls}">${fmt(w)}${cue}</td><td>${fmt(b)}</td><td>${fmt(cur ? get(cur) : undefined)}</td></tr>`);
  }
  const ops = (whole ?? live)?.openings ?? [];
  if (ops.length) {
    rows.push('<tr class="group"><td colspan="5">Openings: units through, rate ÷ capacity (units per second)</td></tr>');
    ops.forEach((o, j) => {
      const bo = base?.openings[j], co = cur?.openings[j];
      const liveO = live?.openings[j];
      rows.push(`<tr><td>${o.name} (${o.width} wide)</td><td>${liveO ? liveO.units : '–'}</td><td>${whole ? `${o.units}, ${o.rate} ÷ ${o.capacity}` : '–'}</td><td>${bo ? `${bo.units}, ${bo.rate} ÷ ${bo.capacity}` : '–'}</td><td>${co ? `${co.units}, ${co.rate} ÷ ${co.capacity}` : '–'}</td></tr>`);
    });
  }
  const cls = (whole ?? live)?.classesAtOpenings ?? [];
  if (ops.length && cls.length) {
    rows.push('<tr class="group"><td colspan="5">Unit classes at the openings: loose in the funnels / in the open, pace inside mean / max, share above 2.1 × pace</td></tr>');
    const one = (c: ClassAtOpenings | undefined): string => (c ? `${c.loose} / ${c.open}, ${c.paceMean} / ${c.paceMax}, ${c.fastShare}` : '–');
    cls.forEach((c, j) => {
      rows.push(`<tr><td>${c.name}</td><td>${one(live?.classesAtOpenings[j])}</td><td>${whole ? one(c) : '–'}</td><td>${one(base?.classesAtOpenings?.[j])}</td><td>${one(cur?.classesAtOpenings[j])}</td></tr>`);
    });
  }
  tbody.innerHTML = rows.join('');
}

// ---- Loop ----
let last = performance.now();
function frame(now: number): void {
  const dt = Math.min(now - last, 100) / 1000;
  last = now;
  if (run && run.frames.length) {
    const end = run.frames.length - 1;
    if (playing) {
      // The chosen speed is the most; while the run is still computing, the replay keeps LEAD seconds of it ahead
      const wanted = Number(speedSel.value) / DT;
      const target = run.done ? wanted : Math.min(wanted, Math.max(0, end - at) / LEAD);
      rate += (target - rate) * (1 - Math.exp(-dt / EASE));
      at += rate * dt;
      if (at >= end) {
        at = end;
        if (run.done) setPlaying(false);
      }
      showStatus();
    }
    at = Math.min(at, end);
    timeline.value = String(Math.floor(at));
    timeOut.textContent = `${(Math.floor(at) * DT).toFixed(1)} s`;
  }
  draw();
  showMetrics();
  requestAnimationFrame(frame);
}

load(variantSel.value);
requestAnimationFrame(frame);
