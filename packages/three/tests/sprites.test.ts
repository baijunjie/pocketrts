import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { SpriteAtlas, SpriteBatch, type Sprite, type SpriteAtlasOptions, type SpriteDraw } from '@pocketrts/three/sprites/core';
import { SPRITE_LAYERS, SpriteKit } from '@pocketrts/three/sprites/kit';

/** Keeps one value per texel, enough to see where drawings land and what growth carries over. */
function fakeCanvas(width: number, height: number) {
  const texels = new Map<string, string>();
  let origin = [0, 0, 1], saved = origin;
  const canvas = {
    width, height, texels,
    getContext: () => ({
      canvas, fillStyle: '',
      save: () => { saved = origin; },
      restore: () => { origin = saved; },
      beginPath() {}, rect() {}, clip() {},
      translate: (x: number, y: number) => { origin = [origin[0] + x, origin[1] + y, origin[2]]; },
      scale: (s: number) => { origin = [origin[0], origin[1], origin[2] * s]; },
      clearRect(x: number, y: number, w: number, h: number) {
        for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) texels.delete(`${i},${j}`);
      },
      fillRect(x: number, y: number, w: number, h: number) {
        const [ox, oy, s] = origin;
        for (let j = oy + y * s; j < oy + (y + h) * s; j++) {
          for (let i = ox + x * s; i < ox + (x + w) * s; i++) texels.set(`${i},${j}`, this.fillStyle);
        }
      },
      drawImage(source: { texels: Map<string, string> }) {
        for (const [at, value] of source.texels) texels.set(at, value);
      },
    }),
  };
  return canvas;
}

const createCanvas = fakeCanvas as unknown as SpriteAtlasOptions['createCanvas'];
const fill = (color: string, w: number, h: number) => (c: { fillStyle: unknown; fillRect(x: number, y: number, w: number, h: number): void }) => {
  c.fillStyle = color;
  c.fillRect(0, 0, w, h);
};

/** The values under a sprite, and nothing else, in the atlas's current canvas. */
function colors(atlas: SpriteAtlas, { rect: { x, y, width, height } }: Sprite): Set<string | undefined> {
  const { texels } = atlas.canvas as unknown as ReturnType<typeof fakeCanvas>;
  const seen = new Set<string | undefined>();
  for (let j = y; j < y + height; j++) for (let i = x; i < x + width; i++) seen.add(texels.get(`${i},${j}`));
  return seen;
}

