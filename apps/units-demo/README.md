# @pocketrts/units-demo

Try a control group that remembers units as their slots change hands. [`apps/units-demo/src/main.ts`](src/main.ts) uses `UnitSelection` from [`@pocketrts/units`](../../packages/units) to track the selection and group separately.

1. Press **Save group** with the initial selection of #11 and #13.
2. Press **Replace first selected unit**. The new unit takes #11's slot with a different ID.
3. Press **Clear selection**, then **Recall group**. Only #13 returns to the selection.

Toggle the shields to build a different group.

## Run

After `pnpm install` at the repository root, run `pnpm --filter @pocketrts/units-demo dev` there and open the URL Vite prints (default `http://localhost:5185/`).

- `pnpm --filter @pocketrts/units-demo typecheck` checks the page and Vite configuration.
- `pnpm --filter @pocketrts/units-demo build` type-checks the app and creates the static site in `dist/`.
- `pnpm --filter @pocketrts/units-demo preview` serves the static build locally.
