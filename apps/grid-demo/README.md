# @pocketrts/grid-demo

Interactive browser demo of [`@pocketrts/grid`](../../packages/grid) (private workspace package, plain TypeScript with Vite, no framework). A small army on an editable map:

- Tap or click to send the army somewhere (drag to choose the facing): one shared flow field steers everybody (`FlowFields`), the group forms ranks on arrival (`lineFormation`), units push apart through a bucket grid (`BucketGrid`), and go straight once the line to their spot is clear (`lineReach`); a colour legend names the unit classes.
- Paint walls and mud, or erase: the grid is invalidated and the field recomputed in the background; cells next to walls cost a little more, so routes keep a margin.
- Lower the search budget to watch a flow field spread step by step.
- Local A* between two chosen cells with an adjustable length limit (`LocalPathfinder`).
- Overlays: flow directions, field of view (`stampDisc`), distance to walls (`chamferDistance`), formation spots.

The movement code is deliberately simple; the page is about the grid algorithms. The world (map, army, the step) is in `src/sim.ts`, where every package call is; `src/main.ts` holds the controls, drawing and the loop (a fixed 30 Hz step, drawing on `requestAnimationFrame`). The map is small on phone screens; it is easiest to use on a tablet or desktop.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/grid-demo dev        # http://localhost:5181
pnpm --filter @pocketrts/grid-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/grid-demo typecheck
```

The build uses relative asset paths (`base: './'`), so `dist/` works when copied under any path of a website and served by any static file server (`pnpm --filter … preview` serves it locally). It has no backend, but opening `dist/index.html` straight from disk does not work: browsers refuse module scripts from `file://`.
