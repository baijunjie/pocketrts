import { isTypedArray } from './typed.js';

const arrays = [Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array,
  Int32Array, Uint32Array, Float32Array, Float64Array, BigInt64Array, BigUint64Array];
const special = [undefined, -0, NaN, Infinity, -Infinity];
type Atom = null | boolean | string | number | [number];
type Node = ['array' | 'set', Atom[]] | ['map' | 'object' | 'dict', [Atom, Atom][]] | ['bytes', number, number];

// Detect accidental corruption of the payload, including bytes with no structural constraints.
function checksum(data: Uint8Array): number {
  let h = 2166136261;
  for (let i = 4; i < data.length; i++) h = Math.imul(h ^ data[i], 16777619);
  return h >>> 0;
}

/** Same-build saves of plain data. Each typed view carries only its own bytes, in native byte order. */
export function packState(state: object): Uint8Array<ArrayBuffer> {
  if (!state || typeof state !== 'object') throw new TypeError('state must be an object');
  const ids = new Map<object, number>();
  const pending: object[] = [], nodes: Node[] = [], chunks: Uint8Array[] = [];
  function ref(value: unknown): Atom {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return value;
    if (value === undefined || typeof value === 'number') {
      if (Number.isFinite(value) && !Object.is(value, -0)) return value!;
      return [-1 - special.findIndex(x => Object.is(x, value))];
    }
    if (typeof value !== 'object') throw new TypeError('state contains an unsupported value');
    if (!ids.has(value)) {
      ids.set(value, pending.length);
      pending.push(value);
    }
    return [ids.get(value)!];
  }
  ref(state);
  // Iterative traversal also handles very long chains of orders and cyclic graphs.
  for (const value of pending) {
    if (isTypedArray(value)) {
      const type = arrays.findIndex(ctor => Object.getPrototypeOf(value) === ctor.prototype);
      if (type < 0) throw new TypeError('state contains an unsupported typed array');
      chunks.push(new Uint8Array(value.buffer, value.byteOffset, value.byteLength));
      nodes.push(['bytes', type, value.byteLength]);
    } else if (Array.isArray(value)) nodes.push(['array', Array.from(value, ref)]);
    else if (value instanceof Map) nodes.push(['map', Array.from(value, ([k, v]) => [ref(k), ref(v)])]);
    else if (value instanceof Set) nodes.push(['set', Array.from(value, ref)]);
    else {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) throw new TypeError('state requires plain records');
      nodes.push([proto === null ? 'dict' : 'object', Object.entries(value).map(([k, v]) => [k, ref(v)])]);
    }
  }
  const header = new TextEncoder().encode(JSON.stringify(nodes));
  let at = 8 + header.length;
  const data = new Uint8Array(at + chunks.reduce((sum, chunk) => sum + chunk.length, 0));
  const view = new DataView(data.buffer);
  view.setUint32(4, header.length);
  data.set(header, 8);
  for (const chunk of chunks) {
    data.set(chunk, at);
    at += chunk.length;
  }
  view.setUint32(0, checksum(data));
  return data;
}

function invalid(): never {
  throw new TypeError('data must be a complete same-build state save');
}

/** Validate the container and references. The game must still validate its schema and simulation checksum. */
export function unpackState(data: Uint8Array): unknown {
  if (!(data instanceof Uint8Array) || data.length < 8) invalid();
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  let at = 8 + view.getUint32(4);
  if (at > data.length || checksum(data) !== view.getUint32(0)) invalid();
  let nodes: unknown;
  try {
    nodes = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(data.subarray(8, at)));
  } catch { invalid(); }
  if (!Array.isArray(nodes) || !nodes.length) invalid();
  const values: unknown[] = nodes.map(node => {
    if (!Array.isArray(node)) invalid();
    const [kind, entries, size] = node;
    if (kind === 'bytes') {
      if (node.length !== 3 || !Number.isInteger(entries) || !arrays[entries] ||
          !Number.isSafeInteger(size) || size < 0 || at + size > data.length || size % arrays[entries].BYTES_PER_ELEMENT) invalid();
      const bytes = new Uint8Array(data.subarray(at, at + size));
      at += size;
      return new arrays[entries](bytes.buffer);
    }
    if (node.length !== 2 || !Array.isArray(entries)) invalid();
    switch (kind) {
      case 'array': return [];
      case 'map': return new Map();
      case 'set': return new Set();
      case 'object': return {};
      case 'dict': return Object.create(null);
      default: invalid();
    }
  });
  if (at !== data.length) invalid();
  function read(atom: unknown): unknown {
    if (atom === null || typeof atom === 'boolean' || typeof atom === 'string' || Number.isFinite(atom)) return atom;
    if (!Array.isArray(atom) || atom.length !== 1 || !Number.isInteger(atom[0])) invalid();
    const id = atom[0];
    if (id < -special.length || id >= values.length) invalid();
    return id < 0 ? special[-1 - id] : values[id];
  }
  nodes.forEach(([kind, entries], i) => {
    if (kind === 'bytes') return;
    const target = values[i];
    for (const item of entries) {
      if (Array.isArray(target)) target.push(read(item));
      else if (target instanceof Set) {
        const value = read(item);
        if (target.has(value)) invalid();
        target.add(value);
      } else {
        if (!Array.isArray(item) || item.length !== 2) invalid();
        const key = read(item[0]), value = read(item[1]);
        if (target instanceof Map) {
          if (target.has(key)) invalid();
          target.set(key, value);
        } else {
          if (typeof key !== 'string' || Object.hasOwn(target as object, key)) invalid();
          Object.defineProperty(target, key, { value, writable: true, enumerable: true, configurable: true });
        }
      }
    }
  });
  return values[0];
}
