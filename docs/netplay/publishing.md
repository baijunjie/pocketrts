# Publishing @pocketrts/net and @pocketrts/lockstep

How to publish the two public netplay packages to npm. Publishing is done by hand by the repository owner; nothing in the repository publishes automatically, and CI never needs a token.

## Before the first release

- **The `@pocketrts` organization must exist on npm** and the publishing account must be a member with publish rights. Scoped packages under an organization you do not own cannot be published.
- Both packages are already prepared: `version` 0.1.0, `license` MIT with a `LICENSE` file, `repository` with `directory`, `files: ["dist", "LICENSE"]` (npm adds `README.md` and `package.json`), `publishConfig.access: public`, `sideEffects: false`, an `exports` map with types, top-level `main` and `types` for the package root (tools that ignore `exports` reach only the root), a `typesVersions` entry in `@pocketrts/net` that maps `protocol` to `dist/protocol.d.ts` so TypeScript with `moduleResolution: node10` also resolves the types of `@pocketrts/net/protocol`, and a `prepack` script that builds `dist/`.
- Neither package has runtime dependencies, so nothing needs rewriting at publish time (no `workspace:` ranges).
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

`scripts/publish-packages.mjs` takes optional package names (`pnpm publish:packages @pocketrts/net`); with none it handles both packages. It:

1. Refuses to run without `BJJ_NPM_TOKEN` or with uncommitted changes, and, for a real publish, when the checked-out commit is not `origin/main` (it fetches first).
2. Runs `npm whoami` with the token, so a missing, expired or wrong token fails at once, even in a dry run (which never authenticates otherwise).
3. Skips every package whose current `version` is already on npm, and stops if nothing is left; an `npm view` failure other than "not found" stops the script.
4. Installs with `--frozen-lockfile`, then typechecks and tests the selected packages.
5. Deletes `dist/` and packs the packages to publish (`prepack` rebuilds `dist/`, so no stale file from a removed module ships) and fails if a tarball holds anything but `package.json`, `README.md`, `LICENSE` and `dist/*.js` / `dist/*.d.ts`.
6. Publishes each with `pnpm publish --access public --no-git-checks`, using a temporary user config that holds only the reference `${BJJ_NPM_TOKEN}` (`NPM_CONFIG_USERCONFIG` replaces your personal `~/.npmrc` for those commands), then waits up to a minute for each version to appear on npm and fails if one does not.

- The script's own `origin/main` check replaces pnpm's branch check: on a branch other than the default, pnpm asks for confirmation and, without a terminal, gives up while still exiting 0. A dry run works from any commit.
- A dry run still needs a valid token (step 2) but uploads nothing; it does not prove the token may publish to `@pocketrts`.
- If the npm account uses two-factor authentication for publishing, the token must be a granular or automation token that is allowed to publish.

## New versions

1. Raise `version` in `packages/net/package.json` and/or `packages/lockstep/package.json` (semver; anything that changes behaviour or the wire protocol of `@pocketrts/net/protocol` needs a new minor version before 1.0).
2. Commit, then follow the steps above for the packages that changed.
3. A change to `@pocketrts/net/protocol` also concerns the signaling service: deploy `apps/signal` with the same protocol (see its README) before games ship clients that rely on it.
