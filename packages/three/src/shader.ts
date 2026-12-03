/**
 * Patching the caller's material so it draws baked units: the vertex shader takes each vertex through its bone
 * matrices (read from the bone texture at the instance's animation row) and the instance's placement. Everything
 * else (lighting, fog, fragment effects) is the caller's material as it is.
 */
import * as THREE from 'three';
import type { BakedModel } from './bake.js';
import type { PackedGeometry } from './pack.js';

/**
 * Vertex shader declarations. Per-instance attributes:
 * - aInst: x, y, z, yaw (radians, turning the model's +X front toward +Z)
 * - aAnim: animation row (fractional, interpolated between frames), the previous clip's frozen row, its weight, scale
 * - aTint: team color (linear rgb)
 * - aCustom: four values for the caller's own shader code, passed on as `varying vec4 vUnitCustom`
 * UNIT_COARSE (shadow passes) skips frame interpolation and transitions, halving the texture reads.
 * UNIT_PACKED reads the compact format of pack.ts (one bone, quantized position, palette color).
 */
export const UNIT_VERTEX_PARS = /* glsl */ `
#ifdef UNIT_PACKED
attribute vec4 aQuant;
uniform vec3 uQScale;
uniform vec3 uQOffset;
uniform sampler2D uPalette;
float unitBone(){ return floor(aQuant.w / 256.0); }
vec3 unitPosition(){ return uQOffset + aQuant.xyz * uQScale; }
vec4 unitPaint(){ return texelFetch(uPalette, ivec2(int(aQuant.w - unitBone() * 256.0 + 0.5), 0), 0); }
#else
attribute vec4 aBone;
attribute vec4 aWeight;
attribute float aTeam;
float unitBone(){ return aBone.x; }
vec3 unitPosition(){ return position; }
#endif
attribute vec4 aInst;
attribute vec4 aAnim;
attribute vec3 aTint;
attribute vec4 aCustom;
uniform sampler2D uBones;
varying vec4 vUnitCustom;
mat4 unitBoneAt(float b, int y){
  int x = int(b + 0.5) * 4;
  return mat4(texelFetch(uBones, ivec2(x, y), 0), texelFetch(uBones, ivec2(x + 1, y), 0),
    texelFetch(uBones, ivec2(x + 2, y), 0), texelFetch(uBones, ivec2(x + 3, y), 0));
}
mat4 unitSkinAt(int y){
#ifdef UNIT_INFLUENCES_2
  return unitBoneAt(aBone.x, y) * aWeight.x + unitBoneAt(aBone.y, y) * aWeight.y;
#else
  return unitBoneAt(unitBone(), y);
#endif
}
mat4 unitSkinRow(float row){
  float f = floor(row);
  mat4 m = unitSkinAt(int(f));
#ifndef UNIT_COARSE
  float t = row - f;
  if (t > 0.01) m += (unitSkinAt(int(f) + 1) - m) * t;
#endif
  return m;
}
mat4 unitMatrix(){
  mat4 bm = unitSkinRow(aAnim.x);
#ifndef UNIT_COARSE
  if (aAnim.z > 0.001) bm += (unitSkinRow(aAnim.y) - bm) * aAnim.z;
#endif
  float c = cos(aInst.w), s = sin(aInst.w), k = aAnim.w;
  mat4 place = mat4(c * k, 0.0, s * k, 0.0, 0.0, k, 0.0, 0.0, -s * k, 0.0, c * k, 0.0, aInst.x, aInst.y, aInst.z, 1.0);
  return place * bm;
}
`;

/** Replaces the first occurrence, or throws: a renamed shader chunk must fail loudly, not leave units undrawn. */
function swap(src: string, from: string, to: string, what: string): string {
  if (!src.includes(from)) {
    throw new Error(`@pocketrts/three: the ${what} vertex shader has no "${from}"; use a built-in mesh material of a supported three.js version`);
  }
  return src.replace(from, to);
}

interface Shader {
  vertexShader: string;
  uniforms: Record<string, THREE.IUniform>;
}

function uniformsOf(model: BakedModel, packed: PackedGeometry | null): Record<string, THREE.IUniform> {
  const u: Record<string, THREE.IUniform> = { uBones: { value: model.bones } };
  if (packed) Object.assign(u, { uQScale: { value: packed.scale }, uQOffset: { value: packed.offset }, uPalette: { value: packed.palette } });
  return u;
}

