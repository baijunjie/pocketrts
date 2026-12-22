# @pocketrts/three-demo

Interactive browser demo of [`@pocketrts/three`](../../packages/three) (private workspace package, plain TypeScript with Vite and three.js, no framework). The homepage builds it and serves it at `/demos/three/`.

Increase the army size and move the camera farther away. Turn on the level-of-detail tint to see which units switch models. Expand **Inspect the pixel checks on this GPU** to see the results or run the checks again.

| File | Role |
|------|------|
| `src/models.ts` | Two models built in code: a blocky spearman of rigid parts with three levels of detail (flat, so batches use the packed vertex format) and a smooth skinned serpent (two bones per vertex, one level). Both record `idle`, `walk` and `attack`. |
| `src/battle.ts` | The battlefield scene: ground, lights and shadows, a vision disc whose fog lives in this scene's own uniforms and material hooks, and the army walking circles, attacking and resting, with clip fades through `ClipTransitions` and levels picked with `lodLevel` / `screenHeight`. |
| `src/portrait.ts` | Portraits rendered offscreen by the battlefield's renderer: their own scene, lights and `MeshStandardMaterial`, and a batch per model of their own. The renderer's target and clear color are restored. |
| `src/checks.ts` | Checks that read rendered pixels back: an attack's frames differ and a full fade returns to the start, team colors stay per instance, a batch grown after its first draw (capacity 16 to 2048) draws all 1200 units, coarser levels cover fewer pixels, and the battlefield's frame is pixel-identical before and after portraits and after another batch of its model is drawn and disposed (with the portrait unaffected by the battlefield's fog). |
| `src/main.ts` | Controls (army size, camera distance, tint by level, pause, portrait team, portraits redrawn every frame), the loop and its statistics, and the checks, run on load and on demand. `window.threeDemoChecks()` runs them for automated browser runs and returns the results. |

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/three-demo dev        # http://localhost:5184
pnpm --filter @pocketrts/three-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/three-demo typecheck
```

The build uses relative asset paths (`base: './'`), so `dist/` works under any path of a website. It needs WebGL 2.
