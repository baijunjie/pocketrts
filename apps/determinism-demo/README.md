# @pocketrts/determinism-demo

Interactive browser demo of [`@pocketrts/determinism`](../../packages/determinism) (private workspace package, plain TypeScript with Vite, no framework). Five sections, all in `src/main.ts`:

1. **Replay** overlays two runs of a seeded particle swarm and compares `StateHasher` checksums every 30 steps. Enable the single `Math.random` draw at step 100 and press **Run twice and compare**. The first checkpoint after that draw is at step 120. Expand **Compare all ten checkpoints** to see both sequences.
2. **Noise** draws terrain from a seed with `fbm`.
3. **Codec** writes a command with `ByteWriter` and reads it back with `ByteReader` to show float32 rounding.
4. **Source check** runs `findNondeterminism` over editable code.
5. **Inspect cross-engine math and rounding** compares this browser's `mathFingerprint()` with the expected value and shows how often its own `Math` disagrees with `dmath` in the last bit.

Opening the page in different browsers (Chromium, WebKit, Firefox) shows the same fingerprint and the same checksum sequence for the same seed.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/determinism-demo dev        # http://localhost:5182
pnpm --filter @pocketrts/determinism-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/determinism-demo typecheck
```

The build uses relative asset paths (`base: './'`), so `dist/` works when copied under any path of a website and served by any static file server (`pnpm --filter … preview` serves it locally). It has no backend, but opening `dist/index.html` straight from disk does not work: browsers refuse module scripts from `file://`.
