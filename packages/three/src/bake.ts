/**
 * Skeletal animation baking: rigged meshes and rigid parts are merged into one geometry, and the bone matrices of
 * every recorded frame are written into a float texture, one row per frame. A drawn instance then only names a row;
 * the vertex shader reads the matrices from that row, so a thousand animated units draw in one instanced call.
 */
import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import type { Clip } from './clip.js';
import { type PackedGeometry, packGeometry } from './pack.js';
import { PoseBounds } from './poseBounds.js';

/**
 * Optional per-vertex level-of-detail attribute (1 component) on source geometries: the coarsest level that still
 * draws the vertex (0 = drawn at full detail only). The underscore follows glTF's rule for custom attribute names, so
 * GLTFLoader keeps it under this name. A triangle is drawn down to the lowest level among its three vertices.
 */
export const LOD_ATTRIBUTE = '_lod';
/** Optional per-vertex team attribute (1 component, 1 = team-colored) on source geometries; see `team` below. */
export const TEAM_ATTRIBUTE = '_team';

/** A vertex handed to a paint callback; change `color` and `team` in place. */
export interface PaintVertex {
  /** Linear color */
  color: THREE.Color;
  /** Position in the mesh's own (bind-time) space */
  position: THREE.Vector3;
  /** Name of the bone with the largest weight; for a rigid part, the node it moves with (a rigid mesh found by addSkinned moves with itself) */
  bone: string;
  /** Whether the instance's team color multiplies this vertex's color */
  team: boolean;
}

export interface PartOptions {
  /**
   * Which materials are team-colored: their vertices are multiplied by each instance's team color, so model them in
   * white or grey (the grey sets the shade). Vertices whose source geometry has TEAM_ATTRIBUTE = 1 are team-colored too
   */
  team?: (material: THREE.Material) => boolean;
  /** Changes each vertex's color or team flag after both are taken from the source */
  paint?: (v: PaintVertex) => void;
}

/** The baked result: one geometry, its bone texture and clips. Shared by any number of batches. */
export class BakedModel {
  private poseBounds?: PoseBounds;
  private packedCache: PackedGeometry | null | undefined;

  /**
   * @param geometry indexed; attributes position, color, aBone, aWeight, aTeam and, unless flat, normal
   * @param bones float RGBA texture: 4 texels (a 4×4 matrix) per bone column, one row per frame
   * @param influences bones per vertex (1 or 2)
   * @param flat no normals: blocky models whose every vertex normal equals its face normal are drawn with flat shading
   * @param bounds bounding box of the first recorded frame
   * @param lods index count drawn at each level of detail, from full (lods[0], all indices) to coarsest; the
   *   geometry's triangles are sorted coarsest first, so each level draws a prefix of the index
   */
  constructor(
    readonly geometry: THREE.BufferGeometry,
    readonly bones: THREE.DataTexture,
    readonly clips: Readonly<Record<string, Clip>>,
    readonly influences: 1 | 2,
    readonly flat: boolean,
    readonly bounds: THREE.Box3,
    readonly lods: readonly number[],
  ) {}

  /** Height of the first recorded frame above y = 0 */
  get height(): number {
    return this.bounds.max.y;
  }

  /** Number of levels of detail (1 when the sources carried no LOD_ATTRIBUTE) */
  get levels(): number {
    return this.lods.length;
  }

  /**
   * The compact vertex format of a blocky model (flat, one bone per vertex, at most 256 bone columns and colors),
   * computed once; null for any other model.
   */
  packed(): PackedGeometry | null {
    if (this.packedCache === undefined) this.packedCache = this.flat && this.influences === 1 ? packGeometry(this.geometry) : null;
    return this.packedCache;
  }

