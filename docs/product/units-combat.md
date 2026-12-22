# Targeting, attack timing and projectiles

`@pocketrts/units/combat` works with two-dimensional world positions, stable numeric target ids and simulation ticks. It needs no other package at runtime. The game supplies candidates, visibility, allegiance, aim and firing rules. It owns vehicle and turret motion, damage, armour, ammunition and supply.

## Range, arcs and hits

`inReach(from, to, reach, gap?)` includes both range boundaries. The minimum defaults to zero. Range uses centre distance unless the caller supplies a signed surface gap, clamped to zero on overlap. An arc always uses the direction between centres.

- Omitting `arc` allows all directions. Otherwise supply a nonzero `facing` vector and the cosine of the half angle in [−1, 1]. Invalid facing length or cosine fails the test. With a valid arc, coincident centres pass the direction test. Cosine −1 allows every direction. For cosine 1 the target must be forward and collinear within rounding tolerance. The dot product must be positive and the magnitude of the 2D cross product must be at most `4 × Number.EPSILON` times the product of the vector lengths.
- `acquireTarget(from, candidates, reach, query?)` applies `allow(target)` if supplied, then checks reach using the optional `gap(target)`. The lowest finite `score(target, distance)` wins, defaulting to the range distance. Ties favour the lower id. Use a unique, stable id per target. No match returns `undefined`.
- `areaHits(center, candidates, radius, query?)` uses the same filter and distance rules, including the radius boundary. It returns `{ target, distance }` entries in ascending id order, retaining the first qualifying entry per id. Collect hits before applying their consequences.

## Attack and deployment clocks

Call each step once per simulation tick. Both mutate game-owned state. Durations must be nonnegative safe integers or the step throws `RangeError`.

`stepAttack(clock, target, timing)` returns `true` only on the firing tick. Start with `target` set to `null` and `remaining` and `cooldown` at zero. Windup of N ticks started at t fires at t + N, including immediate fire for zero. Changing targets restarts windup and passing `null` cancels it. Cooldown survives both. After firing at t with cooldown M, the next windup can start at t + max(1, M).

`stepDeployment(state, request, deployTicks, packTicks)` advances the current transition before considering a request. It returns the resulting `phase`. The stable phases are `packed` and `deployed`, with `deploying` and `packing` in between. A zero duration completes immediately. A request made during an unfinished transition is discarded. Repeat it on the completion tick to reverse immediately. A `null` request only advances time.

## Aim and flight

- `intercept(from, target, velocity, speed)` assumes constant target velocity and projectile speed in world units per tick. It returns the earliest nonnegative `{ x, y, ticks }` intercept, including zero ticks for coincident positions, or `undefined` if unreachable. Speed must be finite and positive.
- `scatter(center, radius, draw)` samples a uniform disc given independent uniform draws in [0, 1). Use a seeded stream for lockstep. A zero radius returns the centre without drawing. Radius must be finite and nonnegative. Failure to obtain a point in the disc after 64 pairs throws `RangeError`.
- `sampleFlight(flight, elapsedTicks)` interpolates between fixed endpoints with parabolic height peaking at `lift` world units halfway through the flight (default zero). Duration and elapsed ticks may be fractional and must be finite and nonnegative. At or beyond arrival, including zero duration, the result has the exact endpoint, zero height and `arrived: true`. Resolve the impact once and retire the flight.

Invalid speed, radius or flight times throw `RangeError`.
