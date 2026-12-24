import './style.css';
import { mountDeck } from './deck.js';
import { mountFitting } from './fitting.js';
import { mountPad } from './pad.js';
import { advance, arrival, coords, depart, type Aircraft, type Flight } from './flight.js';
import { CameraController, type Point } from '@pocketrts/input';
import { attachCamera } from '@pocketrts/input/browser';
import type { SelectionBox } from '@pocketrts/input/battlefield/core';
import { mountBattlefield } from '@pocketrts/input/battlefield/kit';
import { mountMinimap, worldLayer } from '@pocketrts/input/minimap/kit';
import { FlightView, bounds, width, height } from './view.js';

const map = document.querySelector<SVGSVGElement>('#map')!;
const canvas = document.querySelector<HTMLCanvasElement>('#radar')!;
const world = document.querySelector('#world')!;
const reticle = document.querySelector('#reticle')!;
const box = document.querySelector('#box')!;
const anchor = document.querySelector('#anchor')!;
const flag = document.querySelector('#flag')!;
const heading = document.querySelector('#heading')!;
const status = document.querySelector('#status')!;
const gesture = document.querySelector('#gesture')!;
const count = document.querySelector('#count')!;
const scale = document.querySelector('#scale')!;
const button = (id: string) => document.querySelector<HTMLButtonElement>(`#${id}`)!;
const aim = button('aim'), extend = button('extend'), clear = button('clear'), zoomIn = button('in'), zoomOut = button('out');
const reduced = matchMedia('(prefers-reduced-motion: reduce)');
const view = new FlightView();
const start = [{ x: 327, y: 250 }, { x: 399, y: 250 }, { x: 327, y: 315 },
  { x: 399, y: 315 }, { x: 582, y: 384 }, { x: 654, y: 384 }];
const pads = [{ x: 264, y: 420 }, { x: 686, y: 212 }];

type Drone = Aircraft & { node: Element; route: Element; selected: boolean };

function makeDrone(at: Point, index: number): Drone {
  const node = document.createElementNS(map.namespaceURI, 'g');
  node.innerHTML = `<g class="ring" fill="none">
    <circle r="23" stroke="#142f2b" stroke-width="6"/><circle r="23" stroke="#cdff73" stroke-width="3"/>
  </g><use href="#craft"/><text x="0" y="-26" text-anchor="middle" fill="white" stroke="#142f2b"
    stroke-width="4" paint-order="stroke" font-size="14" font-weight="800">${index + 1}</text>`;
  document.querySelector('#drones')!.append(node);
  const route = document.createElementNS(map.namespaceURI, 'path');
  document.querySelector('#routes')!.append(route);
  return { at, node, route, selected: false, goal: null, angle: 0 };
}
const drones = start.map(makeDrone);
let pending: Drone[] = [];
let target: Point | null = null;
let lastOrder: Flight | null = null;
let additive = false, aiming = false;
let approach: { at: Point; to: Point } | null = null;
let action = 'Ready', dirty = true;
const selected = () => drones.filter(d => d.selected);
const translate = (at: Point) => `translate(${at.x} ${at.y})`;

function select(hits: Drone[], toggle: boolean): void {
  let changed = false;
  for (const d of drones) {
    const hit = hits.includes(d);
    const next = toggle ? hit !== d.selected : hit;
    if (d.selected !== next) changed = true;
    d.selected = next;
  }
  if (changed) deck?.selectionChanged();
  dirty = true;
  const ids = drones.flatMap((d, i) => d.selected ? [i + 1] : []);
  action = ids.length ? 'Selected' : 'Cleared';
  status.textContent = ids.length ? `Selected ${ids.join(', ')}. Tap open ground to move.` : 'Selection cleared.';
}

function hit(at: Point): Drone | undefined {
  let best = Math.max(22, 20 * view.scale), result: Drone | undefined;
  for (const drone of drones) {
    const p = view.project(drone.at);
    const distance = Math.hypot(at.x - p.x, at.y - p.y);
    if (distance <= best) { best = distance; result = drone; }
  }
  return result;
}

function inBox(box: SelectionBox): Drone[] {
  return drones.filter(d => view.boxHits(d.at, box, pending.includes(d)));
}

function degrees(dx: number, dy: number): number {
  return Math.atan2(dy, dx) * 180 / Math.PI;
}

function order(point: Point, landingDeg?: number): void {
  dirty = true;
  target = bounds(point);
  const squad = selected();
  if (!squad.length) {
    action = 'Waypoint';
    status.textContent = `Flag at ${coords(target)}. Select drones to move them.`;
    return;
  }
  lastOrder = depart(squad, target, landingDeg);
  action = 'Moving';
  status.textContent = `Moving ${squad.length} to the flag at ${coords(target)}.`;
}