  /**
   * Radius around the model origin in model units, cached by frame. Covers linear interpolation
   * within a fractional texture row. Returns Infinity for two-bone models or unavailable rows.
   */
  poseRadius(row: number): number {
    // Match the instance buffer before choosing the two endpoints of the shader's linear segment.
    row = Math.fround(row);
    if (this.influences !== 1 || !(row >= 0 && row <= this.bones.image.height - 1)) return Infinity;
    const bounds = this.poseBounds ??= new PoseBounds(this);
    const lo = Math.floor(row), radius = bounds.frame(lo);
    return row === lo ? radius : Math.max(radius, bounds.frame(lo + 1));
  }

  /** Frees the bone texture and palette. Dispose every batch drawing this model first. */
  dispose(): void {
    this.poseBounds = undefined;
    this.bones.dispose();
    this.packedCache?.palette.dispose();
  }
}

const DEFAULT_FPS = 30;
const tmpColor = new THREE.Color();
const tmpPos = new THREE.Vector3();

/** The two skin slots (0..3) of a vertex with the largest weights, strongest first. */
function strongestSlots(sw: THREE.BufferAttribute | THREE.InterleavedBufferAttribute, i: number): [number, number] {
  let a = 0, b = -1;
  for (let k = 1; k < 4; k++) if (sw.getComponent(i, k) > sw.getComponent(i, a)) a = k;
  for (let k = 0; k < 4; k++) if (k !== a && (b < 0 || sw.getComponent(i, k) > sw.getComponent(i, b))) b = k;
  return [a, b];
}

/**
 * Copies a mesh's geometry (non-indexed) with position, normal, linear color, aTeam and the optional skin and LOD
 * attributes. `boneOf(g, i)` names vertex i's strongest bone for the paint callback, reading the copy `g`.
 */
