/**
 * Unit portraits drawn offscreen by the battlefield's own renderer: a separate scene with its own lights and a plain
 * MeshStandardMaterial (no fog), and the same baked models as the battlefield, each with its own portrait batch.
 */
import { type BakedModel, UnitBatch, clipRow } from '@pocketrts/three';
import * as THREE from 'three';

export class PortraitStudio {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(24, 1, 0.1, 50);
  private readonly target: THREE.WebGLRenderTarget;
  private readonly pixels: Uint8Array;
  private readonly batches = new Map<BakedModel, UnitBatch>();

  constructor(private readonly renderer: THREE.WebGLRenderer, readonly size = 128) {
    this.scene.add(new THREE.HemisphereLight(0xeef2ff, 0x8a7f6a, 2.4));
    const key = new THREE.DirectionalLight(0xfff0dd, 2.4);
    key.position.set(2, 3, 2.5);
    this.scene.add(key);
    this.target = new THREE.WebGLRenderTarget(size, size, { colorSpace: THREE.SRGBColorSpace });
    this.pixels = new Uint8Array(size * size * 4);
  }

  dispose(): void {
    for (const batch of this.batches.values()) batch.dispose();
    this.batches.clear();
    this.target.dispose();
  }

  /** Renders the model in its idle pose and returns the RGBA pixels, top row first. */
  shoot(model: BakedModel, tint: THREE.Color): Uint8Array {
    let batch = this.batches.get(model);
    if (!batch) {
      batch = new UnitBatch(model, new THREE.MeshStandardMaterial({ roughness: 0.7 }), { castShadow: false, receiveShadow: false });
      this.batches.set(model, batch);
    }
    batch.begin();
    batch.add({ x: 0, y: 0, z: 0, yaw: -0.5, row: clipRow(model.clips.idle, 0), tint });
    batch.end();
    this.scene.add(batch.mesh);
    const b = model.bounds, h = Math.max(b.max.y, b.max.x - b.min.x);
    const dist = (h * 0.62) / Math.tan(THREE.MathUtils.degToRad(12));
    this.camera.position.set(dist * 0.3, b.max.y * 0.55 + dist * 0.15, dist);
    this.camera.lookAt(0, b.max.y * 0.5, 0);
    // Leave the renderer as found: the battlefield draws with the same one
    const r = this.renderer, prevTarget = r.getRenderTarget(), prevColor = r.getClearColor(new THREE.Color()), prevAlpha = r.getClearAlpha();
    r.setRenderTarget(this.target);
    r.setClearColor(0x000000, 0);
    r.clear();
    r.render(this.scene, this.camera);
    r.readRenderTargetPixels(this.target, 0, 0, this.size, this.size, this.pixels);
    r.setRenderTarget(prevTarget);
    r.setClearColor(prevColor, prevAlpha);
    this.scene.remove(batch.mesh);
    return flip(this.pixels, this.size, this.size);
  }

  /** Draws pixels from shoot() into a 2D canvas. */
  static paint(canvas: HTMLCanvasElement, pixels: Uint8Array, size: number): void {
    canvas.width = canvas.height = size;
    canvas.getContext('2d')!.putImageData(new ImageData(new Uint8ClampedArray(pixels), size, size), 0, 0);
  }
}

/** WebGL reads rows bottom first; images want them top first. */
export function flip(src: Uint8Array, w: number, h: number): Uint8Array {
  const out = new Uint8Array(src.length), row = w * 4;
  for (let y = 0; y < h; y++) out.set(src.subarray((h - 1 - y) * row, (h - y) * row), y * row);
  return out;
}
