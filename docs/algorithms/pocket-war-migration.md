# Pocket War migration to the algorithm packages

How Pocket War's simulation maps onto `@pocketrts/determinism` and `@pocketrts/grid`: which file or function becomes which export, what stays in the game, the glue the game writes, and how the mapping was checked. Paths without a package prefix are Pocket War's (`src/sim/…`, `tests/…`). The packages' own interfaces are in their READMEs ([determinism](../../packages/determinism/README.md), [grid](../../packages/grid/README.md)).

## What moved and what did not

Moved: code that knows nothing about Pocket War's rules — deterministic math, randomness and noise, state hashing, the binary codec, the determinism source check, and grid algorithms (flow fields, bounded A*, line reach, nearest free cell, distance field, bucket grid, disc stamping, polygons, 8-connected wall chains, line formation).

Stays in the game: everything that encodes rules or content — terrain and building passability (walls you can stand on, gates, breachable buildings, the margin cost next to obstacles), unit behaviour (march columns, melee detours, separation and charges, targeting), combat, economy, sites, morale, AI, the map generation steps (including road building, whose A* weights and tie-breaking shape the generated maps), the command kinds, and `World` itself. The march, detour and separation systems were judged too entangled with `World` fields and rule values to extract now; they can follow when a second game needs them.

## File-by-file mapping