function definesOf(model: BakedModel, packed: PackedGeometry | null, coarse: boolean): string {
  return (model.influences > 1 ? '#define UNIT_INFLUENCES_2\n' : '') + (packed ? '#define UNIT_PACKED\n' : '') + (coarse ? '#define UNIT_COARSE\n' : '');
}

/** The vertex part shared by every pass: declarations, the matrix at the top of main(), and the transformed position. */
function patchCommon(shader: Shader, model: BakedModel, packed: PackedGeometry | null, coarse: boolean, what: string): void {
  Object.assign(shader.uniforms, uniformsOf(model, packed));
  let v = shader.vertexShader;
  v = swap(v, '#include <common>', `#include <common>\n${definesOf(model, packed, coarse)}${UNIT_VERTEX_PARS}`, what);
  v = swap(v, 'void main() {', 'void main() {\n\tmat4 unitM = unitMatrix();\n\tvUnitCustom = aCustom;', what);
  v = swap(v, '#include <begin_vertex>', `vec3 transformed = (unitM * vec4(unitPosition(), 1.0)).xyz;
#ifdef USE_ALPHAHASH
\tvPosition = transformed;
#endif`, what);
  shader.vertexShader = v;
}

/**
 * Makes `material` draw `model`: sets vertexColors (and flatShading for a flat model), then patches its shaders before
 * the caller's own onBeforeCompile runs, so the caller's hook sees the patched code (with `transformed` already the
 * unit's position in mesh space) and can patch further. The program cache key combines the caller's key with the
 * model's shader variant. The material must be used for this model only: its uniforms hold the model's bone texture.
 */
export function patchUnitMaterial(material: THREE.Material, model: BakedModel, packed: PackedGeometry | null): void {
  const m = material as THREE.Material & { vertexColors: boolean; flatShading?: boolean };
  m.vertexColors = true;
  if (model.flat) m.flatShading = true;
  const user = material.onBeforeCompile;
  const userKey = material.customProgramCacheKey === THREE.Material.prototype.customProgramCacheKey
    ? () => user.toString()
    : material.customProgramCacheKey.bind(material);
  const what = material.type;
  material.onBeforeCompile = (shader, renderer) => {
    patchCommon(shader, model, packed, false, what);
    // A flat model has no normals: (0, 1, 0) only feeds the shadow normal bias, flat shading lights from derivatives
    shader.vertexShader = swap(shader.vertexShader, '#include <beginnormal_vertex>', model.flat
      ? 'vec3 objectNormal = vec3(0.0, 1.0, 0.0);'
      : `vec3 objectNormal = normalize(mat3(unitM) * normal);
#ifdef USE_TANGENT
\tvec3 objectTangent = vec3(tangent.xyz);
#endif`, what);
    shader.vertexShader = swap(shader.vertexShader, '#include <color_vertex>', packed
      ? '#include <color_vertex>\n\tvec4 unitP = unitPaint();\n\tvColor.rgb = unitP.rgb * mix(vec3(1.0), aTint, unitP.a);'
      : '#include <color_vertex>\n\tvColor.rgb *= mix(vec3(1.0), aTint, aTeam);', what);
    user.call(material, shader, renderer);
  };
  const variant = `unit:${model.influences}${model.flat ? 'f' : ''}${packed ? 'p' : ''}`;
  material.customProgramCacheKey = () => `${userKey()}|${variant}`;
  material.needsUpdate = true;
}

/** Depth (directional and spot light shadows) and distance (point light shadows) materials for the model. */
export function unitShadowMaterials(model: BakedModel, packed: PackedGeometry | null): { depth: THREE.MeshDepthMaterial; distance: THREE.MeshDistanceMaterial } {
  const variant = `unitShadow:${model.influences}${packed ? 'p' : ''}`;
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = shader => patchCommon(shader, model, packed, true, depth.type);
  depth.customProgramCacheKey = () => variant;
  const distance = new THREE.MeshDistanceMaterial();
  distance.onBeforeCompile = shader => patchCommon(shader, model, packed, true, distance.type);
  distance.customProgramCacheKey = () => variant;
  return { depth, distance };
}
