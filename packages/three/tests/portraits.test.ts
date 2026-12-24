import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { PortraitCache, type PortraitCacheOptions, PortraitRenderer } from '@pocketrts/three/portraits/core';

function fakeRenderer() {
  let target: THREE.WebGLRenderTarget | null = new THREE.WebGLRenderTarget();
  const clear = { color: new THREE.Color(0x336699), alpha: 0.5 };
  const lost = { value: false };
  const fake = {
    autoClear: false, autoClearColor: false, autoClearDepth: false,
    capabilities: { maxSamples: 4, maxTextureSize: 4096 },
    getRenderTarget: () => target, getActiveCubeFace: () => 0, getActiveMipmapLevel: () => 0,
    setRenderTarget: (next: THREE.WebGLRenderTarget | null) => { target = next; },
    getClearColor: (c: THREE.Color) => c.copy(clear.color), getClearAlpha: () => clear.alpha,
    setClearColor: (c: THREE.ColorRepresentation, a: number) => { clear.color.set(c); clear.alpha = a; },
    getContext: () => ({ isContextLost: () => lost.value }),
    render: vi.fn((_scene: THREE.Scene, _camera: THREE.Camera) => {}),
    // Bottom row: half-covered orange, premultiplied. Top row: opaque blue, then empty.
    readRenderTargetPixels: vi.fn((_t: unknown, _x: number, _y: number, _w: number, _h: number, out: Uint8Array) => {
      out.set([128, 64, 0, 128, 0, 0, 0, 0, 0, 0, 200, 255, 0, 0, 0, 0]);
    }),
  };
  return { fake, clear, lost, renderer: fake as unknown as THREE.WebGLRenderer, target: () => target };
}

describe('PortraitRenderer', () => {
  it('returns straight colors from the top row and restores the shared renderer', () => {
    const { fake, clear, renderer, target } = fakeRenderer();
    const main = target(), color = clear.color.clone(), subject = new THREE.Group(), scene = new THREE.Scene();
    const portraits = new PortraitRenderer(renderer, { scene });
    fake.render.mockImplementation(() => {
      expect(subject.parent).toBe(scene);
      expect(target()).not.toBe(main);
      expect(clear.alpha).toBe(0);
      expect(fake.autoClear).toBe(true);
    });
    const { data } = portraits.render(subject, new THREE.Camera(), 2);
    expect(fake.render).toHaveBeenCalledOnce();
    expect([...data]).toEqual([0, 0, 200, 255, 0, 0, 0, 0, 255, 128, 0, 128, 0, 0, 0, 0]);
    expect(target()).toBe(main);
    expect(clear).toEqual({ color, alpha: 0.5 });
    expect(fake.autoClear).toBe(false);
    expect(subject.parent).toBeNull();
  });

  it('restores the renderer and the subject when drawing fails', () => {
    const { fake, clear, renderer, target } = fakeRenderer();
    const main = target(), subject = new THREE.Group();
    fake.render.mockImplementation(() => { throw new Error('shader'); });
    expect(() => new PortraitRenderer(renderer).render(subject, new THREE.Camera(), 2)).toThrow('shader');
    expect(target()).toBe(main);
    expect(clear.alpha).toBe(0.5);
    expect(subject.parent).toBeNull();
  });

  it('fails while the context is lost instead of returning an empty picture', () => {
    const { lost, renderer, target } = fakeRenderer(), main = target();
    const portraits = new PortraitRenderer(renderer), subject = new THREE.Group();
    lost.value = true;
    expect(() => portraits.render(subject, new THREE.Camera(), 2)).toThrow('context is lost');
    expect(target()).toBe(main);
    lost.value = false;
    expect(portraits.render(subject, new THREE.Camera(), 2).data[3]).toBe(0xff);
  });

  it('keeps one target per size and frees it', () => {
    const { fake, renderer, target } = fakeRenderer();
    const used: THREE.WebGLRenderTarget[] = [], freed = vi.fn();
    fake.render.mockImplementation(() => { used.push(target()!); });
    const portraits = new PortraitRenderer(renderer), shoot = (size: number) => portraits.render(new THREE.Group(), new THREE.Camera(), size);
    shoot(2);
    shoot(2);
    used[0].addEventListener('dispose', freed);
    shoot(3);
    expect(used[1]).toBe(used[0]);
    expect(freed).toHaveBeenCalledOnce();
    used[2].addEventListener('dispose', freed);
    portraits.dispose();
    portraits.dispose();
    expect(freed).toHaveBeenCalledTimes(2);
    expect(() => shoot(2)).toThrow('disposed');
  });

  it('refuses a subject that belongs to another scene', () => {
    const subject = new THREE.Group(), scene = new THREE.Scene().add(subject);
    expect(() => new PortraitRenderer(fakeRenderer().renderer).render(subject, new THREE.Camera(), 2)).toThrow('parent');
    expect(subject.parent).toBe(scene);
  });
});

