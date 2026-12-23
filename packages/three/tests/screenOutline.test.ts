import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { ScreenOutline, checkOutlineSupport, type ScreenOutlineOptions } from '@pocketrts/three/scene/core';
import { SceneKit } from '@pocketrts/three/scene/kit';

function setup() {
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera();
  const background = scene.background = new THREE.Color(0x2468ac);
  camera.layers.enable(5);
  const mode = { value: 0 };
  const options = { mode, idLayer: 3, foregroundLayer: 5 };
  const size = new THREE.Vector2(600, 300);
  const saved = new THREE.WebGLRenderTarget();
  let target: THREE.WebGLRenderTarget | null = saved;
  const calls: {
    scene: THREE.Scene; target: THREE.WebGLRenderTarget | null; mask: number;
    mode: number; background: THREE.Scene['background']; clear: boolean;
  }[] = [];
  const fake = {
    autoClear: false, autoClearColor: false, autoClearDepth: true,
    outputColorSpace: THREE.SRGBColorSpace,
    capabilities: { maxSamples: 4, maxTextureSize: 8192 },
    getDrawingBufferSize: (v: THREE.Vector2) => v.copy(size),
    getPixelRatio: () => size.x / 600,
    getRenderTarget: () => target,
    getActiveCubeFace: () => 3, getActiveMipmapLevel: () => 2,
    setRenderTarget: vi.fn((next: THREE.WebGLRenderTarget | null, _face?: number, _mip?: number) => { target = next; }),
    readRenderTargetPixels: vi.fn((_target: unknown, _x: number, _y: number, _w: number, _h: number, px: Uint8Array) => px.fill(26)),
    render: vi.fn((s: THREE.Scene, c: THREE.Camera) => {
      calls.push({ scene: s, target, mode: mode.value, mask: c.layers.mask, background: s.background, clear: fake.autoClear });
    }),
  };
  const renderer = fake as unknown as THREE.WebGLRenderer;
  const draw = (pass: ScreenOutline, samples?: number) => pass.render(renderer, scene, camera, samples);
  const uniforms = () => (calls[2].scene.children[0] as THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>).material.uniforms;
  const restored = () => {
    expect(fake.setRenderTarget).toHaveBeenLastCalledWith(saved, 3, 2);
    expect(fake.autoClear).toBe(false);
    expect(fake.autoClearColor).toBe(false);
    expect(fake.autoClearDepth).toBe(true);
    expect(scene.background).toBe(background);
    expect(camera.layers.mask).toBe(33);
    expect(mode.value).toBe(0);
  };
  return { renderer, fake, camera, scene, calls, mode, options, size, draw, uniforms, restored };
}

