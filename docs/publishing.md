# Publishing the npm packages

How to publish the public packages `@pocketrts/audio`, `@pocketrts/net`, `@pocketrts/lockstep`, `@pocketrts/determinism`, `@pocketrts/grid`, `@pocketrts/units`, `@pocketrts/input`, `@pocketrts/sync`, `@pocketrts/three` and `@pocketrts/measure` to npm. Publishing is done by hand by the repository owner; nothing in the repository publishes automatically, and CI never needs a token.

## Before the first release

- **The `@pocketrts` organization must exist on npm** and the publishing account must be a member with publish rights. Scoped packages under an organization you do not own cannot be published.
- The packages are prepared alike: `license` MIT with a `LICENSE` file, `repository` with `directory`, `files: ["dist", "LICENSE"]` (npm adds `README.md` and `package.json`), `publishConfig.access: public`, `sideEffects: false`, an `exports` map with types, top-level `main` and `types` for the package root (tools that ignore `exports` reach only the root), a `typesVersions` entry in `@pocketrts/net` that maps `protocol` to `dist/protocol.d.ts` so TypeScript with `moduleResolution: node10` also resolves the types of `@pocketrts/net/protocol`, and a `prepack` script that builds `dist/`.
- No public package needs another Pocket RTS package at runtime. The grid build bundles the deterministic operations it uses from its workspace development dependency. `@pocketrts/three` lists `three` as a peer dependency with the range of versions it was verified against (see its README's "three.js versions" section), and pins the newest verified version (0.187.0) in its `devDependencies` for its tests; widening the range means checking those internals again.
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

`scripts/publish-packages.mjs` takes optional package names (`pnpm publish:packages @pocketrts/net`); with none it handles all ten. It always works in the order of its package list, where build dependencies come first (`@pocketrts/determinism` before `@pocketrts/grid`). It:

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

1. Raise `version` in the `package.json` of each package that changed. Before 1.0, apply these rules in order.
   - Use a minor version for changes to the public API, intended behaviour or the wire protocol of `@pocketrts/net/protocol`.
   - Use a patch version for a bug fix that restores intended behaviour, even if it changes deterministic results or corrects the documentation. A fix may need extra internal working state.
   - For other changes, including refactors and optimizations, use a minor version if deterministic results may change and a patch version otherwise.

   Rebuild and release `@pocketrts/grid` when changing the deterministic algorithms it bundles. Installed grid copies keep their bundled algorithms until upgraded.
2. Commit, then follow the steps above for the packages that changed.
3. For every release of `@pocketrts/determinism` or `@pocketrts/grid`, including patches, describe any actual or possible result changes in the release notes so games know what to re-test. The new results become the default immediately, with no option to restore earlier results. Every peer in a match must run the same version. Replay recordings with the version that produced them.
4. A change to `@pocketrts/net/protocol` also concerns the signaling service: deploy `apps/signal` with the same protocol (see its README) before games ship clients that rely on it.