function fly(dt: number): void {
  if (advance(drones, dt)) dirty = true;
  if (!lastOrder) return;
  const message = arrival(lastOrder, target);
  if (message) {
    action = 'Arrived';
    status.textContent = message;
    lastOrder = null;
  }
}

const FOLLOWING = 'Following the squad. Pan or tap Find squad to stop.';
const camera: CameraController = new CameraController(view, {
  minZoom: 1, maxZoom: 4, rotate: true, fingersDown: () => field.active,
  onFollowEnd() {
    pad?.followed(false);
    if (status.textContent === FOLLOWING) status.textContent = 'Stopped following the squad.';
  },
});
camera.edgeScroll = false;
const field = mountBattlefield(map, {
  camera, extend: () => additive,
  // A second finger on the map must not leave a pending order or pan on the radar.
  accept(): boolean {
    if (deck?.active) return false;
    pending = [];
    radar.cancel();
    return true;
  },
  press(_event, at, defaults) {
    if (!aiming || defaults.mode === 'pan' || !selected().length) return defaults;
    const destination = view.toWorld(at.x, at.y);
    return {
      ...defaults, tapAt: 'press',
      drag: {
        preview(drag) {
          approach = drag && { at: destination, to: drag.to };
          dirty = true;
        },
        commit({ to }) {
          const end = view.toWorld(to.x, to.y);
          order(destination, degrees(end.x - destination.x, end.y - destination.y));
        },
      },
    };
  },
  intent(intent) {
    if (intent.kind === 'box') return select(inBox(intent), intent.extend);
    if (intent.kind === 'tap') {
      const drone = hit(intent.at);
      if (drone) return select([drone], intent.extend);
    }
    order(view.toWorld(intent.at.x, intent.at.y));
  },
});

const radar = mountMinimap(canvas, {
  worldWidth: width, worldHeight: height, initialObserver: 0,
  accept: (): boolean => !field.active && !deck?.active,
  action(kind, at) {
    if (kind === 'order') order(at);
    else camera.focus(at.x, at.y);
  },
});
function bindDeck(): ReturnType<typeof mountDeck> {
  return mountDeck({
    count: drones.length, pads,
    firstSelected: () => drones.findIndex(d => d.selected),
    busy: () => field.active,
    begin: radar.cancel,
    describe(i) {
      const goal = drones[i].goal;
      return `Drone ${i + 1} · ${goal ? 'Flying to ' + coords(goal) : 'Standing by'}. Drag to send it.`;
    },
    select(i, center) {
      radar.cancel();
      select([drones[i]], !center && additive);
      if (center) camera.focus(drones[i].at.x, drones[i].at.y);
    },
    project({ x, y }) {
      const surface = document.elementFromPoint(x, y);
      if (surface === canvas) return radar.clientToWorld(x, y);
      if (surface !== map) return null;
      const rect = map.getBoundingClientRect();
      return view.toWorld(x - rect.left, y - rect.top);
    },
    send(i, point) {
      radar.cancel();
      select([drones[i]], false);
      order(point);
    },
  });
}
let deck: ReturnType<typeof mountDeck> | undefined = bindDeck();
function squadCenter(): Point {
  const squad = selected().length ? selected() : drones;
  const sum = squad.reduce((s, { at }) => ({ x: s.x + at.x, y: s.y + at.y }), { x: 0, y: 0 });
  return { x: sum.x / squad.length, y: sum.y / squad.length };
}
function bindPad(): ReturnType<typeof mountPad> {
  return mountPad(camera, {
    north: () => camera.reset(!reduced.matches),
    find() {
      const { x, y } = squadCenter();
      camera.focus(x, y);
    },
    follow() {
      camera.follow(squadCenter);
      status.textContent = FOLLOWING;
    },
  });
}
let pad: ReturnType<typeof mountPad> | undefined = bindPad();
// The lock intercepts physical mouse input before the camera tracks it on window.
let detach = attachCamera(map, camera, { window, middleDrag: false });
const river = new Path2D(document.querySelector('#river')!.getAttribute('d')!);
const road = new Path2D(document.querySelector('#road')!.getAttribute('d')!);
const terrain = worldLayer((ctx, ratio) => {
  ctx.fillStyle = '#416550';
  ctx.fillRect(0, 0, width * ratio, height * ratio);
  ctx.scale(ratio, ratio);
  ctx.strokeStyle = '#69b9c1';
  ctx.lineWidth = 52;
  ctx.stroke(river);
  ctx.strokeStyle = '#dec78e';
  ctx.lineWidth = 15;
  ctx.stroke(road);
});

