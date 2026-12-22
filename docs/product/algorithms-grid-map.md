# Seeded map generation

`@pocketrts/grid` accepts `{ w, h }` in cells. Dimensions must be positive integers with at most 2,147,483,647 cells. Cell indices are row-major and must lie inside the map. Invalid dimensions, indices or parameter ranges below throw `RangeError`. Seeded results repeat for identical seeds, arguments and callback behaviour on the same version.

## Terrain and crossings

`terrainLayer(map, seed, wavelength, octaves = 4)` returns one `Float32Array` of noise samples. Wavelength is positive and finite in cells. Octaves must be an integer from 1 through 32. The game selects the layers and interprets their values.

`riverChannel(map, seed, options)` runs edge to edge along `'x'` or `'y'`. A straight section spans `2 × radius + 1` cells. Bends join consecutive sections and can widen the channel. Integer `radius` must be nonnegative and leave a dry cell on each bank. `meander` is a finite nonnegative lateral displacement limit in cells and `wavelength` is positive and finite.

The result has disjoint `deep` and `shallow` byte masks. Optional `fords` are longitudinal coordinates marking entire shallow sections. Each entry in `bridges` crosses a deep section and includes both dry endpoints, in increasing transverse coordinate order. Both endpoints must pass `bank(cell)` when supplied. The game chooses which crossings to use.

## Sites and roads

- `scatterCells(map, seed, count, spacing, accept, existing = [])` greedily picks distinct accepted cells. Each must be at least `spacing` cells in Euclidean distance from existing and newly selected sites. Existing cells are excluded even at zero spacing. Count is a nonnegative safe integer and spacing finite and nonnegative. The result may be shorter than requested.
- `sitesConnected(map, sites, passable)` requires all sites to be passable and in one four-connected region. An empty list succeeds and a single blocked site fails.
- `roadNetwork(map, edges, cost)` routes ordered pairs in input order. It returns a `paved` byte mask and one entry in `paths` per edge, from start to goal including both. An unreachable edge returns `null` and paves nothing. `cost(cell, paved)` must be finite and nonnegative. Zero blocks even an endpoint. Newly paved cells are repriced for later edges. Step costs and diagonal rules follow `docs/product/algorithms-grid.md` "Cost pathfinding".

The game supplies separate passability or cost callbacks for each movement class on the same terrain.