function partGeometry(mesh: THREE.Mesh, opts: PartOptions, boneOf: (g: THREE.BufferGeometry, i: number) => string): THREE.BufferGeometry {
  const src = mesh.geometry.getIndex() ? mesh.geometry.toNonIndexed() : mesh.geometry;
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', src.getAttribute('position').clone());
  if (src.getAttribute('normal')) g.setAttribute('normal', src.getAttribute('normal').clone());
  else g.computeVertexNormals();
  for (const k of ['skinIndex', 'skinWeight', LOD_ATTRIBUTE]) {
    const a = src.getAttribute(k);
    if (a) g.setAttribute(k, a.clone());
  }
  const n = g.getAttribute('position').count;
  const col = new Float32Array(n * 3), team = new Float32Array(n);
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  const srcCol = src.getAttribute('color'), srcTeam = src.getAttribute(TEAM_ATTRIBUTE);
  const groups = src.groups.length ? src.groups : [{ start: 0, count: n, materialIndex: 0 }];
  const v: PaintVertex = { color: tmpColor, position: tmpPos, bone: '', team: false };
  for (const gr of groups) {
    const mat = mats[gr.materialIndex ?? 0] ?? mats[0];
    const matColor = (mat as THREE.MeshStandardMaterial).color;
    const matTeam = !!opts.team?.(mat);
    for (let i = gr.start; i < Math.min(n, gr.start + gr.count); i++) {
      if (srcCol) tmpColor.setRGB(srcCol.getX(i), srcCol.getY(i), srcCol.getZ(i));
      else tmpColor.setRGB(1, 1, 1);
      if (matColor) tmpColor.multiply(matColor);
      v.team = matTeam || (!!srcTeam && srcTeam.getX(i) > 0.5);
      if (opts.paint) {
        tmpPos.fromBufferAttribute(g.getAttribute('position'), i);
        v.bone = boneOf(g, i);
        opts.paint(v);
      }
      tmpColor.toArray(col, i * 3);
      team[i] = v.team ? 1 : 0;
    }
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('aTeam', new THREE.BufferAttribute(team, 1));
  return g;
}

export class RigBaker {
  /**
   * Parent every model and part under this root. Model space is the root's space: the batch places it with +X as the
   * front, +Y up and the feet at y = 0, so build the models that way
   */
  readonly root = new THREE.Group();
  private readonly cols: { node: THREE.Object3D; inv: THREE.Matrix4 | null }[] = [];
  private readonly parts: THREE.BufferGeometry[] = [];
  private readonly frames: Float32Array[] = [];
  private readonly clips: Record<string, Clip> = {};
  private influences: 1 | 2 = 1;

  /** The bone-texture column of a bone and inverse bind matrix; a pair already present is reused. */
  private colFor(node: THREE.Object3D, inv: THREE.Matrix4): number {
    const k = this.cols.findIndex(c => c.node === node && c.inv !== null && c.inv.equals(inv));
    if (k >= 0) return k;
    this.cols.push({ node, inv });
    return this.cols.length - 1;
  }

  /**
   * Adds every mesh under `scene` (which must be under `root`): skinned meshes keep their two strongest bones per
   * vertex, other meshes (weapons, shields parented to bones) move rigidly with their own node.
   */
  addSkinned(scene: THREE.Object3D, options: PartOptions = {}): void {
    const rigid: THREE.Mesh[] = [];
    scene.traverse(o => {
      const m = o as THREE.SkinnedMesh;
      if (!(o as THREE.Mesh).isMesh) return;
      if (!m.isSkinnedMesh) {
        rigid.push(o as THREE.Mesh);
        return;
      }
      const bonesOf = m.skeleton.bones;
      const g = partGeometry(m, options, (pg, i) => {
        const [a] = strongestSlots(pg.getAttribute('skinWeight'), i);
        return bonesOf[pg.getAttribute('skinIndex').getComponent(i, a)]?.name ?? '';
      });
      g.applyMatrix4(m.bindMatrix);
      // A skeleton split into several meshes (one per material) shares its columns, so the texture does not grow with the mesh count
      const colOf = bonesOf.map((bone, j) => this.colFor(bone, m.skeleton.boneInverses[j]));
      const si = g.getAttribute('skinIndex'), sw = g.getAttribute('skinWeight');
      const n = si.count;
      const bone = new Float32Array(n * 4), weight = new Float32Array(n * 4);
      for (let i = 0; i < n; i++) {
        // Two strongest bones only: the vertex shader reads half the matrices
        const [a, b] = strongestSlots(sw, i);
        const wa = sw.getComponent(i, a), wb = sw.getComponent(i, b);
        bone[i * 4] = colOf[si.getComponent(i, a)];
        weight[i * 4] = 1;
        if (wb > 0.02) {
          this.influences = 2;
          bone[i * 4 + 1] = colOf[si.getComponent(i, b)];
          weight[i * 4] = wa / (wa + wb);
          weight[i * 4 + 1] = wb / (wa + wb);
        }
      }
      g.deleteAttribute('skinIndex');
      g.deleteAttribute('skinWeight');
      g.setAttribute('aBone', new THREE.BufferAttribute(bone, 4));
      g.setAttribute('aWeight', new THREE.BufferAttribute(weight, 4));
      this.parts.push(g);
    });
    for (const m of rigid) this.addRigid(m, m, options);
  }

  /** The bone-texture column of a rigid node; parts on the same node share it. */
  private rigidCol(node: THREE.Object3D): number {
    const k = this.cols.findIndex(c => c.node === node && c.inv === null);
    if (k >= 0) return k;
    this.cols.push({ node, inv: null });
    return this.cols.length - 1;
  }

  /**
   * Adds a rigid part that moves with `parent` (which must be under `root`). `part` is either a mesh, whose geometry,
   * materials and vertex colors are used, or a bare geometry (white unless it has a color attribute); either way its
   * vertices are in the parent's local space.
   */
  addRigid(part: THREE.Mesh | THREE.BufferGeometry, parent: THREE.Object3D, options: PartOptions = {}): void {
    const mesh = (part as THREE.Mesh).isMesh ? (part as THREE.Mesh) : new THREE.Mesh(part as THREE.BufferGeometry, new THREE.MeshBasicMaterial());
    const g = partGeometry(mesh, options, () => parent.name);
    for (const k of ['skinIndex', 'skinWeight']) g.deleteAttribute(k);
    const n = g.getAttribute('position').count, col = this.rigidCol(parent);
    const bone = new Float32Array(n * 4), weight = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      bone[i * 4] = col;
      weight[i * 4] = 1;
    }
    g.setAttribute('aBone', new THREE.BufferAttribute(bone, 4));
    g.setAttribute('aWeight', new THREE.BufferAttribute(weight, 4));
    this.parts.push(g);
  }

  /**
   * Records a clip: `pose(t, phase)` puts every model in its pose at second t (phase = t / seconds). Records
   * round(seconds × fps) frame steps plus the end pose.
   */
  clip(name: string, seconds: number, pose: (t: number, phase: number) => void, fps = DEFAULT_FPS): Clip {
    const n = Math.max(1, Math.round(seconds * fps));
    const clip = { start: this.frames.length, n, seconds };
    this.clips[name] = clip;
    const m = new THREE.Matrix4();
    for (let f = 0; f <= n; f++) {
      pose((f / n) * seconds, f / n);
      this.root.updateMatrixWorld(true);
      const row = new Float32Array(this.cols.length * 16);
      this.cols.forEach((c, j) => {
        if (c.inv) m.multiplyMatrices(c.node.matrixWorld, c.inv);
        else m.copy(c.node.matrixWorld);
        m.toArray(row, j * 16);
      });
      this.frames.push(row);
    }
    return clip;
  }

  /** Lets another name play an already recorded clip (no extra texture rows; batches see the same clip). */
  alias(name: string, from: string): void {
    const c = this.clips[from];
    if (!c) throw new Error(`RigBaker: no clip named ${from}`);
    this.clips[name] = c;
  }

  /**
   * Merges the parts and builds the bone texture. Needs at least one part and one recorded clip, and every bone or
   * node a part moves with must be added before the first clip is recorded.
   */
  build(): BakedModel {
    if (!this.parts.length) throw new Error('RigBaker: nothing to build, add a part first');
    if (!this.frames.length) throw new Error('RigBaker: record at least one clip before building');
    const cols = this.cols.length;
    if (this.frames.some(f => f.length !== cols * 16)) throw new Error('RigBaker: a part on a new node was added after a clip was recorded');
    const w = cols * 4, h = this.frames.length;
    const data = new Float32Array(w * h * 4);
    this.frames.forEach((row, f) => data.set(row, f * w * 4));
    const bones = new THREE.DataTexture(data, w, h, THREE.RGBAFormat, THREE.FloatType);
    bones.minFilter = bones.magFilter = THREE.NearestFilter;
    bones.generateMipmaps = false;
    bones.needsUpdate = true;
    const merged = mergeParts(this.parts);
    // A blocky model's vertex normals all equal its face normals: drop them and shade flat from screen-space
    // derivatives, so vertices at one position with one color and bone merge, more than halving the vertex count
    const flat = this.influences === 1 && facetNormals(merged);
    if (flat) merged.deleteAttribute('normal');
    const geometry = mergeVertices(merged, 1e-4);
    const lods = sortByLod(geometry);
    const bounds = new THREE.Box3();
    const pos = geometry.getAttribute('position'), ab = geometry.getAttribute('aBone'), aw = geometry.getAttribute('aWeight');
    const v = new THREE.Vector3(), u = new THREE.Vector3(), m = new THREE.Matrix4();
    for (let i = 0; i < pos.count; i++) {
      m.fromArray(this.frames[0], ab.getX(i) * 16);
      v.fromBufferAttribute(pos, i).applyMatrix4(m).multiplyScalar(aw.getX(i));
      if (aw.getY(i) > 0) {
        m.fromArray(this.frames[0], ab.getY(i) * 16);
        v.add(u.fromBufferAttribute(pos, i).applyMatrix4(m).multiplyScalar(aw.getY(i)));
      }
      bounds.expandByPoint(v);
    }
    return new BakedModel(geometry, bones, { ...this.clips }, this.influences, flat, bounds, lods);
  }
}

