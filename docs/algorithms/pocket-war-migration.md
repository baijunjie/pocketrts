# Pocket War migration to the algorithm packages

How Pocket War's simulation maps onto `@pocketrts/determinism` and `@pocketrts/grid`: which file or function becomes which export, what stays in the game, the glue the game writes, and how the mapping was checked. Paths without a package prefix are Pocket War's (`src/sim/…`, `tests/…`). The packages' own interfaces are in their READMEs ([determinism](../../packages/determinism/README.md), [grid](../../packages/grid/README.md)).

## What moved and what did not

Moved: code that knows nothing about Pocket War's rules — deterministic math, randomness and noise, state hashing, the binary codec, the determinism source check, grid algorithms (flow fields, bounded A*, line reach, nearest free cell, distance field, bucket grid, disc stamping, polygons, 8-connected wall chains, line formation), and since `@pocketrts/grid` 0.2.0 the march system (the elastic column: probe, trail, narrow places, folding ranks, pace, tally, what each member does).

Stays in the game: everything that encodes rules or content — terrain and building passability (walls you can stand on, gates, breachable buildings, the margin cost next to obstacles), unit behaviour apart from marching (melee detours, separation and charges, targeting), combat, economy, sites, morale, AI, the map generation steps (including road building, whose A* weights and tie-breaking shape the generated maps), the command kinds, and `World` itself. The detour and separation systems were judged too entangled with `World` fields and rule values to extract now; they can follow when a second game needs them. Of the march, the game keeps what is its own: when a group marches at all (`RULES.march.maxSpread`), the members' spots at the goal, and giving up near the goal (`giveUpNear`, `giveUpAfter`), all in `orders.ts` and `units.ts`.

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
| `src/sim/systems/marchChoke.ts` | Inside the march system (not exported) | Nothing: the file goes. |
| `src/sim/systems/marchTrail.ts` | Inside the march system; `trailAt` / `TP` are exported as `marchTrailAt` / `MARCH_POINT` | `TRAIL` (numbers per trail point), only because tests read the trail buffer. |
| `src/sim/systems/marchSlots.ts` `marchSlot`, `marchFollow`, `marchRelease`, `SLOT`, `FOLLOW`, `FOLLOW_*` | `marchSlot`, `marchFollow`, `marchRelease`, `MARCH_SLOT`, `MARCH_FOLLOW`, `FOLLOW_*` | Shims with the old signatures (`w`, `g` instead of ground and rules), and `standable`. |
| `src/sim/systems/march.ts` `createMarch`, `rerouteMarch`, `updateMarches`, `March` | `createMarch`, `rerouteMarch`, `updateMarches`, `March` | Shims with the old signatures; the ground per team, the member view and the rule values. See "March glue". |
| The march block of `src/sim/systems/units.ts` (follow the place, wait, find a way, leave) | `steerMember`, `STEER`, `STEER_*` | Applying the answer to the unit: `grp`, `apart`, `spd`, `wx` / `wy`, `inFormation`, `pushOn`. |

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

### March glue

The march system sees the game through three things the game builds once per world:

- **Rules.** In grid 0.4, use `marchRules(TILE / 32, { holdEngaged: RULES.march.holdFight, opposedLinger: RULES.combat.linger })`. The game owns attack-move policy. The scale converts the library's distance defaults to game units.
- **A ground per team** (the march's `layer` is the team):

```ts
const ground: MarchGround = {
  w: w.map.w, h: w.map.h, cellSize: TILE,
  get tick() { return w.tickCount; },
  cellAt: (x, y) => w.cellAt(x, y),
  solid: c => w.nav.block[tm][c] !== 0 || w.nav.deck[tm][c] !== 0,
  blocked: c => w.nav.block[tm][c] > 0,
  canStep: (a, b) => w.nav.canStep(tm, a, b),
  barred: c => w.nav.bld[c] >= 0,
  nearestFree: (c, r) => w.nav.nearestFree(tm, c, r),
  lineBlocked: (ax, ay, bx, by) => w.lineBlocked(ax, ay, bx, by, tm),
  lineReach: (ax, ay, bx, by) => w.lineReach(ax, ay, bx, by, tm),
  standable: (x, y) => standable(w, tm, x, y),
  field: c => w.nav.getField(tm, c, w.tickCount),
  finish: f => w.nav.finish(f),
  speedAt: c => TERRAIN_SPEED[w.map.terrain[c]],
  get speedScale() { return weatherSpeedMul(w.env); },
  headingScale: (hx, hy) => windSpeedMul(w.env, hx, hy),
};
```

  `blocked` uses `> 0`, not `!== 0`: the probe may ask about a cell index outside the arrays, where the original `blk[nc]` was falsy.
- **The members**: `march: i => w.grp[i]`, `leave: i => { w.grp[i] = -1; }`, positions, `marchRow` / `marchCol` / `offL`, `apart: i => w.apart[i] !== 0`, and `state`: `MEMBER_OUT` for `S_ROUT`, `MEMBER_ENGAGED` when `target !== NONE` (plus `MEMBER_OPPOSED` when the target is a unit that is not routed), `MEMBER_FREE` for `S_COMBAT`.

`createMarch(w, team, …)`, `rerouteMarch(w, g, …)` and `updateMarches(w)` become one-line shims (`updateMarches(w.marches, tm => ground(w, tm), members(w), MARCH_RULES, DT, w.tickCount)`). In `units.ts` the march block becomes one `steerMember(ground, g, MARCH_RULES, row, col, offL, ux, uy, destX, destY, spd, run, inCombat)` call: `STEER_LEAVE` clears `grp`, `STEER_PUSH` sets `pushOn`, `STEER_APART` takes `STEER.speed` as `spd`, `STEER_KEEP` sets `inFormation` and, when `STEER.set`, takes `STEER.vx` / `STEER.vy`; `STEER.apart` sets `w.apart[i]`.

Fields of `March` were renamed to say nothing about the game: `team` → `layer`, `amove` → `hold`, `fight` / `alert` → `engaged` / `free`, `cFight` / `cAlert` / `cFoe` → `cEngaged` / `cFree` / `cOpposed`, `battleT` → `opposedT`, `pBlk` → `pBarred`. Code and tests that name them change with them (`orders.ts`, two test files). Those field renames preserved the original extraction checksums: it hashes a march's properties by order and value, and the march system creates them in the same order as before (a test in the package pins that order). The snapshot code lists a march's properties by name on both ends, so hosts and clients must run the same build, as they already must.

### Grid and vision glue

`World` can own a `BucketGrid(gw, gh, GRID, MAX_UNITS)` and alias `cellStart`, `cellCur` and `items` to its `start`, `count` and `items`, so every reader of those arrays stays unchanged; `buildGrid` calls `bucket.build(n, x, y, alive)` and then counts coarse presence in its own loop.

## Behaviour changes

The original package extraction preserved simulation results. The codec's error messages are English, and the determinism check reports a `rule` code alongside the message. `wallLinks` / `wallOutSides` are renamed in the package; a shim keeps the old names. The march system costs one indirection per ground query: the 3000-unit battle benchmark's per-frame median went from about 2.92 ms to 3.03 ms in quiet runs.

### Upgrading the march from grid 0.3 to 0.4

1. Pin `@pocketrts/grid` to 0.4.0 when released, or install the locally packed tarball to test it first. Update the game build identifier and use the same simulation build on every peer. Replay 0.3 recordings with their original build.
2. Start with the scaled rules in “March glue”. Remove `flank`, `faceRoute`, `wheel`, `lookClear`, `waitAhead` and `apartTrail` from typed overrides and stop forwarding the old rules object. Drop copied `lookMin`, `axisFrom` and `axisFull` values to inherit the new defaults (ten cells, 0.5 and 0.3). Keep intentional game overrides, for example engagement thresholds. Distance overrides are already in world units.
3. A member ahead of its reachable place now walks back to it. A member cut off from its rank takes its own route at full speed. Games using combat push can set a finite `pushAhead` in world units (14 in Pocket War's original scale) to keep advancing while opposed. The default, Infinity, matches the validated Demo configuration. Ground queries, member flags and steering result codes keep their interfaces.
4. Replace tests that select a retired algorithm or expect units to stand still. Check the actual rear ranks after a reversal, repeat the same orders and seed to establish the new replay checksums, and measure frame time before shipping.

## Building from workspace sources

Published packages resolve to `dist/` as usual. Consuming them from a pocketrts checkout's sources (before publishing, or to try a change) needs the `@pocketrts/source` export condition, or aliases to the packages' `src/index.ts`, in every tool that resolves modules: Vite / Vitest `resolve.conditions` or `resolve.alias`, TypeScript `paths` or `customConditions`, and esbuild `conditions` or `alias` (esbuild does not read `customConditions` from `tsconfig`). Pocket War's performance test and measurement runner bundle with esbuild, so they need it too.

## How the mapping was checked

A copy of Pocket War (the repository itself untouched) was rewired as above, using the package sources:

- Type checking passed.
- The full Vitest suite: 130 files, 3764 passed and 8 skipped, the same set of test names as the unmodified copy.
- `tools/checksum.ts` printed byte-identical output before and after, with the default match (fingerprint `d71ccbc0`, 301 checksums, digest `6fe160c4`) and with `--n 4 --seed 7 --secs 120` (121 checksums, digest `278581d7`).
- The 3000-unit battle benchmark, bundled and run alternately 8 times each: median 2.756 ms before and after.

The march system (0.2.0) was checked the same way, with the package built and installed into the copy's `node_modules` and no configuration changed: type checking passed; `tools/checksum.ts` printed byte-identical output for the default match (301 checksums, digest `6fe160c4`) and for `--n 4 --seed 7 --secs 120` (121 checksums, digest `278581d7`); the Vitest suite gave the same 3830 test names and statuses (3822 passed, 8 skipped) as the unmodified copy, with the tests changed only where they name renamed fields.

The grid 0.4 upgrade was checked separately against grid 0.3 with the explicit Demo settings. A Pocket War copy using the packed 0.4 library, the scaled defaults and the two engagement settings passed type checking and all 27 order tests, including the rear-rank reversal. The four-player seed-7 match over 120 seconds produced the same 121 checksums as the explicit profile (digest `10291b22`). In the 3,044-unit battle, the median frame times across three alternating runs were 3.39 ms for Pocket War with the original 0.3 defaults, 3.66 ms for the explicit profile, and 3.66 ms for the new defaults.

The packages' own tests carry the ported tests: `dmath` (error bounds, special values, the fingerprint, no use of engine `Math`), the determinism check, the diagonal-step rule and flow fields that never cut corners or break layer rules, line formation, wall chains; plus fixed-value tests (RNG sequence and noise values identical to Pocket War's, a flow-field hash) for cross-run consistency. In the determinism demo (`apps/determinism-demo`), driven by Playwright in Chromium, WebKit and Firefox, all three showed the same fingerprint and the same checksum sequence for the same seed.

## Doing the migration

1. Add `@pocketrts/determinism` and `@pocketrts/grid` (published versions, or the workspace sources as above).
2. Replace the modules in the order of the table: determinism first (math, randomness, codec, checksum, guard), then grid.
3. For an extraction that preserves results, run the test suite and compare the output of `tools/checksum.ts` after each step. For the grid 0.4 march, use the version-specific upgrade checks above.

Note: Pocket War's `dmath.ts` header says integer exponents use square-and-multiply up to |y| ≤ 1024; the code (and the package) does so below 2³¹. The package's header is the accurate one.
