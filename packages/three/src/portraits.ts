import * as THREE from 'three';
import { displayTarget, release, withTarget } from './displayTarget.js';

/** RGBA8 as in ImageData: display values, not premultiplied, top row first */
export interface PortraitPixels {
  data: Uint8ClampedArray;
  width: number;
  height: number;
}

export interface PortraitRendererOptions {
  /** Holds the lights. Subjects join it only while they are drawn. Default an empty scene, for unlit materials */
  scene?: THREE.Scene;
  /** MSAA samples, default 4, capped by the device */
  samples?: number;
}

/**
 * Draws single objects offscreen on a transparent background with a renderer the caller may be using for its main
 * view, and leaves that renderer's target and clear state as they were. The target is kept between portraits.
 */
export class PortraitRenderer {
  readonly scene: THREE.Scene;
  private readonly samples: number;
  private target?: THREE.WebGLRenderTarget;
  private disposed = false;

  constructor(private readonly renderer: THREE.WebGLRenderer, { scene = new THREE.Scene(), samples = 4 }: PortraitRendererOptions = {}) {
    if (!Number.isSafeInteger(samples) || samples < 0) throw new RangeError('samples must be a nonnegative integer');
    this.scene = scene;
    this.samples = Math.min(samples, renderer.capabilities.maxSamples);
  }

  /**
   * Draws the subject and waits for its pixels. The subject must have no parent and stays the caller's. Throws while the
   * WebGL context is lost, when three.js draws nothing.
   */
  render(subject: THREE.Object3D, camera: THREE.Camera, width: number, height = width): PortraitPixels {
    if (this.disposed) throw new Error('PortraitRenderer is disposed');
    const max = this.renderer.capabilities.maxTextureSize;
    if (![width, height].every(n => Number.isSafeInteger(n) && n > 0 && n <= max)) {
      throw new RangeError(`width and height must be integers in [1, ${max}]`);
    }
    if (subject.parent) throw new Error('The subject already has a parent');
    const { renderer, scene } = this;
    if (this.target?.width !== width || this.target.height !== height) {
      release(this.target);
      this.target = displayTarget(width, height, this.samples);
    }
    const target = this.target, pixels = new Uint8Array(width * height * 4);
    const color = renderer.getClearColor(new THREE.Color()), alpha = renderer.getClearAlpha();
    scene.add(subject);
    try {
      withTarget(renderer, () => {
        renderer.setRenderTarget(target);
        renderer.setClearColor(0, 0);
        renderer.render(scene, camera);
        renderer.readRenderTargetPixels(target, 0, 0, width, height, pixels);
        if (renderer.getContext().isContextLost()) throw new Error('The WebGL context is lost');
      });
    } finally {
      scene.remove(subject);
      renderer.setClearColor(color, alpha);
    }
    return { data: straight(pixels, width, height), width, height };
  }

  /** Frees the offscreen target. The renderer, scene and lights stay the caller's. */
  dispose(): void {
    this.disposed = true;
    release(this.target);
    this.target = undefined;
  }
}

/** WebGL returns premultiplied rows from the bottom up. */
function straight(pixels: Uint8Array, width: number, height: number): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels.length), row = width * 4;
  for (let y = 0; y < height; y++) {
    for (let from = (height - 1 - y) * row, to = y * row, end = to + row; to < end; from += 4, to += 4) {
      const a = pixels[from + 3];
      if (!a) continue;
      for (let c = 0; c < 3; c++) out[to + c] = pixels[from + c] * 255 / a;
      out[to + 3] = a;
    }
  }
  return out;
}

/** Runs a task when the page has time; returns a function that cancels it. */
export type IdleScheduler = (task: () => void) => () => void;

export interface PortraitCacheOptions<Spec, Image> {
  /** Two specs with the same key share an image, so include everything the picture depends on. */
  key: (spec: Spec) => string;
  /**
   * Makes the image of a spec. Hand temporary resources to `own`, which disposes them afterwards, also on failure. Keep
   * a material used by many images yourself: three.js drops a shader program with its last material and would link it
   * again for every image.
   */
  create: (spec: Spec, own: <T extends { dispose(): void }>(resource: T) => T) => Image;
  idle: IdleScheduler;
  /** Images kept, dropping the least recently used beyond it; default 512 */
  limit?: number;
  /** Called with each image leaving the cache, to free what it holds. Omit when images are plain data. */
  release?: (image: Image) => void;
}

/** Images by spec, made on demand or ahead of time in idle moments. */
export class PortraitCache<Spec, Image> {
  private readonly images = new Map<string, { spec: Spec; image: Image }>();
  private readonly warming = new Set<() => void>();
  private readonly limit: number;
  private disposed = false;

  constructor(private readonly options: PortraitCacheOptions<Spec, Image>) {
    const { limit = 512 } = options;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new RangeError('limit must be a positive integer');
    this.limit = limit;
  }

  /** Images held */
  get size(): number {
    return this.images.size;
  }

  has(spec: Spec): boolean {
    return this.images.has(this.options.key(spec));
  }

  /** The cached image, or a new one made right away. */
  get(spec: Spec): Image {
    if (this.disposed) throw new Error('The portrait cache is disposed');
    const { key, create } = this.options;
    const id = key(spec), hit = this.images.get(id);
    if (hit) {
      this.images.delete(id);
      this.images.set(id, hit);
      return hit.image;
    }
    const owned: { dispose(): void }[] = [];
    let image: Image;
    try {
      image = create(spec, resource => {
        owned.push(resource);
        return resource;
      });
    } finally {
      for (const resource of owned.reverse()) resource.dispose();
    }
    this.images.set(id, { spec, image });
    if (this.images.size > this.limit) this.drop(this.images.keys().next().value!);
    return image;
  }

  /** Drops the images whose spec matches, or all of them. Images already handed out are not redrawn. */
  invalidate(matches: (spec: Spec) => boolean = () => true): void {
    for (const [id, { spec }] of [...this.images]) if (matches(spec)) this.drop(id);
  }

  /**
   * Makes the missing images ahead of time, one per idle moment, in order. A failing one throws from its idle task and
   * the rest go on, so warm again after a lost WebGL context is restored. Calls `done` after the last one, not when
   * cancelled; before returning when none is missing. Returns a function that cancels what is left. Keep the list within `limit`.
   */
  warm(specs: Iterable<Spec>, done?: () => void): () => void {
    if (this.disposed) throw new Error('The portrait cache is disposed');
    const queue = [...specs];
    let next = 0;
    let cancel: (() => void) | undefined;
    const stop = (): void => {
      next = queue.length;
      cancel?.();
      cancel = undefined;
      this.warming.delete(stop);
    };
    const schedule = (): void => {
      while (next < queue.length && this.has(queue[next])) next++;
      if (next >= queue.length) {
        stop();
        done?.();
        return;
      }
      cancel = this.options.idle(() => {
        cancel = undefined;
        // Cancelled, by a scheduler that could not take the task back
        if (next >= queue.length) return;
        try {
          // A get() since the scheduling may have made it already
          if (!this.has(queue[next])) this.get(queue[next]);
        } finally {
          next++;
          // Making the image may have cancelled the rest
          if (this.warming.has(stop)) schedule();
        }
      });
    };
    this.warming.add(stop);
    schedule();
    return stop;
  }

  /** Cancels warming and drops every image. */
  dispose(): void {
    if (this.disposed) return;
    for (const stop of this.warming) stop();
    this.invalidate();
    this.disposed = true;
  }

  private drop(id: string): void {
    const entry = this.images.get(id);
    this.images.delete(id);
    if (entry) this.options.release?.(entry.image);
  }
}
