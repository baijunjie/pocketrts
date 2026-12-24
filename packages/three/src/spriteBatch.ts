import * as THREE from 'three';
import type { Sprite } from './spriteAtlas.js';

/**
 * How a sprite is laid out:
 * - `camera`: world units, facing the camera (particles, bars over units)
 * - `ground`: world units, flat on the ground, the image's top toward -Z (rings, shadows, decals)
 * - `screen`: CSS pixels at any distance (names, icons)
 * - `axis`: world units, its width along `axis`, turned around it to face the camera (arrows, trails, rain)
 */
export type SpriteMode = 'camera' | 'ground' | 'screen' | 'axis';

const MODES: Record<SpriteMode, number> = { camera: 0, ground: 1, screen: 2, axis: 3 };

/** One sprite to draw. Reuse one object for every add() call rather than allocating per sprite. */
export interface SpriteDraw {
  sprite: Sprite;
  mode: SpriteMode;
  /** Position of the anchor in world space */
  x: number;
  y: number;
  z: number;
  /** World units, or CSS pixels in `screen` mode; default the sprite's own size */
  width?: number;
  height?: number;
  /** The point of the image placed at the position, from its top-left corner, in image sizes; default 0.5, may lie outside [0, 1] */
  anchorX?: number;
  anchorY?: number;
  /** Radians, `ground` mode: turns the image's right side from +X toward +Z; default 0 */
  angle?: number;
  /** `axis` mode: nonzero direction of the image's right side in world space; default +X */
  axis?: { x: number; y: number; z: number };
  /** Multiplies the image, linear rgb (a THREE.Color works); default white */
  tint?: { r: number; g: number; b: number };
  /** In [0, 1], default 1 */
  opacity?: number;
}

export interface SpriteBatchOptions {
  /** Test against the scene's depth, default true. Sprites never write depth. */
  depthTest?: boolean;
  /** Draw in the transparent queue, after the opaque scene; default true. False draws among the opaque objects by renderOrder. */
  transparent?: boolean;
  /** Default 0 */
  renderOrder?: number;
  /** Polygon offset factor and units, for sprites lying on a surface; default none */
  offset?: readonly [factor: number, units: number];
  /** Initial capacity in sprites, default 256. The batch grows as needed. */
  capacity?: number;
  /** Drawing area in CSS pixels, for `screen` mode. Several batches may share one vector. */
  viewport?: THREE.Vector2;
  /**
   * GLSL body of `vec4 spriteColor(vec4 texel, vec4 tint)`, to replace how a pixel gets its color. `texel` is the
   * premultiplied sample, `tint` the instance's tint and opacity, not premultiplied. Return a premultiplied color in
   * the output's encoding.
   */
  color?: string;
}

const VERTEX = /* glsl */ `
#include <common>
#include <logdepthbuf_pars_vertex>
uniform sampler2D uTexture;
uniform vec2 uViewport;
attribute vec3 aPosition;
attribute vec4 aBox;
attribute vec4 aRect;
attribute vec4 aTint;
attribute vec4 aAxis;
varying vec2 vTexel;
varying vec4 vTint;
void main() {
  vec2 corner = (uv - aBox.zw) * aBox.xy;
  int mode = int(aAxis.w + 0.5);
  vec3 at = aPosition;
  if (mode == 0) {
    at += vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]) * corner.x
      - vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]) * corner.y;
  } else if (mode == 1) {
    float c = cos(aAxis.x), s = sin(aAxis.x);
    at.xz += vec2(corner.x * c - corner.y * s, corner.x * s + corner.y * c);
  } else if (mode == 3) {
    vec3 along = normalize(aAxis.xyz);
    vec3 toCamera = isOrthographic ? vec3(viewMatrix[0][2], viewMatrix[1][2], viewMatrix[2][2]) : cameraPosition - at;
    at += along * corner.x + normalize(cross(along, toCamera)) * corner.y;
  }
  gl_Position = projectionMatrix * viewMatrix * vec4(at, 1.0);
  if (mode == 2) gl_Position.xy += corner / uViewport * vec2(2.0, -2.0) * gl_Position.w;
  #include <logdepthbuf_vertex>
  vTexel = (aRect.xy + aRect.zw * uv) / vec2(textureSize(uTexture, 0));
  vTint = aTint;
}`;

const COLOR = /* glsl */ `
  float alpha = texel.a * tint.a;
  vec3 linear = sRGBTransferEOTF(vec4(texel.rgb / max(texel.a, 0.001), 1.0)).rgb * tint.rgb;
  return vec4(linearToOutputTexel(vec4(linear, 1.0)).rgb * alpha, alpha);`;

const fragment = (color: string): string => /* glsl */ `
#include <common>
#include <logdepthbuf_pars_fragment>
uniform sampler2D uTexture;
varying vec2 vTexel;
varying vec4 vTint;
vec4 spriteColor(vec4 texel, vec4 tint) {
${color}
}
void main() {
  #include <logdepthbuf_fragment>
  gl_FragColor = spriteColor(texture2D(uTexture, vTexel), vTint);
  if (gl_FragColor.a < 0.5 / 255.0) discard;
}`;

