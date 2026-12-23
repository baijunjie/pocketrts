import * as THREE from 'three';
import { outlineFragment, outlineVertex } from './outlineShader.js';

type RGB = readonly [number, number, number];

export interface ScreenOutlineOptions {
  /**
   * Shared material uniform. 0 = normal, 1 = color with inverse mask in alpha
   * (0 on outlined opaque surfaces, 1 elsewhere), 2 = raw RGB8 IDs, black reserved.
   * Use normal alpha blending for translucent surfaces in the color pass.
   */
  mode: THREE.IUniform<number>;
  /** Additional layer enabled on outlined meshes only, with one stable ID per object. */
  idLayer: number;
  /** Exclusive layer for overlays drawn after depth is copied back. Omit for no extra pass. */
  foregroundLayer?: number;
  /**
   * Disc radius in CSS pixels, default 1. Use a pixel ratio including resolution scaling.
   * Bounded to eight drawing buffer pixels and eight ID texels to limit per-fragment work.
   */
  radiusCssPx?: number;
  /** Display RGB components in [0, 1], default white. */
  color?: RGB;
  /** Outer edge color over bright surfaces, default color. */
  rimColor?: RGB;
  /** Increasing display luminance thresholds in [0, 1] for the rim transition, default [0, 1]. */
  rimLuma?: readonly [number, number];
  /** Opacity in [0, 1], default 1. */
  strength?: number;
  /** ID texels per drawing buffer pixel on each axis, default 2, capped at 4. */
  idScale?: number;
  /** Maximum area of the ID target in pixels, default 8 Mi pixels. */
  maxIdPixels?: number;
}

export type OutlineIssue =
  | { reason: 'display-space'; actual: number; expected: number }
  | { reason: 'readback' | 'output-color-space' | 'depth-mode' };

function displayTarget(width: number, height: number, samples: number): THREE.WebGLRenderTarget {
  // Three applies canvas tone mapping and output encoding to XR targets. RGBA8 keeps
  // blending in display space and prevents a second hardware sRGB conversion.
  const target = new THREE.WebGLRenderTarget(width, height, {
    colorSpace: THREE.SRGBColorSpace, internalFormat: 'RGBA8', samples,
    depthTexture: new THREE.DepthTexture(width, height),
  });
  return Object.assign(target, { isXRRenderTarget: true });
}

function release(target?: THREE.WebGLRenderTarget): void {
  if (!target) return;
  // Some peer versions dispose the attached depth texture with the target, others
  // destroy its GPU storage directly. Notify user-space listeners exactly once.
  const depth = target.depthTexture!;
  let released = false;
  const mark = () => { released = true; };
  depth.addEventListener('dispose', mark);
  target.dispose();
  depth.removeEventListener('dispose', mark);
  if (!released) depth.dispose();
}

function withTarget(renderer: THREE.WebGLRenderer, draw: () => void): void {
  const previous = renderer.getRenderTarget();
  const face = renderer.getActiveCubeFace(), mip = renderer.getActiveMipmapLevel();
  const { autoClear, autoClearColor, autoClearDepth } = renderer;
  try {
    renderer.autoClear = renderer.autoClearColor = renderer.autoClearDepth = true;
    draw();
  } finally {
    renderer.autoClear = autoClear;
    renderer.autoClearColor = autoClearColor;
    renderer.autoClearDepth = autoClearDepth;
    renderer.setRenderTarget(previous, face, mip);
  }
}

/** Probe once per renderer before using ScreenOutline. Undefined means the canvas path is supported. */
export function checkOutlineSupport(renderer: THREE.WebGLRenderer): OutlineIssue | undefined {
  if (renderer.outputColorSpace !== THREE.SRGBColorSpace) return { reason: 'output-color-space' };
  const caps = renderer.capabilities;
  if (caps.logarithmicDepthBuffer || ('reversedDepthBuffer' in caps && caps.reversedDepthBuffer) || ('reverseDepthBuffer' in caps && caps.reverseDepthBuffer)) {
    return { reason: 'depth-mode' };
  }
  if (typeof renderer.readRenderTargetPixels !== 'function') return { reason: 'readback' };
  const target = displayTarget(1, 1, 0);
  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x1a1a1a);
  const pixel = new Uint8Array(4);
  try {
    withTarget(renderer, () => {
      renderer.setRenderTarget(target);
      renderer.render(scene, new THREE.OrthographicCamera());
      renderer.readRenderTargetPixels(target, 0, 0, 1, 1, pixel);
    });
  } catch {
    return { reason: 'readback' };
  } finally {
    release(target);
  }
  // Linear output would be about 3. Allow a few code values for rounding and dithering.
  const expected = 26;
  if (Math.abs(pixel[0] - expected) > 3) return { reason: 'display-space', actual: pixel[0], expected };
}

function unit(v: number): boolean {
  return v >= 0 && v <= 1;
}

function layer(n: number): boolean {
  return Number.isInteger(n) && n >= 0 && n < 32;
}

/** Full opaque sRGB canvas with standard depth. Use a dedicated pass per renderer. */
export class ScreenOutline {
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.OrthographicCamera();
  private readonly empty = new THREE.Color(0);
  private readonly size = new THREE.Vector2();
  private readonly triangle: THREE.Mesh<THREE.BufferGeometry, THREE.ShaderMaterial>;
  private readonly options: ScreenOutlineOptions & {
    radiusCssPx: number; idScale: number; maxIdPixels: number;
  };
  private color?: THREE.WebGLRenderTarget;
  private ids?: THREE.WebGLRenderTarget;
  private disposed = false;

