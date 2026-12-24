# @pocketrts/three-demo

Interactive WebGL 2 demo of [`@pocketrts/three`](../../packages/three) (private workspace package, plain TypeScript with Vite and three.js). The homepage serves it at `/demos/three/`.

- Raise **Army size** to draw up to 4,000 spearmen and 500 serpents. Drag horizontally to orbit, change **Camera distance** to zoom and pick a unit to highlight it. With the battlefield focused, use the arrow keys, Enter to highlight a unit near the center and Escape to deselect. Reduced motion starts the animation paused.
- Compare **Automatic**, **Full** and **Coarsest** detail. **Tint by detail** shows full, mid and low detail in cyan, gold and pink. Serpents have just one level. The readouts show measured frame rate, battlefield draw calls including shadows and sprites, frustum-visible units, active unit batches, static batches and renderer geometry and texture counts.
- Turn on **Overlap** and **Outline units** to inspect the edges behind a pillar. Add **Translucent shield**, lower **Resolution** to 60% and compare **Outline MSAA** on and off. Orbit to see how visibility changes with depth.
- Toggle **Health bars and rings** and **Smoke and arrows**, or press **Name 60 more units** to add names to the sprite atlas, shown below with the sprite, draw call and image counts.
- **Clear scene** stops drawing and disposes the battlefield, sprites, portraits and their assets. Renderer-owned caches may remain, including a lighting lookup texture in three.js 0.187. **Rebuild** starts a fresh scene with the current settings on the same renderer. **Reset** restores the defaults.
- Choose a portrait's model, team and size. Press **Draw all when idle** to fill the cache, **Clear cache** to empty it, or **Redraw every frame**; the counts show what was drawn and what came from the cache. Expand **Inspect the pixel checks on this GPU** to inspect results or run them again.

| File | Role |
|------|------|
| `src/models.ts` | Two models built in code, a flat three-level spearman and a smooth skinned serpent. Both record idle, walk and attack clips. |
| `src/battle.ts` | SceneKit registration, camera, ground, fog, lights, moving units, clip transitions, selection highlight and resource cleanup. |
| [`src/sprites.ts`](src/sprites.ts) | `BattleSprites`: rings under units, health bars and names over them, camp smoke and arrows in flight, through `SpriteKit`. |
| `src/scenery.ts` | Static tree instances sharing geometry and materials across the forest. |
| `src/interact.ts` | Pointer orbit, ray picking and keyboard controls. |
| [`src/portraits.ts`](src/portraits.ts) | Portraits through `PortraitKit` with the same renderer and models, in separate batches with their own lights and materials. |
| [`src/outline.ts`](src/outline.ts) | Supplies the screen outline settings and object ID encoding used by the demo materials. |
| [`src/outlineChecks.ts`](src/outlineChecks.ts) | Checks screen-space width, depth occlusion and transparency in pixel reads, and checks disposal of the render targets. |
| `src/checks.ts` | Pixel checks for animation and fades, team colors, batch growth, level coverage, portrait isolation and two cycles of static and animated batch disposal with pick and memory checks. Also runs the outline and sprite checks. |
| [`src/spriteChecks.ts`](src/spriteChecks.ts) | Checks sprite modes, blending, depth layers, custom colors and growth, and portrait colors, caching and disposal. |
| `src/main.ts` | Controls, render loop, measurements, scene teardown and reconstruction. Checks run at startup and on demand. `window.threeDemoChecks()` returns results for automated runs, or an empty array while cleared. |

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/three-demo dev        # http://localhost:5184
pnpm --filter @pocketrts/three-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/three-demo typecheck
```

The build uses relative asset paths (`base: './'`), so `dist/` works under any path of a website.