// Interleaved per-instance layout (floats): aPosition 3, aBox 4, aRect 4, aTint 4, aAxis 4
const STRIDE = 19;

/**
 * Sprites from one texture in one draw call, rewritten every frame between begin() and end(). They overlap in the
 * order they were added. Keep the mesh at the world origin.
 */
export class SpriteBatch {
  /** Add this to the scene */
  readonly mesh: THREE.Mesh<THREE.InstancedBufferGeometry, THREE.ShaderMaterial>;
  /** Drawing area in CSS pixels, for `screen` mode */
  readonly viewport: THREE.Vector2;
  /** Sprites added since begin() */
  count = 0;
  private data = new Float32Array(0);
  private buffer!: THREE.InstancedInterleavedBuffer;
  private readonly geometry = new THREE.InstancedBufferGeometry();

  /** @param texture an atlas's texture, or any premultiplied texture with flipY off; stays the caller's */
  constructor(texture: THREE.Texture, options: SpriteBatchOptions = {}) {
    const { capacity = 256, offset, renderOrder = 0 } = options;
    if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('capacity must be a positive integer');
    this.viewport = options.viewport ?? new THREE.Vector2(1, 1);
    this.geometry.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(12), 3));
    this.geometry.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 0, 1, 1, 1], 2));
    this.geometry.setIndex([0, 2, 1, 1, 2, 3]);
    const material = new THREE.ShaderMaterial({
      vertexShader: VERTEX, fragmentShader: fragment(options.color ?? COLOR),
      uniforms: { uTexture: { value: texture }, uViewport: { value: this.viewport } },
      side: THREE.DoubleSide, depthWrite: false, toneMapped: false,
      depthTest: options.depthTest ?? true, transparent: options.transparent ?? true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      polygonOffset: !!offset, polygonOffsetFactor: offset?.[0] ?? 0, polygonOffsetUnits: offset?.[1] ?? 0,
    });
    this.mesh = new THREE.Mesh(this.geometry, material);
    this.mesh.renderOrder = renderOrder;
    // Only the shader knows where the sprites are, so neither culling nor picking can use the geometry
    this.mesh.frustumCulled = this.mesh.matrixAutoUpdate = false;
    this.mesh.raycast = () => {};
    this.mesh.visible = false;
    this.grow(capacity);
  }

  /** Current capacity in sprites */
  get capacity(): number {
    return this.data.length / STRIDE;
  }

  /** Starts a frame: forgets the previous frame's sprites. */
  begin(): void {
    this.count = 0;
  }

  /** Adds one sprite on top of the earlier ones; returns its index. */
  add(d: SpriteDraw): number {
    if (this.count === this.capacity) this.grow(this.count * 2);
    const { sprite: { rect }, axis, tint } = d;
    const i = this.count++, a = this.data, o = i * STRIDE;
    a[o] = d.x;
    a[o + 1] = d.y;
    a[o + 2] = d.z;
    a[o + 3] = d.width ?? d.sprite.width;
    a[o + 4] = d.height ?? d.sprite.height;
    a[o + 5] = d.anchorX ?? 0.5;
    a[o + 6] = d.anchorY ?? 0.5;
    a[o + 7] = rect.x;
    a[o + 8] = rect.y;
    a[o + 9] = rect.width;
    a[o + 10] = rect.height;
    a[o + 11] = tint ? tint.r : 1;
    a[o + 12] = tint ? tint.g : 1;
    a[o + 13] = tint ? tint.b : 1;
    a[o + 14] = d.opacity ?? 1;
    if (d.mode === 'ground') a[o + 15] = d.angle ?? 0;
    else {
      a[o + 15] = axis ? axis.x : 1;
      a[o + 16] = axis ? axis.y : 0;
      a[o + 17] = axis ? axis.z : 0;
    }
    a[o + 18] = MODES[d.mode];
    return i;
  }

  /** Ends a frame: uploads the sprites added since begin(); a batch with none is hidden. */
  end(): void {
    this.geometry.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    this.buffer.clearUpdateRanges();
    if (!this.count) return;
    this.buffer.addUpdateRange(0, this.count * STRIDE);
    this.buffer.needsUpdate = true;
  }

  /** Frees the batch's GPU resources. The texture stays. */
  dispose(): void {
    this.mesh.removeFromParent();
    this.geometry.dispose();
    this.mesh.material.dispose();
  }

  private grow(capacity: number): void {
    const data = new Float32Array(capacity * STRIDE);
    data.set(this.data);
    this.data = data;
    // The batch alone draws this geometry: disposing it frees the smaller buffer and three.js's cached instance
    // limit, and the next draw sets everything up again
    this.geometry.dispose();
    const buffer = this.buffer = new THREE.InstancedInterleavedBuffer(data, STRIDE);
    buffer.setUsage(THREE.DynamicDrawUsage);
    let offset = 0;
    for (const [name, size] of [['aPosition', 3], ['aBox', 4], ['aRect', 4], ['aTint', 4], ['aAxis', 4]] as const) {
      this.geometry.setAttribute(name, new THREE.InterleavedBufferAttribute(buffer, size, offset));
      offset += size;
    }
  }
}
