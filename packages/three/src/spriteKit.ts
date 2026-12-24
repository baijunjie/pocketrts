import * as THREE from 'three';
import { SpriteAtlas, type Sprite, type SpriteAtlasOptions, type SpritePainter } from './spriteAtlas.js';
import { SpriteBatch, type SpriteBatchOptions } from './spriteBatch.js';

/**
 * Layers of a battlefield, bottom first:
 * - `ground`: under every model. Draws among the opaque objects without a depth test, so give the terrain a renderOrder below -1.
 * - `raised`: on the surface of a model (a bridge, a wall top), hidden by what stands in front
 * - `world`: between the models
 * - `overlay`: over everything
 */
export const SPRITE_LAYERS = {
  ground: { depthTest: false, transparent: false, renderOrder: -1 },
  raised: { offset: [-4, -8], renderOrder: 9 },
  world: { renderOrder: 10 },
  overlay: { depthTest: false, renderOrder: 20 },
} as const satisfies Record<string, SpriteBatchOptions>;

export interface SpriteKitOptions<Layer extends string> {
  /** One batch each; default SPRITE_LAYERS */
  layers?: Record<Layer, Omit<SpriteBatchOptions, 'viewport'>>;
  /** createCanvas defaults to the document's canvas elements */
  atlas?: Partial<SpriteAtlasOptions>;
}

function createCanvas(width: number, height: number): HTMLCanvasElement {
  return Object.assign(document.createElement('canvas'), { width, height });
}

/** One atlas and one sprite batch per layer, drawn and disposed together. */
export class SpriteKit<Layer extends string = keyof typeof SPRITE_LAYERS> {
  /** Add this to the scene, at the world origin */
  readonly group = new THREE.Group();
  readonly atlas: SpriteAtlas;
  /** Add the frame's sprites here, between begin() and end() */
  readonly layers: Readonly<Record<Layer, SpriteBatch>>;
  private readonly viewport = new THREE.Vector2(1, 1);
  private readonly batches: SpriteBatch[];

  constructor({ layers = SPRITE_LAYERS as unknown as Record<Layer, SpriteBatchOptions>, atlas }: SpriteKitOptions<Layer> = {}) {
    this.atlas = new SpriteAtlas({ createCanvas, ...atlas });
    const entries = Object.entries<SpriteBatchOptions>(layers)
      .map(([name, options]) => [name, new SpriteBatch(this.atlas.texture, { ...options, viewport: this.viewport })] as const);
    this.layers = Object.fromEntries(entries) as Record<Layer, SpriteBatch>;
    this.batches = entries.map(([, batch]) => batch);
    this.group.add(...this.batches.map(batch => batch.mesh));
  }

  /** Draws a sprite into the atlas (see SpriteAtlas.add). */
  add(width: number, height: number, scale: number, draw: SpritePainter): Sprite {
    return this.atlas.add(width, height, scale, draw);
  }

  begin(): void {
    for (const batch of this.batches) batch.begin();
  }

  /** Uploads the frame. The size is the drawing area's in CSS pixels, for sprites in `screen` mode. */
  end(width: number, height: number): void {
    if (!(width > 0 && height > 0 && Number.isFinite(width) && Number.isFinite(height))) {
      throw new RangeError('width and height must be positive and finite');
    }
    this.viewport.set(width, height);
    for (const batch of this.batches) batch.end();
  }

  /** Detaches the group and frees every batch and the atlas texture. */
  dispose(): void {
    this.group.removeFromParent();
    for (const batch of this.batches) batch.dispose();
    this.atlas.dispose();
  }
}
