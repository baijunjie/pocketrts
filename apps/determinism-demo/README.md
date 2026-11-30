# @pocketrts/determinism-demo

Interactive browser demo of [`@pocketrts/determinism`](../../packages/determinism) (private workspace package, plain TypeScript with Vite, no framework). Five sections, all in `src/main.ts`:

1. **Math**: this browser's `mathFingerprint()` against the value every engine must produce, and how often the engine's own `Math` disagrees with `dmath` in the last bit.
2. **Replay**: a seeded particle swarm run twice side by side, with `StateHasher` checksums every 30 steps; one `Math.random` call makes the runs diverge.
3. **Noise**: `fbm` terrain from a seed.
4. **Codec**: a command written with `ByteWriter` and read back with `ByteReader`, showing the float32 rounding of coordinates.
5. **Source check**: `findNondeterminism` over editable code.

Opening the page in different browsers (Chromium, WebKit, Firefox) shows the same fingerprint and the same checksum sequence for the same seed.

## Run

From the repository root, after `pnpm install`:

```sh
pnpm --filter @pocketrts/determinism-demo dev        # http://localhost:5182
pnpm --filter @pocketrts/determinism-demo build      # typecheck + static build into dist/
pnpm --filter @pocketrts/determinism-demo typecheck
```

The build uses relative asset paths (`base: './'`), so `dist/` works when copied under any path of a website and served by any static file server (`pnpm --filter … preview` serves it locally). It has no backend, but opening `dist/index.html` straight from disk does not work: browsers refuse module scripts from `file://`.
