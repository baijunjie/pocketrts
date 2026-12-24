import * as THREE from 'three';

type Canvas = HTMLCanvasElement | OffscreenCanvas;
type Context = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/** A region of a texture in texels, y down from the image's top-left corner. */
export interface SpriteRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** A drawn sprite. Its texels keep their position for the atlas's whole life, also when the atlas grows. */
export interface Sprite {
  readonly rect: SpriteRect;
  /** The size it was added with, in the drawing's own units */
  readonly width: number;
  readonly height: number;
  /** Texels per unit */
  readonly scale: number;
}

export interface SpriteAtlasOptions {
  /** Makes the canvases the atlas draws in, of exactly the size asked for; called again for each growth. */
  createCanvas: (width: number, height: number) => Canvas;
  /** Initial edge length in texels, default 1024 */
  size?: number;
  /** Longest edge in texels, default 4096. Keep it within the renderer's maxTextureSize. */
  maxSize?: number;
  /** Empty texels around each sprite, default 2. Raise it when mipmaps of small sprites pick up their neighbours. */
  padding?: number;
}

interface Row {
  y: number;
  height: number;
  /** Left edge of the free space */
  x: number;
}

/** Typed as an element's context; an OffscreenCanvas passes its own, which draws the same way. */
export type SpritePainter = (context: CanvasRenderingContext2D) => void;

/**
 * Packs drawings into one canvas texture, in rows, and enlarges it when they no longer fit. Sprites are addressed in
 * texels, so instances already written for the frame stay valid when a later add() grows the atlas.
 */
export class SpriteAtlas {
  /** Premultiplied, holding display values. The same object survives growth, so materials keep their reference. */
  readonly texture: THREE.CanvasTexture;
  private readonly create: SpriteAtlasOptions['createCanvas'];
  private readonly maxSize: number;
  private readonly padding: number;
  private context!: Context;
  private image!: Canvas;
  private readonly rows: Row[] = [];

  constructor({ createCanvas, size = 1024, maxSize = 4096, padding = 2 }: SpriteAtlasOptions) {
    if (!Number.isSafeInteger(size) || size < 1) throw new RangeError('size must be a positive integer');
    if (!Number.isSafeInteger(maxSize) || maxSize < size) throw new RangeError('maxSize must be an integer no smaller than size');
    if (!Number.isSafeInteger(padding) || padding < 0) throw new RangeError('padding must be a nonnegative integer');
    this.create = createCanvas;
    this.maxSize = maxSize;
    this.padding = padding;
    this.open(size, size);
    const texture = this.texture = new THREE.CanvasTexture(this.canvas as HTMLCanvasElement);
    texture.flipY = false;
    texture.premultiplyAlpha = true;
    texture.minFilter = THREE.LinearMipmapLinearFilter;
  }

  get canvas(): Canvas {
    return this.image;
  }

  get width(): number {
    return this.canvas.width;
  }

  get height(): number {
    return this.canvas.height;
  }

  /**
   * Draws a sprite of width × height units at `scale` texels per unit. `draw` works in those units from the sprite's
   * top-left corner and is clipped to it. Throws an Error, leaving the atlas as it was, when no space is left
   * within maxSize or the browser refuses a larger canvas.
   */
  add(width: number, height: number, scale: number, draw: SpritePainter): Sprite {
    if (![width, height, scale].every(v => v > 0 && Number.isFinite(v))) {
      throw new RangeError('width, height and scale must be positive and finite');
    }
    const w = Math.ceil(width * scale), h = Math.ceil(height * scale);
    const row = this.place(w, h);
    const sprite: Sprite = { rect: { x: row.x, y: row.y, width: w, height: h }, width, height, scale };
    row.x += w + this.padding;
    this.paint(sprite, draw);
    return sprite;
  }

  /** Replaces the picture of a sprite, for an icon that loaded late or a label whose text changed. */
  redraw(sprite: Sprite, draw: SpritePainter): void {
    const { x, y, width, height } = sprite.rect;
    this.context.clearRect(x, y, width, height);
    this.paint(sprite, draw);
  }

  /** Frees the GPU texture. */
  dispose(): void {
    this.texture.dispose();
  }

  private open(width: number, height: number): void {
    const canvas = this.create(width, height), context = canvas.getContext('2d') as Context | null;
    if (!context) throw new Error('createCanvas returned a canvas without a 2D context');
    if (canvas.width !== width || canvas.height !== height) throw new Error('createCanvas returned a canvas of another size');
    this.image = canvas;
    this.context = context;
  }

  private paint({ rect, scale }: Sprite, draw: SpritePainter): void {
    const c = this.context;
    c.save();
    try {
      c.beginPath();
      c.rect(rect.x, rect.y, rect.width, rect.height);
      c.clip();
      c.translate(rect.x, rect.y);
      c.scale(scale, scale);
      draw(c as CanvasRenderingContext2D);
    } finally {
      c.restore();
      this.texture.needsUpdate = true;
    }
  }

  /** The lowest row with room for the sprite, a new row, or the same after doubling the shorter edge. */
  private place(w: number, h: number): Row {
    const { rows, padding, maxSize } = this;
    const last = rows.at(-1);
    const y = last ? last.y + last.height + padding : padding;
    let { width, height } = this;
    for (;;) {
      let row: Row | undefined;
      for (const r of rows) {
        if (r.height >= h && r.x + w + padding <= width && (!row || r.height < row.height)) row = r;
      }
      if (!row && padding + w + padding <= width && y + h + padding <= height) {
        row = { x: padding, y, height: h };
      }
      if (row) {
        // Before the row is kept: growing fails where the browser is out of canvas memory
        if (width !== this.width || height !== this.height) this.grow(width, height);
        if (row.y === y) rows.push(row);
        return row;
      }
      if (width >= maxSize && height >= maxSize) throw new Error(`The sprite atlas has no room left at maxSize ${maxSize}`);
      if (width <= height && width < maxSize) width = Math.min(maxSize, width * 2);
      else height = Math.min(maxSize, height * 2);
    }
  }

  private grow(width: number, height: number): void {
    const old = this.canvas;
    this.open(width, height);
    this.context.drawImage(old, 0, 0);
    // three.js allocates immutable storage, so a texture of another size has to be created anew
    this.texture.dispose();
    this.texture.image = this.canvas as HTMLCanvasElement;
    this.texture.needsUpdate = true;
  }
}