function draw(nowMs: number): void {
  world.setAttribute('transform', view.transform);
  heading.classList.toggle('visible', !!approach);
  if (approach) {
    const p = view.project(approach.at);
    const angle = degrees(approach.to.x - p.x, approach.to.y - p.y);
    heading.setAttribute('transform', `${translate(p)} rotate(${angle})`);
  }
  const preview = field.box;
  pending = preview ? inBox(preview) : [];
  const total = selected().length;
  box.classList.toggle('visible', !!preview);
  anchor.classList.toggle('visible', !!preview);
  if (preview) {
    const { from, to } = preview;
    anchor.setAttribute('transform', translate(from));
    box.setAttribute('x', String(Math.min(from.x, to.x)));
    box.setAttribute('y', String(Math.min(from.y, to.y)));
    box.setAttribute('width', String(Math.abs(to.x - from.x)));
    box.setAttribute('height', String(Math.abs(to.y - from.y)));
  }
  for (const d of drones) {
    d.node.setAttribute('transform', translate(d.at));
    d.node.querySelector('use')!.setAttribute('transform', `rotate(${d.angle})`);
    d.node.classList.toggle('selected', d.selected);
    d.node.classList.toggle('preview', pending.includes(d));
    d.route.setAttribute('d', d.goal ? `M${coords(d.at)}L${coords(d.goal)}` : '');
  }
  flag.classList.toggle('visible', !!target);
  if (target) {
    const p = view.project(target);
    const sx = p.x > view.width - 45 ? -1 : 1, sy = p.y < 42 ? -1 : 1;
    flag.setAttribute('transform', `${translate(p)} scale(${sx} ${sy})`);
  }
  count.textContent = `${total} of ${drones.length} selected`;
  gesture.textContent = field.pinching ? 'Pinch' : approach ? 'Aiming' : preview ? `Box · ${pending.length}` : action;
  scale.textContent = Math.round(view.zoom * 100) + '%';
  zoomIn.disabled = view.zoom >= camera.maxZoom;
  zoomOut.disabled = view.zoom <= camera.minZoom;
  if (clear.disabled !== !total) {
    clear.disabled = !total;
    clear.dataset.tooltip = total ? 'Clear the selection.' : 'Select a drone first to enable Clear.';
  }
  deck?.update(drones.map(d => d.selected));
  radar.update({
    nowMs, observer: 0, camera: view.corners, layers: { terrain },
    markers: [
      ...pads.map(at => ({ at, color: '#f6de9c', radiusPx: 3 })),
      ...drones.map(d => ({ at: d.at, color: d.selected ? '#cdff73' : '#85eaff', radiusPx: d.selected ? 4 : 3 })),
      ...(target ? [{ at: target, color: '#ff9248', radiusPx: 4 }] : []),
    ],
    routes: drones.flatMap(d => d.goal ? [{ points: [d.at, d.goal], color: '#f5e6b1', dash: [3, 3] }] : []),
  });
}

function toggleExtend(): void {
  additive = !additive;
  extend.setAttribute('aria-pressed', String(additive));
}

function resetView(): void {
  deck?.cancel();
  field.cancel();
  radar.cancel();
  camera.release();
  camera.reset(!reduced.matches);
  view.zoom = 1;
  camera.focus(width / 2, height / 2);
}

function restart(): void {
  resetView();
  deck?.refuel();
  if (additive) toggleExtend();
  if (aiming) toggleAim();
  dirty = true;
  target = null;
  lastOrder = null;
  drones.forEach((d, i) => {
    d.at = start[i];
    d.angle = 0;
    d.landingDeg = undefined;
    d.goal = null;
    d.selected = false;
  });
  action = 'Ready';
  status.textContent = 'Select a drone or drag a box to begin.';
}

