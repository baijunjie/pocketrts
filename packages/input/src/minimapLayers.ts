/** Red, green, blue and alpha in bytes, like ImageData. */
export type FogColor = readonly [number, number, number, number];

export interface MinimapFog {
  columns: number;
  rows: number;
  visible: ArrayLike<number>;
  explored: ArrayLike<number>;
  /** Skip reading cells until this changes. Omit to detect in-place edits every frame. */
  revision?: number;
}

export interface MinimapRasterOptions {
  /** Sampling when stretching and rotating the image. Default nearest for both layers. */
  terrainSampling?: 'nearest' | 'smooth';
  fogSampling?: 'nearest' | 'smooth';
  /** Default opaque black. */
  unseen?: FogColor;
  /** Default black with alpha 112. */
  explored?: FogColor;
}

function surface(canvas: HTMLCanvasElement, width: number, height: number) {
  const layer = canvas.ownerDocument.createElement('canvas');
  layer.width = width;
  layer.height = height;
  const ctx = layer.getContext('2d');
  if (!ctx) throw new Error('minimap layers require a 2D canvas');
  return { layer, ctx };
}

/** One pair of buffers per mounted panel. Never carry a visibility snapshot across observers. */
export function rasterCache(canvas: HTMLCanvasElement, options: MinimapRasterOptions) {
  const palette = [
    options.unseen ?? [0, 0, 0, 255],
    options.explored ?? [0, 0, 0, 112],
    [0, 0, 0, 0],
  ].map(color => {
    if (color.length !== 4 || !color.every(n => Number.isInteger(n) && n >= 0 && n <= 255)) {
      throw new RangeError('unseen and explored must each contain four RGBA bytes');
    }
    return Uint8ClampedArray.from(color);
  });
  let base: (ReturnType<typeof surface> & { data: ImageData; revision?: number }) | undefined;
  let shade: (ReturnType<typeof surface> & {
    image: ImageData; mask: Uint8Array; revision?: number;
  }) | undefined;

  function terrain(data: ImageData, revision?: number): HTMLCanvasElement {
    if (!base || base.data !== data || base.revision !== revision) {
      const buffer = base && base.layer.width === data.width && base.layer.height === data.height
        ? base : surface(canvas, data.width, data.height);
      buffer.ctx.putImageData(data, 0, 0);
      base = { layer: buffer.layer, ctx: buffer.ctx, data, revision };
    }
    return base.layer;
  }

  function fog(grid: MinimapFog) {
    const { columns, rows, visible, explored, revision } = grid;
    if (![columns, rows].every(n => Number.isSafeInteger(n) && n > 0) ||
        columns * rows !== visible.length || explored.length !== visible.length) {
      throw new RangeError('fog requires positive integer dimensions and one value per cell');
    }
    if (!shade || shade.layer.width !== columns || shade.layer.height !== rows) {
      const buffer = surface(canvas, columns, rows);
      shade = { ...buffer, image: buffer.ctx.createImageData(columns, rows),
        mask: new Uint8Array(columns * rows).fill(255) };
    } else if (revision !== undefined && shade.revision === revision) return shade;

    const { mask, image } = shade;
    let changed = false;
    for (let i = 0; i < mask.length; i++) {
      const state = visible[i] ? 2 : explored[i] ? 1 : 0;
      if (state === mask[i]) continue;
      mask[i] = state;
      image.data.set(palette[state], 4 * i);
      changed = true;
    }
    if (changed) shade.ctx.putImageData(image, 0, 0);
    shade.revision = revision;
    return shade;
  }

  return { terrain, fog, clear() { base = shade = undefined; } };
}
