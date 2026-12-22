# @pocketrts/determinism

Deterministic building blocks for lockstep games: math that gives bit-identical results on every JavaScript engine, seeded randomness and noise, 32-bit state checksums, a compact binary codec for commands, and a source check that keeps engine-dependent calls out of simulation code. No runtime dependencies, no DOM.

Try it: [`apps/determinism-demo`](../../apps/determinism-demo) (`pnpm --filter @pocketrts/determinism-demo dev`).

## Install

```sh
pnpm add @pocketrts/determinism
```

ES module, TypeScript types included.

## Why

A lockstep game sends only commands; each peer runs the simulation itself, and the worlds must stay bit-identical. Floating-point arithmetic is deterministic (IEEE 754 fixes `+ − × ÷` and `Math.sqrt`), but `Math.sin`, `Math.exp`, `Math.pow` and the like are not: engines may differ in the last bit, and the difference grows until checksums disagree. So a simulation uses:

- `dmath` instead of the engine-dependent `Math` functions;
- `RNG` instead of `Math.random`, seeded from the match setup;
- step counts instead of clocks;
- deterministic iteration order (arrays, `Map` / `Set` insertion order), float32 values that survive the wire unchanged.

## Interface

| Export | Role |
|--------|------|
| `dmath` | `sin`, `cos`, `tan`, `atan2`, `exp`, `log`, `pow`, `hypot`: fdlibm algorithms using only exactly-rounded operations. Sampled errors against Node’s `Math` are at most 1 ulp for `sin`, `cos`, `atan2`, `exp` and `log`, and 2 ulp for `tan` and `hypot` (see Notes). For `pow`, the relative bound is \|y\|·2⁻⁵² for integer exponents with \|y\| < 2³¹ and (\|y·ln x\| + 1)·2⁻⁵² otherwise. Special values follow ECMAScript. |
| `mathFingerprint()` | 8 hex digits over fixed `dmath` samples; `d71ccbc0` in this version on every engine. The value changes when a release changes `dmath` results, so compare it between devices running the same version rather than hard-coding it. Show it on a diagnostics page to compare devices. |
| `RNG` | mulberry32: `next()` in [0, 1), `range(a, b)`, `int(a, b)` (inclusive), `pick(array)`. |
| `hash2(x, y, seed)`, `vnoise(x, y, seed)`, `fbm(x, y, seed, octaves)` | Lattice hash, value noise and fractal noise, all in [0, 1). Use a positive safe integer for `octaves`. |
| `smooth(t)` | Smoothstep clamped to [0, 1]. |
| `Hasher` | murmur3 word mixer: `word`, `num` (float64 bits; every NaN hashes the same), `str`, `typed(array, n?)`, `digest()` (32-bit unsigned). |
| `StateHasher`, `StateHasherOptions`, `FieldOptions` | Walks a state graph (arrays, typed arrays, `Map`, `Set`, plain objects) in iteration order. `fields(root, { omit, length, property })` hashes the root's fields with their names; `value(v)` anything else. Options: `maxDepth`, `skip` (back-references), `property` (custom hashing of a property, such as a static definition by name). |
| `ByteWriter`, `ByteReader` | `byte`, `uint` (LEB128 varint up to 2³² − 1), `float` (little-endian float32), `list(values, max)`, `bytes`; the reader has `end`. Bad input throws `RangeError`. |
| `findNondeterminism(source)`, `Nondeterminism`, `NondeterminismRule` | Check source lines, including template expressions, for engine-dependent `Math` functions, `**` with an exponent other than literal 2, aliasing or passing `Math` around, `Math.random`, `crypto.getRandomValues`, `crypto.randomUUID`, `Date`, `performance.now` and `process.hrtime`. Returns `{ line, rule, message, text }[]`. |

### Environment (`@pocketrts/determinism/environment`)

| Export | Role |
|--------|------|
| `daylight`, `LightKey` | Sample a repeating light curve defined by the game at any simulation tick. |
| `weather`, `WeatherSample` | Reconstruct seeded weather and the blend between successive conditions directly from a tick. |

## Usage

Checksum a world for lockstep (for example as the value passed to `Lockstep.checksum` of `@pocketrts/lockstep`):

```ts
import { StateHasher } from '@pocketrts/determinism';

const STATIC = new Set(['map', 'defs', 'events']);          // never changes, or only for the UI
const UNIT_SLOTS = new Set(['x', 'y', 'hp', 'team']);         // fixed-capacity arrays: count the slots in use

function checksum(world: World): number {
  const h = new StateHasher({ skip: v => v === world });     // ignore back-references to the world
  h.fields(world, {
    omit: STATIC,
    length: (key, len) => (UNIT_SLOTS.has(key) ? Math.min(len, world.unitCount) : len),
  });
  return h.digest();
}
```

Encode a command, and run the decoded copy locally too, so the sender executes the same float32 coordinates as everyone else:

```ts
import { ByteReader, ByteWriter } from '@pocketrts/determinism';

function encodeMove(m: { units: number[]; x: number; y: number }): Uint8Array {
  const w = new ByteWriter();
  w.list(m.units, 4096);
  w.float(m.x);
  w.float(m.y);
  return w.done();
}

function decodeMove(bytes: Uint8Array) {
  const r = new ByteReader(bytes);
  const m = { units: r.list(4096), x: r.float(), y: r.float() };
  if (!r.end) throw new RangeError('trailing bytes');
  return m;
}
```

Guard the simulation sources in a test:

```ts
import { readdirSync, readFileSync } from 'node:fs';
import { findNondeterminism } from '@pocketrts/determinism';

it('simulation code is deterministic', () => {
  const bad = readdirSync('src/sim', { recursive: true, encoding: 'utf8' })
    .filter(f => f.endsWith('.ts'))
    .flatMap(f => findNondeterminism(readFileSync(`src/sim/${f}`, 'utf8')).map(v => `${f}:${v.line} ${v.message}: ${v.text}`));
  expect(bad).toEqual([]);
});
```

## Notes

- Results are bit-identical on every peer and engine within one version, but may change between versions: an improvement becomes the default with no way back to earlier results. Every peer of a match must run the same version, and a recording replays only with the version that produced it.
- The accuracy samples cover angles up to 20,000 radians in magnitude for `sin` and `cos`, and 4 radians for `tan`. Beyond about 1.65 million radians in magnitude, argument reduction loses accuracy. Even finite inputs can give `sin` or `cos` outside [−1, 1], including infinities or NaN.
- `hypot` squares its inputs directly. Squaring can overflow or underflow, so `hypot(1e155, 0)` gives Infinity and `hypot(1e-200, 0)` gives zero.
- `StateHasher` hashes nested property values but not their names, so `{ a: 1 }` and `{ z: 1 }` collide; it is meant for a fixed state shape, where it never matters. Root fields passed to `fields` are hashed with their names.
- `bigint` values all hash to the same word, and `BigInt64Array` / `BigUint64Array` are not supported (`typed` throws); keep simulation state in numbers.
- Float64 words are hashed in little-endian order: the same on every platform browsers run on.
- `findNondeterminism` is regular expressions over source with comments and strings blanked, not a parser: it errs on the side of reporting.
