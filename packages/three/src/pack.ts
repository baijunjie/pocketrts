/**
 * The compact vertex format for blocky models: four Uint16 per vertex, the position quantized over the model's
 * bounding box (x, y, z) and `bone column × 256 + palette entry`. A blocky model (one bone per vertex, no normals,
 * few colors) otherwise carries position, color, aBone, aWeight and aTeam, 60 bytes a vertex; packed it is 8. The
 * colors and team flags go into a float palette texture, so colors lose no precision.
 */
import * as THREE from 'three';

/** A packed geometry and the model-level values that restore it. */
export interface PackedGeometry {
  /**
   * One attribute, aQuant (Uint16 × 4), plus the original index. It is not split into a 3-component position and a
   * 1-component entry: Direct3D 11 has no 3-component 16-bit format and Metal may require 4-byte aligned attribute
   * offsets, so ANGLE would convert a split buffer to a wider format on the GPU. With no position attribute the
   * geometry can only be drawn indexed
   */
  geometry: THREE.BufferGeometry;
  /** Model position = offset + quantized × scale */
  scale: THREE.Vector3;
  offset: THREE.Vector3;
  /** Entry i is color i (linear rgb); a = 1 marks a team-colored entry */
  palette: THREE.DataTexture;
}

export const QUANT_MAX = 65535;
const SLOTS = 256;

/**
 * Packs an indexed, normal-free, single-bone geometry (position, color, aBone, aTeam). Returns null when it does not
 * fit the format: normals present, more than 256 bone columns or more than 256 distinct colors.
 */
export function packGeometry(g: THREE.BufferGeometry): PackedGeometry | null {
  if (g.getAttribute('normal') || !g.getIndex()) return null;
  const pos = g.getAttribute('position'), col = g.getAttribute('color'), bone = g.getAttribute('aBone'), team = g.getAttribute('aTeam');
  if (!pos || !col || !bone || !team) return null;
  const n = pos.count;
  const box = new THREE.Box3().setFromBufferAttribute(pos as THREE.BufferAttribute);
  const offset = box.min.clone();
  const size = box.getSize(new THREE.Vector3());
  const scale = new THREE.Vector3(size.x / QUANT_MAX, size.y / QUANT_MAX, size.z / QUANT_MAX);
  const colors = new Map<string, number>();
  const pal: number[] = [];
  const data = new Uint16Array(n * 4);
  const quant = (v: number, o: number, s: number): number => (s > 0 ? Math.round((v - o) / s) : 0);
  for (let i = 0; i < n; i++) {
    const b = Math.round(bone.getX(i));
    if (b < 0 || b >= SLOTS) return null;
    const r = col.getX(i), gg = col.getY(i), bb = col.getZ(i), t = team.getX(i) > 0.5 ? 1 : 0;
    const key = `${r},${gg},${bb},${t}`;
    let c = colors.get(key);
    if (c === undefined) {
      if (pal.length / 4 >= SLOTS) return null;
      c = pal.length / 4;
      colors.set(key, c);
      pal.push(r, gg, bb, t);
    }
    data[i * 4] = quant(pos.getX(i), offset.x, scale.x);
    data[i * 4 + 1] = quant(pos.getY(i), offset.y, scale.y);
    data[i * 4 + 2] = quant(pos.getZ(i), offset.z, scale.z);
    data[i * 4 + 3] = b * SLOTS + c;
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('aQuant', new THREE.BufferAttribute(data, 4, false));
  geometry.setIndex(g.getIndex());
  geometry.boundingBox = box;
  geometry.boundingSphere = box.getBoundingSphere(new THREE.Sphere());
  const palette = new THREE.DataTexture(new Float32Array(pal), pal.length / 4, 1, THREE.RGBAFormat, THREE.FloatType);
  palette.minFilter = palette.magFilter = THREE.NearestFilter;
  palette.generateMipmaps = false;
  palette.needsUpdate = true;
  return { geometry, scale, offset, palette };
}