const unmountFitting = mountFitting();
const events = new AbortController();
const { signal } = events;
function click(id: string, fn: () => void): void {
  button(id).addEventListener('click', fn, { signal });
}
function toggleAim(): void {
  field.cancel();
  aiming = !aiming;
  aim.setAttribute('aria-pressed', String(aiming));
  status.textContent = aiming ? 'Select drones, then drag from the landing spot to aim.' : 'Drag a box to select drones.';
}
click('aim', toggleAim);
click('extend', toggleExtend);
click('all', () => select(drones, false));
click('clear', () => select([], false));
click('in', () => camera.zoomCenter(1.25));
click('out', () => camera.zoomCenter(0.8));
click('turn', () => camera.turn(Math.PI / 6));
click('reset', resetView);
click('restart', restart);
click('toggle', () => {
  if (deck) {
    deck.dispose();
    deck = undefined;
    pad?.dispose();
    pad = undefined;
    camera.stopFollow();
  } else {
    detach();
    deck = bindDeck();
    pad = bindPad();
    detach = attachCamera(map, camera, { window, middleDrag: false });
  }
  button('toggle').textContent = deck ? 'Remove kits' : 'Restore kits';
  dirty = true;
});

function arrow(key: string, step: number): Point | undefined {
  switch (key) {
    case 'ArrowLeft': return { x: -step, y: 0 };
    case 'ArrowRight': return { x: step, y: 0 };
    case 'ArrowUp': return { x: 0, y: -step };
    case 'ArrowDown': return { x: 0, y: step };
  }
}
function shortcut(e: KeyboardEvent): boolean {
  return !e.defaultPrevented && !e.ctrlKey && !e.altKey && !e.metaKey && !e.isComposing;
}
map.addEventListener('keydown', e => {
  if (!shortcut(e) || field.active) return;
  const delta = arrow(e.key, 24);
  const d = e.code.startsWith('Digit') ? drones[Number(e.code.slice(5)) - 1] : undefined;
  if (delta && aiming && e.shiftKey && selected().length) {
    const x = view.width / 2, y = view.height / 2;
    const at = view.toWorld(x, y), to = view.toWorld(x + delta.x, y + delta.y);
    if (!e.repeat) order(at, degrees(to.x - at.x, to.y - at.y));
  } else if (delta) camera.pan(delta.x, delta.y);
  else if (d) {
    if (!e.repeat) select([d], e.shiftKey || additive);
    const p = view.project(d.at);
    if (p.x < 0 || p.x > view.width || p.y < 0 || p.y > view.height) camera.focus(d.at.x, d.at.y);
  } else if (e.key.toLowerCase() === 'a') select(drones, false);
  else if (e.key === 'Escape') select([], false);
  else if (e.key === 'Enter') order(view.toWorld(view.width / 2, view.height / 2));
  else if (e.key === 'Home') resetView();
  else return;
  e.preventDefault();
}, { signal });
canvas.addEventListener('keydown', e => {
  if (!shortcut(e)) return;
  const delta = arrow(e.key, e.shiftKey ? 1 : 10);
  const at = target ?? { x: view.x, y: view.y };
  if (delta) {
    dirty = true;
    target = bounds({ x: at.x + delta.x, y: at.y + delta.y });
    action = 'Waypoint';
    status.textContent = `Flag at ${coords(target)}.`;
  } else if (e.key === 'Enter') camera.focus(at.x, at.y);
  else if (e.key === 'Escape') radar.cancel();
  else return;
  e.preventDefault();
}, { signal });

const resize = new ResizeObserver(() => {
  field.cancel();
  dirty = true;
  view.width = map.clientWidth || 1;
  view.height = map.clientHeight || 1;
  const fontSize = Math.max(14, 11 * view.zoom / view.scale);
  for (const d of drones) d.node.querySelector('text')!.setAttribute('font-size', String(fontSize));
  reticle.setAttribute('transform', translate({ x: view.width / 2, y: view.height / 2 }));
});
resize.observe(map);
resize.observe(canvas);
let drawnTransform = '', drawnBox: SelectionBox | null = null, drawnPinch = false;
let frame = 0, last = performance.now();
function animate(now: number): void {
  const dt = Math.min(0.1, Math.max(0, (now - last) / 1000));
  last = now;
  fly(dt);
  pad?.update();
  camera.update(dt);
  if (dirty || drawnTransform !== view.transform || drawnBox !== field.box || drawnPinch !== field.pinching) {
    dirty = false;
    drawnTransform = view.transform;
    drawnBox = field.box;
    drawnPinch = field.pinching;
    draw(now);
  }
  frame = requestAnimationFrame(animate);
}
frame = requestAnimationFrame(animate);

function dispose(): void {
  cancelAnimationFrame(frame);
  events.abort();
  resize.disconnect();
  deck?.dispose();
  pad?.dispose();
  field.dispose();
  radar.dispose();
  detach();
  unmountFitting();
  for (const d of drones) { d.node.remove(); d.route.remove(); }
}
window.addEventListener('pagehide', e => { if (!e.persisted) dispose(); }, { signal });
if (import.meta.hot) import.meta.hot.dispose(dispose);
