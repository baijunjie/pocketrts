# @pocketrts/audio-demo

Hear how [`@pocketrts/audio`](../../packages/audio) groups nearby sounds and chooses which voices to play. [`apps/audio-demo/src/main.ts`](src/main.ts) uses `BrowserAudio` from `@pocketrts/audio/kit` to schedule and play four synthesized cues. For scheduling alone, use `VoiceMixer` from `@pocketrts/audio/core`.

1. Leave the listener in the middle and press **Play burst**. Under **Last burst**, three drums share one voice and the signal gets the other.
2. Set **Voice limit** to **1** and play again. The higher-priority signal wins.
3. Move the listener all the way left and play again. The signal is out of range, so the drums return. Use headphones to hear changes in stereo position.

## Run

After `pnpm install` at the repository root, run `pnpm --filter @pocketrts/audio-demo dev` there and open the URL Vite prints (default `http://localhost:5188/`).

- `pnpm --filter @pocketrts/audio-demo typecheck` checks the page and Vite configuration.
- `pnpm --filter @pocketrts/audio-demo build` type-checks the app and creates the static site in `dist/`.
- `pnpm --filter @pocketrts/audio-demo preview` serves the static build locally.
