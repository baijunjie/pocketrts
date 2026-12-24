# Coding conventions

The rules a change in this repository is reviewed against. UI rules (the homepage and the demos' pages) are in
`docs/standards/ui.md`. For test design and changes to expected results, see [Testing conventions](testing.md).

## General principles

- **Follow the code around the change.** No formatter or linter is configured, and the areas differ: the packages and
  demos end statements with semicolons, the homepage's Vue and Nuxt code does not. Match the file and module being
  edited in layout, naming and structure rather than bringing in another style.
- **Reuse what the repository already has** before adding a second way to do the same thing: the helpers of
  `@pocketrts/determinism` in simulation code, the existing package of the workspace that owns a concern, and the
  shared files under `apps/` (`apps/brand.json`, `apps/demo-theme.css`).

## Simulation determinism

Apply these rules to runtime code that computes simulation state, including in demos. Tests that compare a
deterministic implementation with native arithmetic may use native functions as a reference.

- Use the `Math` operations allowed by `findNondeterminism` in `packages/determinism/src/guard.ts`. For other
  operations, including powers other than a literal square, use `dmath` where available or an equivalent deterministic
  algorithm. Engines can differ in the last bits, and lockstep checksums compare bits.
- Use a seeded `RNG` for randomness and simulation steps for time. Keep wall clocks out of the simulation.
- For new simulation modules, cover the sources with a `findNondeterminism` test like
  `packages/grid/tests/determinism.test.ts`.

## Package interfaces

- Make units explicit in the name or doc comment. Prefer `Ms` (`turnMs`) or `_MS` (`PING_MS`) for new millisecond
  values. Document seconds and radians, as `@pocketrts/input` does for times.
- Document option defaults inline or link to the shared table of defaults.
- Preserve each API's failure contract. For APIs that throw on invalid input, use `RangeError` for values outside
  the allowed range and `TypeError` for the wrong kind of value. Identify the argument and the constraint in the
  message. Use `Error` for state errors such as opening a channel twice.
- When callers need to distinguish failure reasons, expose kebab-case codes in a union type (`RefuseReason`,
  `JoinReason`, `DropReason`) so games can branch on a code and translate it themselves.

## Package boundaries

- Browser-only APIs (`window`, `document`, `navigator`, WebRTC, WebSocket, the Turnstile script) are used only in
  browser adapter modules (`browser.ts`, `turnstile.ts`) and in the modules behind a `/kit` entry, and importing one of
  these touches no browser global, so it also loads in Node. `/core` and the rest of a package receive them through
  injected interfaces (`RoomDeps`, `SocketFactory`, `LinkFactory`) or plain arguments, so they run under the Node tests.
- A package's `src` imports other workspace packages only through their package name, never through a relative path
  into another package or into `apps/`: the published build contains only its own `dist`. Tests may reach further, as
  `packages/net/tests/fakes.ts` runs the signaling service's core from `apps/signal`.