describe('SpriteAtlas', () => {
  it('keeps every sprite in place, whole and apart while it grows', () => {
    const atlas = new SpriteAtlas({ createCanvas, size: 16, maxSize: 256, padding: 1 });
    const freed = vi.fn();
    atlas.texture.addEventListener('dispose', freed);
    const { texture } = atlas;
    const sprites = Array.from({ length: 40 }, (_, i) => {
      const w = 3 + i % 5, h = 2 + i % 7;
      return atlas.add(w, h, 2, fill(`c${i}`, w, h));
    });
    expect(atlas.width * atlas.height).toBeGreaterThan(16 * 16);
    // Every sprite holds just its own drawing, so none overlaps another and none lost texels to a growth
    sprites.forEach((sprite, i) => {
      expect(colors(atlas, sprite)).toEqual(new Set([`c${i}`]));
      expect(sprite.rect.x + sprite.rect.width).toBeLessThan(atlas.width);
      expect(sprite.rect.y + sprite.rect.height).toBeLessThan(atlas.height);
    });
    // Materials keep the texture object. Its GPU storage has a fixed size and must be released.
    expect(atlas.texture).toBe(texture);
    expect(texture.image).toBe(atlas.canvas);
    expect(freed).toHaveBeenCalled();
  });

  it('fills the space growth adds beside existing rows and stays usable when full', () => {
    const atlas = new SpriteAtlas({ createCanvas, size: 8, maxSize: 16, padding: 0 });
    for (let i = 0; i < 16; i++) atlas.add(4, 4, 1, fill(`c${i}`, 4, 4));
    expect([atlas.width, atlas.height]).toEqual([16, 16]);
    const before = atlas.canvas;
    expect(() => atlas.add(1, 1, 1, () => {})).toThrow('no room left at maxSize 16');
    expect(atlas.canvas).toBe(before);
  });

  it('stays as it was when the browser refuses a larger canvas', () => {
    let refuse = false;
    const make = (w: number, h: number) => refuse ? { width: w, height: h, getContext: () => null } : fakeCanvas(w, h);
    const atlas = new SpriteAtlas({ createCanvas: make as unknown as SpriteAtlasOptions['createCanvas'], size: 8, padding: 0 });
    atlas.add(8, 8, 1, fill('first', 8, 8));
    refuse = true;
    expect(() => atlas.add(8, 8, 1, fill('second', 8, 8))).toThrow('2D context');
    expect([atlas.width, atlas.height]).toEqual([8, 8]);
    refuse = false;
    expect(colors(atlas, atlas.add(8, 8, 1, fill('second', 8, 8)))).toEqual(new Set(['second']));
  });

  it('refuses a canvas that is not the size it asked for', () => {
    const fixed = (() => fakeCanvas(300, 150)) as unknown as SpriteAtlasOptions['createCanvas'];
    expect(() => new SpriteAtlas({ createCanvas: fixed, size: 8 })).toThrow('another size');
  });

  it('leaves the size alone when an oversized sprite is refused', () => {
    const atlas = new SpriteAtlas({ createCanvas, size: 8, maxSize: 16, padding: 0 });
    expect(() => atlas.add(17, 1, 1, () => {})).toThrow('no room left');
    expect(atlas.width).toBe(8);
    expect(colors(atlas, atlas.add(8, 8, 1, fill('fits', 8, 8)))).toEqual(new Set(['fits']));
    expect(atlas.width).toBe(8);
  });

  it('redraws one sprite at its own scale', () => {
    const atlas = new SpriteAtlas({ createCanvas, size: 32 });
    const a = atlas.add(4, 4, 2, fill('old', 4, 4)), b = atlas.add(4, 4, 1, fill('other', 4, 4));
    const { version } = atlas.texture;
    atlas.redraw(a, fill('new', 4, 2));
    expect(colors(atlas, a)).toEqual(new Set(['new', undefined]));
    expect(colors(atlas, b)).toEqual(new Set(['other']));
    expect(atlas.texture.version).toBeGreaterThan(version);
  });

  it('rejects sizes it cannot draw', () => {
    expect(() => new SpriteAtlas({ createCanvas, size: 0 })).toThrow(RangeError);
    expect(() => new SpriteAtlas({ createCanvas, size: 64, maxSize: 32 })).toThrow(RangeError);
    const atlas = new SpriteAtlas({ createCanvas, size: 16 });
    for (const [w, h, s] of [[0, 1, 1], [1, NaN, 1], [1, 1, Infinity]]) expect(() => atlas.add(w, h, s, () => {})).toThrow(RangeError);
  });
});

const sprite: Sprite = { rect: { x: 4, y: 8, width: 16, height: 32 }, width: 8, height: 16, scale: 2 };
const instance = (batch: SpriteBatch, name: string, i: number): number[] => {
  const a = batch.mesh.geometry.getAttribute(name);
  return Array.from({ length: a.itemSize }, (_, c) => a.getComponent(i, c));
};

