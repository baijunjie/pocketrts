# Algorithms: deterministic simulation toolkit (@pocketrts/determinism)

`@pocketrts/determinism` gives a lockstep simulation the pieces that must behave identically on every peer: math that is bit-identical on every JavaScript engine, seeded randomness and noise, 32-bit state checksums, a compact binary codec for commands, and a source check that finds engine-dependent calls in simulation code. It is a public npm package (ES module, TypeScript types included) with no runtime dependencies and no DOM access. `@pocketrts/grid` builds on it (`docs/product/algorithms-grid.md`).

## Determinism model

- Every function gives bit-identical results for identical inputs on every engine. Only operations IEEE 754 requires to be correctly rounded (`+ − × ÷`, `Math.sqrt`, rounding), 32-bit integer operations and the float32 conversion are used.
- The package covers only what it provides. A simulation that uses it must still avoid wall-clock time and engine randomness, iterate in a deterministic order (arrays, `Map` / `Set` insertion order) and keep values that cross the wire representable on the wire (see "Binary codec").

## Versions and results

This section covers both `@pocketrts/determinism` and `@pocketrts/grid`.

- **Within one version**, every computed value is deterministic and bit-identical on every peer and engine: `dmath` results, `RNG` sequences, noise values, checksum digests, encoded bytes, flow-field directions, paths, formations, march trajectories and the rest. This is what lockstep relies on.
- **Between versions**, results may change. A release that fixes or improves an algorithm makes the new behaviour the default at once; no option or parameter brings back the results of an earlier version.
- **Every peer of a match runs the same version** of the packages, because peers on different versions diverge. A recording replays only with the version that produced it.
- **Before 1.0**, changes to the public API or intended behaviour require a minor release. A fix that restores intended behaviour ships as a patch even if results change. Other changes, including refactors and optimizations, require a minor release if they may change results and a patch otherwise.
- **Release notes** describe actual or possible result changes, including those in patches, so games know what to re-test after upgrading.

## Deterministic math (dmath)

`dmath` is a namespace with `sin`, `cos`, `tan`, `atan2`, `exp`, `log`, `pow` and `hypot` (two arguments), replacing the `Math` functions whose results differ between engines. They follow the fdlibm algorithms. Special values (NaN, ±Infinity, signed zeros) follow the ECMAScript rules of the `Math` function of the same name, including `pow(x, 0) = 1` for every `x` (NaN too) and `hypot(±Infinity, NaN) = Infinity`.

Accuracy relative to the engine's `Math` depends on the input range.

| Function | Bound |
|----------|-------|
| `sin`, `cos` | At most 1 ulp in samples up to 20,000 radians in magnitude. Beyond the argument reduction range of about 1.65 million radians (2²⁰·π/2), finite inputs can give results outside [−1, 1], including infinities or NaN. |
| `tan` | At most 2 ulp in samples from −4 to 4 radians. The same argument reduction limits apply as for `sin` and `cos`. |
| `atan2`, `exp`, `log` | 1 ulp |
| `pow` | integer exponent with \|y\| < 2³¹: relative error at most \|y\|·2⁻⁵²; otherwise at most (\|y·ln x\| + 1)·2⁻⁵². A negative base with a non-integer exponent gives NaN. |
| `hypot` | 2 ulp when the squared terms and their sum stay in the normal floating-point range. Squaring can overflow or underflow, so `hypot(1e155, 0)` gives Infinity and `hypot(1e-200, 0)` gives zero. |

The other `Math` functions a simulation needs (`max`, `min`, `abs`, `floor`, `ceil`, `round`, `sqrt`, `fround`, `imul`, `sign`, `trunc`) and the `Math` constants are already deterministic and have no `dmath` counterpart.

## Math fingerprint

`mathFingerprint()` returns 8 lowercase hex digits computed from `dmath` results over fixed samples. In the current version it is `d71ccbc0` on every engine; on the same version, any other value means that engine does not compute `dmath` bit-identically. The value changes whenever a release changes `dmath` results (see "Versions and results"), so compare it between devices running the same version instead of hard-coding it. It is meant for diagnostics pages that compare devices or browsers.

## Seeded randomness and noise

- `RNG(seed)` is mulberry32. Its state wraps modulo 2³² on every draw, including long runs. The seed is taken as an unsigned 32-bit integer, and 0 counts as 1 (seeds 0 and 1 give the same sequence). `next()` is uniform in [0, 1) and always a multiple of 2⁻³²; `range(a, b)` is uniform in [a, b); `int(a, b)` is a uniform integer in the closed range [a, b]; `pick(array)` returns a uniformly chosen element and requires a non-empty array.
- `hash2(x, y, seed)` hashes an integer lattice point and a seed into [0, 1); non-integer coordinates are truncated to 32-bit integers.
- `vnoise(x, y, seed)` is 2D value noise in [0, 1): `hash2` at the four lattice corners, blended with smoothstep weights.
- `fbm(x, y, seed, octaves)` is fractal value noise in [0, 1): `octaves` layers of `vnoise`, each at twice the frequency and half the amplitude of the previous, normalized by the total amplitude; layer `o` uses seed `seed + o × 101`. `octaves` must be a positive safe integer or `fbm` throws `RangeError`.
- `smooth(t)` is smoothstep: 0 for t ≤ 0, 1 for t ≥ 1, 3t² − 2t³ in between.

## State checksums

Checksums are 32-bit unsigned integers, suitable as the value a lockstep scheduler compares (for `@pocketrts/lockstep`, see `docs/product/netplay-lockstep.md` "Checksums and desync").

### Hasher

