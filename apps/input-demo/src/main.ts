import './style.css';
import { GestureRecognizer } from '@pocketrts/input';

const map = document.querySelector<SVGSVGElement>('#map')!;
const status = document.querySelector('#status')!;
const zoomIn = document.querySelector<HTMLButtonElement>('#in')!;
const zoomOut = document.querySelector<HTMLButtonElement>('#out')!;
let x = 0, y = 0, zoom = 1, startX = 0, startY = 0;

function draw(action: string): void {
  x = Math.min(96 * zoom, Math.max(480 - 576 * zoom, x));
  y = Math.min(60 * zoom, Math.max(300 - 360 * zoom, y));
  document.querySelector('#terrain')!.setAttribute('transform', `translate(${x} ${y}) scale(${zoom})`);
  document.querySelector('#gesture')!.textContent = action;
  document.querySelector('#scale')!.textContent = Math.round(zoom * 100) + '%';
  zoomIn.disabled = zoom >= 4;
  zoomOut.disabled = zoom <= 1;
}

function scale(factor: number, x0 = 240, y0 = 150, x1 = x0, y1 = y0): void {
  const next = Math.max(1, Math.min(4, zoom * factor));
  x = x1 - (x0 - x) * next / zoom;
  y = y1 - (y0 - y) * next / zoom;
  zoom = next;
  draw('Zoom');
}

function mark(px: number, py: number): void {
  const a = Math.round((px - x) / zoom), b = Math.round((py - y) / zoom);
  document.querySelector('#flag')!.setAttribute('transform', `translate(${a} ${b})`);
  status.textContent = `Flag at ${a}, ${b}.`;
  draw('Waypoint');
}

const gestures = new GestureRecognizer({
  tap: mark,
  dragStart() { startX = x; startY = y; },
  drag(x0, y0, px, py) { x = startX + px - x0; y = startY + py - y0; draw('Pan'); },
  pinch({ scale: ratio, x0, y0, x1, y1 }) { scale(ratio, x0, y0, x1, y1); },
});

function point(e: PointerEvent): [number, number] {
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(map.getScreenCTM()!.inverse());
  return [p.x, p.y];
}
map.onpointerdown = e => {
  if (e.button !== 0) return;
  map.setPointerCapture(e.pointerId);
  gestures.down(e.pointerId, ...point(e));
};
map.onpointermove = e => gestures.move(e.pointerId, ...point(e));
map.onpointerup = e => gestures.up(e.pointerId, ...point(e));
map.onpointercancel = () => gestures.cancel();
window.addEventListener('blur', () => gestures.cancel());
map.onkeydown = e => {
  const step = 24;
  switch (e.key) {
    case 'ArrowLeft': x += step; break;
    case 'ArrowRight': x -= step; break;
    case 'ArrowDown': y -= step; break;
    case 'ArrowUp': y += step; break;
    case 'Enter': mark(240, 150); e.preventDefault(); return;
    default: return;
  }
  draw('Pan');
  e.preventDefault();
};
zoomIn.onclick = () => scale(1.25);
zoomOut.onclick = () => scale(0.8);
document.querySelector('#reset')!.addEventListener('click', () => {
  gestures.cancel();
  x = y = 0;
  zoom = 1;
  draw('Ready');
});
draw('Ready');
