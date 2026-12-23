import * as THREE from 'three';
import type { Battle } from './battle.js';

/** One gesture per primary pointer. Keep vertical swipes available for scrolling the page. */
export function interact(canvas: HTMLCanvasElement, current: () => Battle | undefined, zoom: HTMLInputElement): () => void {
  let drag: { id: number; x: number; y: number; angle: number; moved: boolean } | undefined;
  const cancel = () => { drag = undefined; };
  canvas.addEventListener('pointerdown', e => {
    const battle = current();
    if (!battle || !e.isPrimary || e.button !== 0) return;
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, angle: battle.angle, moved: false };
  });
  canvas.addEventListener('pointermove', e => {
    const battle = current();
    if (!battle || !drag || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    if (Math.hypot(dx, e.clientY - drag.y) > 5) drag.moved = true;
    if (drag.moved) battle.view(battle.distance, drag.angle - dx * Math.PI * 2 / canvas.clientWidth);
  });
  canvas.addEventListener('pointerup', e => {
    const battle = current();
    if (!battle || !drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) <= 5) {
      const rect = canvas.getBoundingClientRect();
      const point = new THREE.Vector2(2 * (e.clientX - rect.left) / rect.width - 1, 1 - 2 * (e.clientY - rect.top) / rect.height);
      const caster = new THREE.Raycaster();
      caster.setFromCamera(point, battle.camera);
      battle.selected = battle.kit.pick(caster.ray);
    }
    cancel();
  });
  canvas.addEventListener('lostpointercapture', e => {
    if (drag?.id === e.pointerId) cancel();
  });
  canvas.addEventListener('keydown', e => {
    const battle = current();
    if (!battle || e.ctrlKey || e.altKey || e.metaKey) return;
    switch (e.key) {
      case 'ArrowLeft': battle.view(battle.distance, battle.angle - 0.12); break;
      case 'ArrowRight': battle.view(battle.distance, battle.angle + 0.12); break;
      case 'ArrowUp': zoom.stepDown(5); break;
      case 'ArrowDown': zoom.stepUp(5); break;
      case 'Enter': battle.selected = battle.central; break;
      case 'Escape': battle.selected = undefined; break;
      default: return;
    }
    e.preventDefault();
  });
  return cancel;
}