/** Concatenates non-indexed parts into one float geometry; a part without LOD_ATTRIBUTE is drawn at every level. */
function mergeParts(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const hasLod = parts.some(p => p.getAttribute(LOD_ATTRIBUTE));
  let maxLod = 0;
  for (const p of parts) {
    const a = p.getAttribute(LOD_ATTRIBUTE);
    if (a) for (let i = 0; i < a.count; i++) maxLod = Math.max(maxLod, Math.round(a.getX(i)));
  }
  const names = ['position', 'normal', 'color', 'aTeam', 'aBone', 'aWeight', ...(hasLod ? [LOD_ATTRIBUTE] : [])];
  const sizes: Record<string, number> = { position: 3, normal: 3, color: 3, aTeam: 1, aBone: 4, aWeight: 4, [LOD_ATTRIBUTE]: 1 };
  const total = parts.reduce((s, p) => s + p.getAttribute('position').count, 0);
  const out = new THREE.BufferGeometry();
  for (const name of names) {
    const size = sizes[name], arr = new Float32Array(total * size);
    let o = 0;
    for (const p of parts) {
      const a = p.getAttribute(name), count = p.getAttribute('position').count;
      for (let i = 0; i < count; i++) {
        for (let k = 0; k < size; k++) arr[o++] = a ? a.getComponent(i, k) : name === LOD_ATTRIBUTE ? maxLod : 0;
      }
    }
    out.setAttribute(name, new THREE.BufferAttribute(arr, size));
  }
  return out;
}