`Hasher` mixes 32-bit words with murmur3 (32-bit):

- `word(k)` mixes the low 32 bits of `k`.
- `num(x)` mixes the float64 bits of `x` as two words, low word first. `-0` and `0` hash differently; every NaN hashes as the same canonical word pair, whatever its bit pattern.
- `str(s)` mixes the length, then each UTF-16 code unit.
- `typed(array, n?)` mixes a tag that includes the element count, then the first `n` elements (all by default; `n` above the length counts as the length). Float32 elements hash by their bits (every NaN as one canonical word), 32-bit integer elements by their words, Float64 elements like `num`, 8- and 16-bit elements by value. Elements are never hashed as raw bytes, so the result does not depend on byte order. `typed` rejects a `DataView` with `TypeError`. BigInt typed arrays are unsupported.
- `digest()` returns the 32-bit unsigned checksum of everything mixed so far. It does not reset the state; mixing can continue.

### StateHasher

`StateHasher` (a `Hasher`) walks a state graph in iteration order.

`value(v)` hashes any value:

| Value | Hashed as |
|-------|-----------|
| number, string | `num`, `str` |
| boolean, `undefined`, `null` | a fixed tag word each |
| `bigint`, symbol | one shared tag word: every `bigint` hashes the same |
| function | nothing |
| typed array | `typed`, all elements |
| array | its length, then each element |
| `Map` | its size, then each key and value in insertion order |
| `Set` | its size, then each element in insertion order |
| any other object | the values of its `Object.keys`, in that order; property names and the key count are not hashed |

Nested property names are not hashed, so `{ a: 1 }` and `{ z: 1 }` collide: the checksum is meant for a state of fixed shape. Containers with the same contents in a different order hash differently.

Options (`StateHasherOptions`):

| Option | Default | Meaning |
|--------|---------|---------|
| `maxDepth` | 8 | Containers nested deeper than this are ignored (contribute nothing); this also stops cycles. |
| `skip(object)` | none | Objects for which it returns true are ignored, such as back-references to the root; also checked for the object passed to `value`. |
| `property(key, value, hasher)` | none | Custom hashing of a property of an object at any depth (for example a static definition hashed by name); returning true means handled, otherwise the value is hashed as usual. |

`fields(root, options?)` hashes the root state object: for each key in `Object.keys` order that is not omitted, the key name, then the value (at depth 0). Because root field names are hashed, adding a field to the state makes it count automatically. `FieldOptions`:

| Option | Meaning |
|--------|---------|
| `omit` | A set of names or a predicate: fields left out entirely (static data, render-only state, structures rebuilt every step). |
| `length(key, length)` | For a typed-array field, how many elements count (for fixed-capacity slot arrays, the slots in use). Default: all. |
| `property(key, value, hasher)` | Custom hashing of a root field after its name is hashed. Returning true means handled. This option overrides the constructor’s `property` hook for root fields only. If omitted, the constructor hook applies at the root too. |

## Binary codec

`ByteWriter` and `ByteReader` encode commands and other data exchanged between peers. Every engine produces the same bytes. Bad input throws a `RangeError`.

| Writer | Reader | Encoding |
|--------|--------|----------|
| `byte(v)` | `byte()` | The low 8 bits of `v`, one byte. |
| `uint(v)` | `uint()` | An integer in [0, 2³² − 1] as an LEB128 varint of 1 to 5 bytes. The writer throws for anything else; the reader throws for a varint longer than 5 bytes or above 2³² − 1. |
| `float(v)` | `float()` | `v` rounded to float32, 4 bytes little-endian. Every NaN is encoded as `0x7fc00000`. |
| `list(values, max)` | `list(max)` | The length as `uint`, then each element as `uint`. Both sides throw when the length exceeds `max`. If a list write fails, the writer retains only the bytes preceding the list. |
| `bytes(array)` | `bytes(n)` | Raw bytes without a length. The reader requires a nonnegative safe integer `n` and returns a view into its input. |

- `ByteWriter.done()` returns a copy of everything written so far.
- The reader throws when the data ends before a value is complete. It does not detect trailing bytes by itself: `end` tells whether every byte has been read.
- A float32 field carries a different value than the float64 the sender started with unless that value is exactly representable in float32. The sender must execute the decoded copy of its own command, so every peer runs the same value.

## Source check (findNondeterminism)

`findNondeterminism(source)` checks one source file for calls that make a simulation engine-dependent, meant to run in a test over every simulation source file. It returns every violation in line order as `{ line, rule, message, text }`: `line` is 1-based, `message` says what to use instead, `text` is the offending line trimmed. One line can break several rules.

| Rule | Reported |
|------|----------|
| `math` | `Math.sin`, `cos`, `tan`, `asin`, `acos`, `atan`, `atan2`, `sinh`, `cosh`, `tanh`, `asinh`, `acosh`, `atanh`, `exp`, `expm1`, `log`, `log1p`, `log2`, `log10`, `pow`, `hypot`, `cbrt` |
| `pow` | `**` with an exponent other than the literal `2` |
| `math-escape` | `Math` accessed with brackets, aliased, destructured or passed as a value |
| `random` | `Math.random`, `crypto.getRandomValues`, `crypto.randomUUID` |
| `clock` | `Date`, `performance.now`, `process.hrtime` |

Allowed: the other `Math` functions listed in "Deterministic math (dmath)", the `Math` constants, and `x ** 2`. The check ignores comments, quoted strings and the text of template literals, while checking expressions inside template interpolations, including nested ones. It preserves line numbers. The rules are heuristic and can miss calls or report false positives, particularly around regular expression literals.
