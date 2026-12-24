import type * as THREE from 'three';
import { type IdleScheduler, PortraitCache, type PortraitCacheOptions, type PortraitPixels, PortraitRenderer, type PortraitRendererOptions } from './portraits.js';

export interface PortraitStage {
  /** Draws the subject on a transparent background and returns the picture on a canvas of its own. */
  shoot(subject: THREE.Object3D, camera: THREE.Camera, width: number, height?: number): HTMLCanvasElement;
  /**
   * Disposes the resource once the image is made, also when making it fails. Returns the resource. Keep a material used
   * by many images out of it: its shader program would be linked again for every image.
   */
  own<T extends { dispose(): void }>(resource: T): T;
}

export interface PortraitKitOptions<Spec, Image>
  extends PortraitRendererOptions, Omit<PortraitCacheOptions<Spec, Image>, 'create' | 'idle'> {
  /** Makes the image of a spec: the picture shoot() returned, a crop of it, a data URL. */
  create: (spec: Spec, stage: PortraitStage) => Image;
  /** Default requestIdleCallback, or a timer where the browser lacks it */
  idle?: IdleScheduler;
}

/** Copies portrait pixels to a new canvas. */
export function portraitCanvas({ data, width, height }: PortraitPixels): HTMLCanvasElement {
  const canvas = Object.assign(document.createElement('canvas'), { width, height });
  canvas.getContext('2d')!.putImageData(new ImageData(data as Uint8ClampedArray<ArrayBuffer>, width, height), 0, 0);
  return canvas;
}

function browserIdle(task: () => void): () => void {
  if (typeof requestIdleCallback === 'function') {
    const id = requestIdleCallback(task, { timeout: 2000 });
    return () => cancelIdleCallback(id);
  }
  const id = setTimeout(task, 50);
  return () => clearTimeout(id);
}

/** A cache of portraits drawn offscreen with one renderer: get() them, warm() them, invalidate() them. */
export class PortraitKit<Spec, Image = HTMLCanvasElement> extends PortraitCache<Spec, Image> {
  private readonly portraits: PortraitRenderer;

  constructor(renderer: THREE.WebGLRenderer, { create, idle = browserIdle, scene, samples, ...cache }: PortraitKitOptions<Spec, Image>) {
    const portraits = new PortraitRenderer(renderer, { scene, samples });
    super({
      ...cache, idle,
      create: (spec, own) => create(spec, {
        own, shoot: (subject, camera, width, height) => portraitCanvas(portraits.render(subject, camera, width, height)),
      }),
    });
    this.portraits = portraits;
  }

  /** Also frees the offscreen target. The renderer and the scene stay the caller's. */
  override dispose(): void {
    super.dispose();
    this.portraits.dispose();
  }
}