interface Spec { unit: string; team: number }

function cache(options: Partial<PortraitCacheOptions<Spec, string>> = {}) {
  const tasks: (() => void)[] = [];
  const create = vi.fn(({ unit, team }: Spec) => `${unit}/${team}`);
  const portraits = new PortraitCache<Spec, string>({
    key: s => `${s.unit}:${s.team}`, create,
    idle: task => {
      tasks.push(task);
      return () => { tasks.splice(tasks.indexOf(task), 1); };
    },
    ...options,
  });
  return { portraits, create, tasks };
}
const a: Spec = { unit: 'archer', team: 0 }, b: Spec = { unit: 'archer', team: 1 }, c: Spec = { unit: 'ram', team: 0 };

describe('PortraitCache', () => {
  it('makes each team’s image once and drops only the matching ones', () => {
    const { portraits, create } = cache();
    expect([a, b, { ...a }].map(s => portraits.get(s))).toEqual(['archer/0', 'archer/1', 'archer/0']);
    expect(create).toHaveBeenCalledTimes(2);
    portraits.get(c);
    portraits.invalidate(s => s.unit === 'archer');
    expect([a, b, c].map(s => portraits.has(s))).toEqual([false, false, true]);
    portraits.get(a);
    expect(create).toHaveBeenCalledTimes(4);
  });

  it('drops the least recently used image over the limit and releases it', () => {
    const release = vi.fn();
    const { portraits } = cache({ limit: 2, release });
    portraits.get(a);
    portraits.get(b);
    portraits.get(a);
    portraits.get(c);
    expect(release.mock.calls).toEqual([['archer/1']]);
    expect(portraits.has(a)).toBe(true);
    portraits.dispose();
    expect(release).toHaveBeenCalledTimes(3);
    expect(() => portraits.get(a)).toThrow('disposed');
  });

  it('disposes temporary resources in reverse, also when making the image fails', () => {
    const order: string[] = [];
    let fail = true;
    const { portraits } = cache({
      create: (_spec, own) => {
        own({ dispose: () => order.push('model') });
        own({ dispose: () => order.push('batch') });
        if (fail) throw new Error('lost');
        return 'image';
      },
    });
    expect(() => portraits.get(a)).toThrow('lost');
    expect(order).toEqual(['batch', 'model']);
    expect(portraits.has(a)).toBe(false);
    fail = false;
    expect(portraits.get(a)).toBe('image');
    expect(order).toHaveLength(4);
  });

  it('warms one missing image per idle moment until cancelled', () => {
    const { portraits, create, tasks } = cache();
    portraits.get(a);
    const cancel = portraits.warm([a, b, c]);
    expect(tasks).toHaveLength(1);
    tasks.shift()!();
    expect(create).toHaveBeenCalledTimes(2);
    expect(portraits.has(b)).toBe(true);
    const [late] = tasks;
    cancel();
    expect(tasks).toHaveLength(0);
    late();
    expect(portraits.has(c)).toBe(false);
  });

  it('reports the end of warming, also when the last image fails, but not a cancellation', () => {
    const { portraits, create, tasks } = cache(), done = vi.fn();
    portraits.warm([a, b], done);
    tasks.shift()!();
    expect(done).not.toHaveBeenCalled();
    create.mockImplementationOnce(() => { throw new Error('asset'); });
    expect(() => tasks.shift()!()).toThrow('asset');
    expect(done).toHaveBeenCalledOnce();
    portraits.warm([a, b, c], done)();
    expect(done).toHaveBeenCalledOnce();
    const cancel = portraits.warm([b, c], done);
    create.mockImplementationOnce(() => { cancel(); return ''; });
    tasks.shift()!();
    expect(done).toHaveBeenCalledOnce();
    portraits.warm([a, b], done);
    expect(done).toHaveBeenCalledTimes(2);
  });

  it('skips an image made meanwhile, goes on after a failure and stops on disposal', () => {
    const { portraits, create, tasks } = cache();
    portraits.warm([a, b, c]);
    portraits.get(a);
    tasks.shift()!();
    expect(create).toHaveBeenCalledTimes(1);
    create.mockImplementationOnce(() => { throw new Error('asset'); });
    expect(() => tasks.shift()!()).toThrow('asset');
    expect(tasks).toHaveLength(1);
    portraits.dispose();
    expect(tasks).toHaveLength(0);
    expect(() => portraits.warm([c])).toThrow('disposed');
  });
});