describe('SpriteBatch', () => {
  it('fills in the defaults and leaves nothing of the slot’s previous sprite', () => {
    const batch = new SpriteBatch(new THREE.Texture());
    batch.begin();
    batch.add({ sprite, mode: 'axis', x: 9, y: 9, z: 9, width: 1, height: 2, anchorX: 0, anchorY: 1, axis: { x: 1, y: 2, z: 3 }, tint: { r: 0.25, g: 0.5, b: 0.75 }, opacity: 0.5 });
    expect(instance(batch, 'aBox', 0)).toEqual([1, 2, 0, 1]);
    expect(instance(batch, 'aTint', 0)).toEqual([0.25, 0.5, 0.75, 0.5]);
    expect(instance(batch, 'aAxis', 0)).toEqual([1, 2, 3, 3]);
    batch.begin();
    batch.add({ sprite, mode: 'ground', x: 1, y: 2, z: 3 });
    expect(instance(batch, 'aPosition', 0)).toEqual([1, 2, 3]);
    expect(instance(batch, 'aBox', 0)).toEqual([8, 16, 0.5, 0.5]);
    expect(instance(batch, 'aRect', 0)).toEqual([4, 8, 16, 32]);
    expect(instance(batch, 'aTint', 0)).toEqual([1, 1, 1, 1]);
    expect([instance(batch, 'aAxis', 0)[0], instance(batch, 'aAxis', 0)[3]]).toEqual([0, 1]);
  });

  it('keeps earlier sprites and clears three.js’s instance limit when it grows', () => {
    const batch = new SpriteBatch(new THREE.Texture(), { capacity: 2 });
    const geometry = batch.mesh.geometry as THREE.InstancedBufferGeometry & { _maxInstanceCount?: number };
    // What the renderer does with the event, see WebGLGeometries.js
    geometry.addEventListener('dispose', () => { delete geometry._maxInstanceCount; });
    geometry._maxInstanceCount = 2;
    batch.begin();
    for (let i = 0; i < 9; i++) expect(batch.add({ sprite, mode: 'camera', x: i, y: 0, z: 0 })).toBe(i);
    batch.end();
    expect(geometry._maxInstanceCount).toBeUndefined();
    expect(batch.capacity).toBeGreaterThanOrEqual(9);
    expect(Array.from({ length: 9 }, (_, i) => instance(batch, 'aPosition', i)[0])).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8]);
    expect(geometry.instanceCount).toBe(9);
  });

  it('uploads only the frame’s sprites and hides an empty batch', () => {
    const batch = new SpriteBatch(new THREE.Texture(), { capacity: 64 });
    const { data } = batch.mesh.geometry.getAttribute('aPosition') as THREE.InterleavedBufferAttribute;
    const frame = (n: number) => {
      batch.begin();
      for (let i = 0; i < n; i++) batch.add({ sprite, mode: 'camera', x: 0, y: 0, z: 0 });
      batch.end();
    };
    frame(5);
    frame(3);
    expect(data.updateRanges).toEqual([{ start: 0, count: 3 * data.stride }]);
    expect(batch.mesh.visible).toBe(true);
    const { version } = data;
    frame(0);
    expect(batch.mesh.visible).toBe(false);
    expect(data.version).toBe(version);
  });
});

describe('SpriteKit', () => {
  it('draws its layers in order from one texture and frees everything once detached', () => {
    const kit = new SpriteKit({ atlas: { createCanvas, size: 32 } });
    const scene = new THREE.Scene().add(kit.group);
    expect(Object.keys(kit.layers)).toEqual(Object.keys(SPRITE_LAYERS));
    const icon = kit.add(4, 4, 1, () => {});
    const draw: SpriteDraw = { sprite: icon, mode: 'screen', x: 0, y: 0, z: 0 };
    kit.begin();
    kit.layers.overlay.add(draw);
    kit.layers.ground.add(draw);
    kit.end(640, 360);
    const batches = Object.values(kit.layers);
    expect(batches.filter(b => b.mesh.visible)).toEqual([kit.layers.ground, kit.layers.overlay]);
    expect(batches.map(b => b.mesh.renderOrder)).toEqual([...batches.map(b => b.mesh.renderOrder)].sort((a, b) => a - b));
    for (const { mesh, viewport } of batches) {
      expect(mesh.material.uniforms.uTexture.value).toBe(kit.atlas.texture);
      expect(viewport.toArray()).toEqual([640, 360]);
    }
    const freed = vi.fn();
    for (const { mesh } of batches) {
      mesh.geometry.addEventListener('dispose', freed);
      mesh.material.addEventListener('dispose', freed);
    }
    kit.atlas.texture.addEventListener('dispose', freed);
    kit.dispose();
    expect(freed).toHaveBeenCalledTimes(batches.length * 2 + 1);
    expect(scene.children).toEqual([]);
  });

  it('takes the caller’s layers', () => {
    const kit = new SpriteKit({ atlas: { createCanvas }, layers: { glow: { renderOrder: 3 }, text: { depthTest: false } } });
    expect(kit.layers.glow.mesh.renderOrder).toBe(3);
    expect(kit.layers.text.mesh.material.depthTest).toBe(false);
    expect(() => kit.end(0, 10)).toThrow(RangeError);
  });
});