/**
 * Sorts an indexed geometry's triangles by level of detail (coarsest first), removes LOD_ATTRIBUTE and returns the
 * index count drawn at each level, full detail first. A triangle belongs to the lowest level among its vertices.
 * Without the attribute or an index it returns one level that draws everything.
 */
export function sortByLod(g: THREE.BufferGeometry): number[] {
  const lod = g.getAttribute(LOD_ATTRIBUTE), index = g.getIndex();
  const all = index ? index.count : g.getAttribute('position').count;
  if (!lod) return [all];
  g.deleteAttribute(LOD_ATTRIBUTE);
  if (!index) return [all];
  let levels = 1;
  for (let i = 0; i < lod.count; i++) levels = Math.max(levels, Math.round(lod.getX(i)) + 1);
  const tris: number[][] = Array.from({ length: levels }, () => []);
  for (let i = 0; i + 2 < index.count; i += 3) {
    const a = index.getX(i), b = index.getX(i + 1), c = index.getX(i + 2);
    const t = Math.max(0, Math.min(levels - 1, Math.round(Math.min(lod.getX(a), lod.getX(b), lod.getX(c)))));
    tris[t].push(a, b, c);
  }
  const order = tris.slice().reverse().flat();
  const arr = index.array.slice(0, order.length);
  arr.set(order);
  g.setIndex(new THREE.BufferAttribute(arr, 1));
  const lods: number[] = [];
  let sum = 0;
  for (let k = levels - 1; k >= 0; k--) {
    sum += tris[k].length;
    lods[k] = sum;
  }
  return lods;
}

/** Whether every non-degenerate triangle of a non-indexed geometry has all three vertex normals equal to its face normal. */
export function facetNormals(g: THREE.BufferGeometry): boolean {
  const pos = g.getAttribute('position'), nor = g.getAttribute('normal');
  if (!nor || g.getIndex()) return false;
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), n = new THREE.Vector3();
  for (let i = 0; i + 2 < pos.count; i += 3) {
    a.fromBufferAttribute(pos, i);
    b.fromBufferAttribute(pos, i + 1).sub(a);
    c.fromBufferAttribute(pos, i + 2).sub(a);
    b.cross(c);
    if (b.lengthSq() < 1e-16) continue;
    b.normalize();
    for (let k = 0; k < 3; k++) if (n.fromBufferAttribute(nor, i + k).dot(b) < 0.999) return false;
  }
  return true;
}