describe('ScreenOutline', () => {
  it('composites the current color and ID depths before drawing a visible foreground without clearing', () => {
    const { options, calls, draw, restored, uniforms, camera } = setup();
    const pass = new ScreenOutline(options);
    draw(pass);
    expect(calls.map(c => [c.mask, c.mode, c.clear])).toEqual([
      [1, 1, true], [8, 2, true], [1, 0, true], [32, 0, false],
    ]);
    const [color, ids, copy, front] = calls;
    expect(ids.background).toEqual(new THREE.Color(0));
    expect(front.background).toBeNull();
    expect(copy.target).toBeNull();
    expect(front.target).toBeNull();
    expect(color.target!.texture).toMatchObject({ internalFormat: 'RGBA8', colorSpace: THREE.SRGBColorSpace });
    expect(ids.target!.samples).toBe(0);
    expect(ids.target!.texture).toMatchObject({ minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    const u = uniforms();
    expect(u.tColor.value).toBe(color.target!.texture);
    expect(u.tDepth.value).toBe(color.target!.depthTexture);
    expect(u.tObject.value).toBe(ids.target!.texture);
    expect(u.tObjectDepth.value).toBe(ids.target!.depthTexture);
    restored();
    camera.layers.disable(5);
    calls.length = 0;
    draw(pass);
    expect(calls).toHaveLength(3);
    pass.dispose();
  });

  it.each([1, 2, 3, 4])('restores state after failure at pass %i and can draw again', failed => {
    const { fake, options, draw, calls, restored } = setup();
    const pass = new ScreenOutline(options);
    const render = fake.render.getMockImplementation()!;
    for (let i = 1; i < failed; i++) fake.render.mockImplementationOnce(render);
    fake.render.mockImplementationOnce(() => { throw new Error('draw failed'); });
    expect(() => draw(pass)).toThrow('draw failed');
    restored();
    calls.length = 0;
    draw(pass);
    expect(calls).toHaveLength(4);
    restored();
    pass.dispose();
  });

  it('reuses targets until size or sample count changes and releases each depth attachment', () => {
    const { options, draw, calls, size } = setup();
    const pass = new ScreenOutline(options);
    draw(pass, 16);
    const color = calls[0].target!, ids = calls[1].target!;
    expect(color.samples).toBe(4);
    const gone = vi.fn();
    for (const target of [color, ids]) {
      target.addEventListener('dispose', gone);
      target.depthTexture!.addEventListener('dispose', gone);
    }
    draw(pass);
    expect(gone).not.toHaveBeenCalled();
    draw(pass, 0);
    expect(gone).toHaveBeenCalledTimes(2);
    expect(calls[8].target!.samples).toBe(0);
    expect(calls[9].target).toBe(ids);
    size.set(900, 450);
    draw(pass, 0);
    expect(calls[12].target).toMatchObject({ width: 900, height: 450 });
    expect(calls[13].target).toMatchObject({ width: 1800, height: 900 });
    expect(gone).toHaveBeenCalledTimes(4);
    pass.dispose();
    pass.dispose();
    expect(() => draw(pass)).toThrow(/disposed/);
  });

  it.each([0.6, 1, 2])('keeps CSS width with a drawing scale of %f', scale => {
    const { options, size, draw, uniforms } = setup();
    size.multiplyScalar(scale);
    const pass = new ScreenOutline({ ...options, radiusCssPx: 1.5 });
    draw(pass);
    expect(uniforms().uStep.value.x * 600).toBeCloseTo(1.5);
    expect(uniforms().uStep.value.y * 300).toBeCloseTo(1.5);
    expect(uniforms().uPixel.value.x * size.x).toBeCloseTo(1);
    pass.dispose();
  });

  it.each([[600, 300, 100_000], [8192, 1, 1], [1, 8192, 3], [8192, 8192, 8_388_608], [100, 100, 1_000_000]])(
    'bounds ID storage and both shader loops for %i × %i with %i pixels', (w, h, budget) => {
      const { options, size, draw, uniforms, calls } = setup();
      size.set(w, h);
      const pass = new ScreenOutline({ ...options, radiusCssPx: Number.MAX_VALUE, idScale: 1e100, maxIdPixels: budget });
      draw(pass);
      const ids = calls[1].target!;
      expect(ids.width * ids.height).toBeLessThanOrEqual(budget);
      expect(Math.max(ids.width, ids.height)).toBeLessThanOrEqual(8192);
      expect(Math.min(ids.width, ids.height)).toBeGreaterThanOrEqual(1);
      const u = uniforms();
      // Each disc extends by at most eight texels before the antialiasing margin.
      expect(Math.max(u.uStep.value.x * ids.width, u.uStep.value.y * ids.height)).toBeLessThanOrEqual(8);
      expect(u.uReach.value).toBeLessThanOrEqual(12);
      pass.dispose();
    },
  );

  it('rejects invalid or overlapping layers, dimensions and display ranges', () => {
    const { options, draw } = setup();
    const invalid: Partial<ScreenOutlineOptions>[] = [
      { idLayer: 5 }, { idLayer: 32 }, { foregroundLayer: -1 }, { foregroundLayer: 1.5 },
      { radiusCssPx: Infinity }, { idScale: 0 }, { maxIdPixels: 0.5 }, { strength: NaN },
      { color: [-1, 0, 0] }, { rimColor: [1, 2, 0] }, { rimLuma: [0.5, 0.5] },
    ];
    for (const change of invalid) expect(() => new ScreenOutline({ ...options, ...change })).toThrow(RangeError);
    const pass = new ScreenOutline(options);
    expect(() => draw(pass, -1)).toThrow(RangeError);
    pass.dispose();
  });
});

describe('SceneKit outline configuration', () => {
  it('probes display output, restores the active cube face and disables a previously enabled pass on failure', () => {
    const { renderer, camera, scene, options, calls, restored, fake } = setup();
    const kit = new SceneKit<number>();
    expect(kit.setOutline(renderer, options)).toBeUndefined();
    restored();
    calls.length = 0;
    kit.render(renderer, scene, camera);
    expect(calls).toHaveLength(4);
    const gone = vi.fn();
    calls[0].target!.addEventListener('dispose', gone);
    calls[1].target!.addEventListener('dispose', gone);
    fake.readRenderTargetPixels.mockImplementationOnce((_t, _x, _y, _w, _h, px) => px.fill(3));
    expect(kit.setOutline(renderer, options)).toEqual({ reason: 'display-space', actual: 3, expected: 26 });
    expect(gone).toHaveBeenCalledTimes(2);
    restored();
    calls.length = 0;
    kit.render(renderer, scene, camera);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ mode: 0, mask: 33 });
    kit.dispose();
  });

  it('recovers from a failed readback and releases targets on disable or kit disposal', () => {
    const { renderer, camera, scene, fake, restored, options, calls } = setup();
    fake.readRenderTargetPixels.mockImplementationOnce(() => { throw new Error('lost context'); });
    expect(checkOutlineSupport(renderer)).toEqual({ reason: 'readback' });
    restored();
    const kit = new SceneKit<number>();
    for (const disable of [true, false]) {
      expect(kit.setOutline(renderer, options)).toBeUndefined();
      calls.length = 0;
      kit.render(renderer, scene, camera);
      const gone = vi.fn();
      calls[0].target!.addEventListener('dispose', gone);
      calls[1].target!.addEventListener('dispose', gone);
      if (disable) kit.setOutline(renderer);
      else kit.dispose();
      expect(gone).toHaveBeenCalledTimes(2);
    }
    expect(() => kit.setOutline(renderer, options)).toThrow(/disposed/);
    expect(() => kit.render(renderer, scene, camera)).toThrow(/disposed/);
  });

  it('rejects unsupported output, both reversed-depth peer spellings, log depth and absent readback', () => {
    const { renderer } = setup();
    renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    expect(checkOutlineSupport(renderer)?.reason).toBe('output-color-space');
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    for (const name of ['reverseDepthBuffer', 'reversedDepthBuffer', 'logarithmicDepthBuffer']) {
      Object.assign(renderer.capabilities, { [name]: true });
      expect(checkOutlineSupport(renderer)?.reason).toBe('depth-mode');
      Object.assign(renderer.capabilities, { [name]: false });
    }
    Object.assign(renderer, { readRenderTargetPixels: undefined });
    expect(checkOutlineSupport(renderer)?.reason).toBe('readback');
  });
});