  constructor(options: ScreenOutlineOptions) {
    const { idLayer, foregroundLayer, radiusCssPx = 1, idScale = 2, maxIdPixels = 8_388_608,
      strength = 1, color = [1, 1, 1], rimColor = color, rimLuma = [0, 1] } = options;
    if (!layer(idLayer) || (foregroundLayer !== undefined && (!layer(foregroundLayer) || idLayer === foregroundLayer))) {
      throw new RangeError('idLayer and foregroundLayer must be distinct integer layers in [0, 31]');
    }
    if (![radiusCssPx, idScale].every(n => Number.isFinite(n) && n > 0)) {
      throw new RangeError('radiusCssPx and idScale must be positive and finite');
    }
    if (!Number.isSafeInteger(maxIdPixels) || maxIdPixels < 1) throw new RangeError('maxIdPixels must be a positive safe integer');
    if (!unit(strength) || !color.every(unit) || !rimColor.every(unit)) {
      throw new RangeError('strength, color and rimColor components must be in [0, 1]');
    }
    if (!rimLuma.every(unit) || !(rimLuma[0] < rimLuma[1])) throw new RangeError('rimLuma must increase within [0, 1]');
    this.options = { ...options, radiusCssPx, idScale, maxIdPixels };
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    const material = new THREE.ShaderMaterial({
      vertexShader: outlineVertex, fragmentShader: outlineFragment,
      depthFunc: THREE.AlwaysDepth, toneMapped: false, blending: THREE.NoBlending,
      uniforms: {
        tColor: { value: null }, tDepth: { value: null }, tObject: { value: null }, tObjectDepth: { value: null },
        uPixel: { value: new THREE.Vector2() }, uStep: { value: new THREE.Vector2() }, uReach: { value: 0 },
        uColor: { value: new THREE.Vector3(...color) }, uRimColor: { value: new THREE.Vector3(...rimColor) },
        uRimLuma: { value: new THREE.Vector2(...rimLuma) }, uStrength: { value: strength },
      },
    });
    this.triangle = new THREE.Mesh(geometry, material);
    this.triangle.frustumCulled = false;
    this.scene.add(this.triangle);
  }

  /** Render to the canvas. Color MSAA defaults to 4, capped by the device. IDs are always single-sampled. */
  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera, samples = 4): void {
    if (this.disposed) throw new Error('ScreenOutline is disposed');
    if (!Number.isSafeInteger(samples) || samples < 0) throw new RangeError('samples must be a nonnegative safe integer');
    const { x: w, y: h } = renderer.getDrawingBufferSize(this.size);
    const { maxTextureSize, maxSamples } = renderer.capabilities;
    if (w <= 0 || h <= 0 || w > maxTextureSize || h > maxTextureSize) {
      renderer.render(scene, camera);
      return;
    }
    const { mode, idLayer, foregroundLayer, idScale, maxIdPixels: budget, radiusCssPx } = this.options;
    const scale = Math.min(4, idScale, maxTextureSize / Math.max(w, h), Math.sqrt(budget / (w * h)));
    // Clamping a very thin target's short edge to one must not exceed the area budget.
    const iw = Math.min(budget, Math.max(1, Math.floor(w * scale)));
    const ih = Math.min(Math.floor(budget / iw), Math.max(1, Math.floor(h * scale)));
    samples = Math.min(samples, maxSamples);
    if (!this.color || this.color.width !== w || this.color.height !== h || this.color.samples !== samples) {
      release(this.color);
      this.color = displayTarget(w, h, samples);
    }
    if (!this.ids || this.ids.width !== iw || this.ids.height !== ih) {
      release(this.ids);
      this.ids = new THREE.WebGLRenderTarget(iw, ih, {
        minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthTexture: new THREE.DepthTexture(iw, ih),
      });
    }
    const { color, ids } = this;
    const u = this.triangle.material.uniforms;
    u.tColor.value = color.texture;
    u.tDepth.value = color.depthTexture;
    u.tObject.value = ids.texture;
    u.tObjectDepth.value = ids.depthTexture;
    const radius = Math.min(radiusCssPx * renderer.getPixelRatio(), 8, 8 * w / iw, 8 * h / ih);
    u.uStep.value.set(radius / w, radius / h);
    u.uPixel.value.set(1 / w, 1 / h);
    // A coarse ID texel may cover thousands of output pixels. Skip the empty-area
    // optimization if testing its full footprint would cost more than the dilation.
    const reach = Math.round(1.15 * radius + 0.33 + 0.1 * Math.max(w / iw, h / ih));
    u.uReach.value = reach <= 12 ? reach : 0;

    const mask = camera.layers.mask, background = scene.background, previousMode = mode.value;
    const foreground = foregroundLayer !== undefined && camera.layers.isEnabled(foregroundLayer);
    try {
      withTarget(renderer, () => {
        if (foreground) camera.layers.disable(foregroundLayer);
        renderer.setRenderTarget(color);
        mode.value = 1;
        renderer.render(scene, camera);

        camera.layers.set(idLayer);
        scene.background = this.empty;
        renderer.setRenderTarget(ids);
        mode.value = 2;
        renderer.render(scene, camera);

        renderer.setRenderTarget(null);
        mode.value = 0;
        renderer.render(this.scene, this.camera);
        if (foreground) {
          // A solid scene background forces a clear even with autoClear off.
          scene.background = null;
          renderer.autoClear = false;
          camera.layers.set(foregroundLayer);
          renderer.render(scene, camera);
        }
      });
    } finally {
      camera.layers.mask = mask;
      scene.background = background;
      mode.value = previousMode;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    release(this.color);
    release(this.ids);
    this.triangle.geometry.dispose();
    this.triangle.material.dispose();
  }
}
