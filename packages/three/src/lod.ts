import * as THREE from 'three';

/**
 * The level of detail for a unit drawn `px` screen pixels tall, given its level last frame. `thresholds[k]` is the
 * height below which level k gives way to level k + 1 (so thresholds decrease). Switching has hysteresis: a unit goes
 * coarser below threshold × (1 − hysteresis) and finer above threshold × (1 + hysteresis), so units near a threshold
 * do not flicker between levels.
 */
export function lodLevel(px: number, prev: number, thresholds: readonly number[], hysteresis = 0.12): number {
  let level = Math.max(0, Math.min(Math.trunc(prev) || 0, thresholds.length));
  while (level < thresholds.length && px < thresholds[level] * (1 - hysteresis)) level++;
  while (level > 0 && px > thresholds[level - 1] * (1 + hysteresis)) level--;
  return level;
}

const a = new THREE.Vector3();
const b = new THREE.Vector3();

/**
 * How many screen pixels tall an upright object of `height` standing at (x, y, z) appears through `camera`, for a
 * viewport `viewportPx` pixels tall. Works for perspective and orthographic cameras; the camera's matrices must be
 * current. An object behind a perspective camera gives 0.
 */
export function screenHeight(camera: THREE.Camera, viewportPx: number, x: number, y: number, z: number, height: number): number {
  a.set(x, y, z).applyMatrix4(camera.matrixWorldInverse);
  if ((camera as THREE.PerspectiveCamera).isPerspectiveCamera && a.z >= 0) return 0;
  b.set(x, y + height, z).applyMatrix4(camera.matrixWorldInverse);
  a.applyMatrix4(camera.projectionMatrix);
  b.applyMatrix4(camera.projectionMatrix);
  return Math.hypot(b.x - a.x, b.y - a.y) * 0.5 * viewportPx;
}
