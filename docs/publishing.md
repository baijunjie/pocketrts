# Publishing the npm packages

How to publish the public packages `@pocketrts/net`, `@pocketrts/lockstep`, `@pocketrts/determinism`, `@pocketrts/grid`, `@pocketrts/units`, `@pocketrts/input`, `@pocketrts/sync` and `@pocketrts/three` to npm. Publishing is done by hand by the repository owner; nothing in the repository publishes automatically, and CI never needs a token.

## Before the first release

- **The `@pocketrts` organization must exist on npm** and the publishing account must be a member with publish rights. Scoped packages under an organization you do not own cannot be published.
- The packages are prepared alike: `license` MIT with a `LICENSE` file, `repository` with `directory`, `files: ["dist", "LICENSE"]` (npm adds `README.md` and `package.json`), `publishConfig.access: public`, `sideEffects: false`, an `exports` map with types, top-level `main` and `types` for the package root (tools that ignore `exports` reach only the root), a `typesVersions` entry in `@pocketrts/net` that maps `protocol` to `dist/protocol.d.ts` so TypeScript with `moduleResolution: node10` also resolves the types of `@pocketrts/net/protocol`, and a `prepack` script that builds `dist/`.
- Only `@pocketrts/grid` has a runtime dependency, on `@pocketrts/determinism`, written as `workspace:^`. pnpm replaces it at pack time with `^` and the dependency's current version, so that version must be on npm when grid is published (the script checks; see step 4 below). The others have no runtime dependencies. `@pocketrts/three` lists `three` as a peer dependency with the range of versions it was verified against (see its README's "three.js versions" section), and pins the newest verified version (0.187.0) in its `devDependencies` for its tests; widening the range means checking those internals again.
- The `exports` map keeps the `@pocketrts/source` condition, which points at `src/` files that are not in the package. Consumers never set that condition, so it is inert outside this repository.

## Token

The npm token lives in the environment variable `BJJ_NPM_TOKEN` on the publishing machine. Never print it, write its value to a file, or commit it.

There is deliberately **no `.npmrc` in the repository**: a project `.npmrc` with `//registry.npmjs.org/:_authToken=${BJJ_NPM_TOKEN}` makes every pnpm command warn `Failed to replace env in config: ${BJJ_NPM_TOKEN}` wherever the variable is unset, including `pnpm install` in CI. Instead, the publish command reads a temporary user config that contains the variable *reference*, not its value; npm and pnpm expand `${BJJ_NPM_TOKEN}` when they read the file.

## Steps

From the repository root, on a clean checkout of the commit to release, pushed to GitHub's `main` first, with `BJJ_NPM_TOKEN` set:

```sh
pnpm publish:packages --dry-run   # rehearse: checks, packs and simulates the upload
pnpm publish:packages             # publish
```

`scripts/publish-packages.mjs` takes optional package names (`pnpm publish:packages @pocketrts/net`); with none it handles all eight. It always works in the order of its package list, where a package comes after the workspace packages it depends on (`@pocketrts/determinism` before `@pocketrts/grid`). It:

1. Refuses to run without `BJJ_NPM_TOKEN` or with uncommitted changes, and, for a real publish, when the checked-out commit is not `origin/main` (it fetches first).
2. Runs `npm whoami` with the token, so a missing, expired or wrong token fails at once, even in a dry run (which never authenticates otherwise).
3. Skips every package whose current `version` is already on npm, and stops if nothing is left; an `npm view` failure other than "not found" stops the script.
4. Stops if a package to publish depends on a workspace package whose current version is neither on npm nor being published in the same run.
5. Installs with `--frozen-lockfile`, then typechecks and tests the selected packages.
6. Deletes the `dist/` of the packages to publish, then builds their workspace dependencies (a package's build reads their types from their `dist/`; a dependency published in the same run is rebuilt here), then packs them (`prepack` rebuilds `dist/`, so no stale file from a removed module ships) and fails if a tarball holds anything but `package.json`, `README.md`, `LICENSE` and `dist/*.js` / `dist/*.d.ts`.
7. Publishes each, in order, with `pnpm publish --access public --no-git-checks`, using a temporary user config that holds only the reference `${BJJ_NPM_TOKEN}` (`NPM_CONFIG_USERCONFIG` replaces your personal `~/.npmrc` for those commands), then waits up to five minutes for each version to appear on npm and fails if one does not (pnpm can exit 0 without uploading). The registry's CDN serves package metadata with `max-age=300`, and the script's own lookup before publishing can leave the old metadata in that cache, so a new version may take up to five minutes to show; a shorter wait can report a successful publish as a failure.

- The script's own `origin/main` check replaces pnpm's branch check: on a branch other than the default, pnpm asks for confirmation and, without a terminal, gives up while still exiting 0. A dry run works from any commit.
- A dry run still needs a valid token (step 2) but uploads nothing; it does not prove the token may publish to `@pocketrts`.
- If the npm account uses two-factor authentication for publishing, the token must be a granular or automation token that is allowed to publish.

## New versions

1. Raise `version` in the `package.json` of each package that changed, by semver. Before 1.0, a new minor version is needed for a change to a package's interface or intended behaviour, a change to the wire protocol of `@pocketrts/net/protocol`, or a change that alters or may alter deterministic results; a bug fix, which brings the code back to the behaviour it was meant to have (even when its docs are corrected with it), is a patch version unless it also does one of those. A new minor version of `@pocketrts/determinism` needs a new `@pocketrts/grid` release too: grid's published range `^0.x.y` does not reach the next minor.
2. Commit, then follow the steps above for the packages that changed.
3. A change in `@pocketrts/determinism` or `@pocketrts/grid` that changes results (any bit of `dmath`, `RNG`, a checksum, a flow field, …) ships as the new default, with no option that brings the old results back: games update to get the improvement. Every peer of a match must run the same version. The release notes say that results changed and describe how behaviour differs, so games know to re-test after updating.
4. A change to `@pocketrts/net/protocol` also concerns the signaling service: deploy `apps/signal` with the same protocol (see its README) before games ship clients that rely on it.