| Pocket War | Package export | Stays in the game |
|---|---|---|
| `src/sim/dmath.ts` | `dmath` (same algorithms line for line) | A re-export shim if imports should not change: `export const { sin, cos, tan, atan2, exp, log, pow, hypot } = dmath`. |
| `src/sim/rng.ts` | `RNG`, `hash2`, `vnoise`, `fbm` | — |
| `src/sim/ease.ts` | `smooth` | — |
| `src/dev/checksumRun.ts` `mathFingerprint` | `mathFingerprint` (same value, `d71ccbc0`) | `hex`, `sequenceDigest`, the sample formatting and the checksum run itself. |
| `src/sim/checksum.ts` `Hasher` / `StateWalker` | `Hasher`, `StateHasher` | The `SKIP` and slot-field sets, `checksumWorld`, hashing of flow fields by identity and version and of `Nav` (`version`, `computed`, `bld`, `inner`, `fields`), the `armed` list. See "Checksum glue". |
| `src/sim/commands.ts` `Writer` / `Reader` | `ByteWriter`, `ByteReader` | Command kinds, `writeBody` / `readBody` (including the "unknown command kind" error), versioning, splitting and merging. Error texts of the codec change to English; behaviour does not. |
| `tests/sim/determinismGuard.test.ts` `BANNED` / `stripCode` / `findViolations` | `findNondeterminism` (same rules; `why` becomes `message`, plus a `rule` code) | The test that walks `src/sim` and the test cases, or drop the cases already covered by the package's tests. |
| `src/sim/nav.ts` flow-field core (`Field`, jobs, heap, `getField` / `getBuildingField` caching, `finish`, `maintain`) | `FlowFields`, `FlowField`, `FlowLayer` | `Nav` keeps `base`, the obstacle margin cost, `setTerrain` / `setCell` (deck, gates, climb, breach), `refresh`, `inner`, `cost` / `block` / `deck` per team, and builds one layer per team. See "Nav glue". |
| `Nav.canStepDiag` corner part | `cornerFree` | The deck check (all four cells on the same level). |
| `Nav.nearestFree` | `nearestCell` | The acceptance predicate (not blocked, not a deck, plus the caller's `accept`). |
| `DIRX`, `DIRY`, `DIR_HERE`, `DIR_NONE` (in `nav.ts`) | Same names | — |
| `src/sim/systems/around.ts` A* in `findAround` | `LocalPathfinder` (one module-level instance with `maxNodes` 1200) | Waypoint choice with `World.lineBlocked`, `planWay`, `keepWay`, `chaseWay`, the `WAY_*` modes. |
| `World.lineReach` | `lineReach(ax, ay, bx, by, TILE, map.w, stuck)` | The `stuck` closure (blocked cell, or a deck change that is not a step down to the inner side). |
| `src/sim/mapContext.ts` `distanceField` | `chamferDistance` | — |
| `src/sim/systems/grid.ts` fine-cell sort | `BucketGrid` | Coarse per-side presence counts (`pres`, `presAll`). |
| `src/sim/systems/vision.ts` `stamp` | `stampDisc` | Radii from unit definitions, night and torch rules, buildings' sight, `seen` bits; `sideNear` may use `BucketGrid.forEachNear`. |
| `src/sim/siteArea.ts` `inPolygon`, `polygonDist` | Same names | Site outlines, `siteContains`, `siteGap`, `fightState`. |
| `src/sim/walls.ts` `stepCells`, `ringChain`, `wallLinks`, `wallOutSides` | `stepCells`, `ringChain`, `chainLinks`, `chainOutSides` | `wallRing` (gate placement, outlines) and its types; a shim exporting `wallLinks` / `wallOutSides` under the old names, if callers should not change. |
| `src/sim/systems/formation.ts` `formation` | `lineFormation` | Picking each member's `row` / `radius` / `speed` from its unit definition and its position from `World`. |

## Glue the game writes

### Nav glue

`Nav` keeps its per-team arrays and builds a layer per team; flow-field work is delegated. The same layer object serves `LocalPathfinder` (it needs `block` as well):

```ts
type NavLayer = FlowLayer & LocalStepRules;

private layer(t: number): NavLayer {
  const blk = this.block[t], dk = this.deck[t], inner = this.inner, w = this.w;
  return {
    cost: this.cost[t],
    block: blk,
    canStep: (a, b) => dk[a] === dk[b] || (dk[a] === 1 && inner[b] === 1),
    canStepDiag: (a, b) => {
      if (!cornerFree(blk, w, a, b)) return false;
      const dx = (b % w) - (a % w), k = dk[a];
      return dk[b] === k && dk[a + dx] === k && dk[b - dx] === k;
    },
  };
}
// constructor: this.layers = teams.map(t => this.layer(t)); this.flow = new FlowFields(w, h, this.layers);
getField(team, cell, tick) { return this.flow.get(this.side[team] * 1048576 + cell, team, tick, () => Int32Array.of(cell)); }
// getBuildingField: key side * 1048576 + 524288 + id, seeds = the footprint cells, top-left first
// refresh(b): … then this.flow.invalidate();
```

- The cache keys stay the game's, so allied teams keep sharing fields. `Field.team` becomes `FlowField.layer`; the game passes the team, so the value is the same.
- `version`, `fields` and `computed` become accessors over `flow`. `version` needs a setter too, because `World` and a checksum test raise `nav.version` directly.
- `cost[t]` must keep the outermost ring at 0 (`setTerrain` already does).

### Checksum glue

- The `World` root goes through `StateHasher.fields(w, { omit: SKIP, length, property })`: `length` applies the unit, unit-pair and projectile slot counts; `property` hashes `aura` (an array of slot arrays) with the unit slot count.
- Nested objects: the constructor's `property` hashes `def` by its key and `field` by identity and version (the same words as before, with `f.layer` in place of `f.team`); `skip: v => v === w` ignores commanders' references back to the world.
- `nav`, the per-unit fields and `armed` are hashed after the root fields, as before.
- If `World` gains a `bucket: BucketGrid` field, add it to `SKIP` (it is rebuilt every step, like `cellStart` / `items`).

### Grid and vision glue

`World` can own a `BucketGrid(gw, gh, GRID, MAX_UNITS)` and alias `cellStart`, `cellCur` and `items` to its `start`, `count` and `items`, so every reader of those arrays stays unchanged; `buildGrid` calls `bucket.build(n, x, y, alive)` and then counts coarse presence in its own loop.

## Behaviour changes

None in the simulation. The codec's error messages are English, and the determinism check reports a `rule` code alongside the message. `wallLinks` / `wallOutSides` are renamed in the package; a shim keeps the old names.

## Building from workspace sources

Published packages resolve to `dist/` as usual. Consuming them from a pocketrts checkout's sources (before publishing, or to try a change) needs the `@pocketrts/source` export condition, or aliases to the packages' `src/index.ts`, in every tool that resolves modules: Vite / Vitest `resolve.conditions` or `resolve.alias`, TypeScript `paths` or `customConditions`, and esbuild `conditions` or `alias` (esbuild does not read `customConditions` from `tsconfig`). Pocket War's performance test and measurement runner bundle with esbuild, so they need it too.

## How the mapping was checked

A copy of Pocket War (the repository itself untouched) was rewired as above, using the package sources:

- Type checking passed.
- The full Vitest suite: 130 files, 3764 passed and 8 skipped, the same set of test names as the unmodified copy.
- `tools/checksum.ts` printed byte-identical output before and after, with the default match (fingerprint `d71ccbc0`, 301 checksums, digest `6fe160c4`) and with `--n 4 --seed 7 --secs 120` (121 checksums, digest `278581d7`).
- The 3000-unit battle benchmark, bundled and run alternately 8 times each: median 2.756 ms before and after.

The packages' own tests carry the ported tests: `dmath` (error bounds, special values, the fingerprint, no use of engine `Math`), the determinism check, the diagonal-step rule and flow fields that never cut corners or break layer rules, line formation, wall chains; plus fixed-value tests (RNG sequence and noise values identical to Pocket War's, a flow-field hash) for cross-run consistency. In the determinism demo (`apps/determinism-demo`), driven by Playwright in Chromium, WebKit and Firefox, all three showed the same fingerprint and the same checksum sequence for the same seed.

## Doing the migration

1. Add `@pocketrts/determinism` and `@pocketrts/grid` (published versions, or the workspace sources as above).
2. Replace the modules in the order of the table: determinism first (math, randomness, codec, checksum, guard), then grid.
3. After each step, run the test suite and `tools/checksum.ts`: the checksum sequence must not change, since nothing in the simulation should.

Note: Pocket War's `dmath.ts` header says integer exponents use square-and-multiply up to |y| ≤ 1024; the code (and the package) does so below 2³¹. The package's header is the accurate one.
