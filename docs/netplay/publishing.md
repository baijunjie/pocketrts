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

From the repository root, on a clean checkout of the commit to release:

```sh
pnpm install --frozen-lockfile
pnpm -r build
pnpm typecheck
pnpm test

# Inspect exactly what will be uploaded (LICENSE, README.md, package.json, dist/ only)
PACK_DIR="$(mktemp -d)"
pnpm --filter @pocketrts/net pack --pack-destination "$PACK_DIR"
pnpm --filter @pocketrts/lockstep pack --pack-destination "$PACK_DIR"
for f in "$PACK_DIR"/*.tgz; do tar -tzf "$f"; done
rm -rf "$PACK_DIR"

# Publish with a temporary user config holding only a reference to the token
NPMRC_TMP="$(mktemp)"
printf '//registry.npmjs.org/:_authToken=${BJJ_NPM_TOKEN}\n' > "$NPMRC_TMP"   # single quotes: the value is never written
NPM_CONFIG_USERCONFIG="$NPMRC_TMP" pnpm --filter @pocketrts/net publish --access public
NPM_CONFIG_USERCONFIG="$NPMRC_TMP" pnpm --filter @pocketrts/lockstep publish --access public
rm -f "$NPMRC_TMP"
```

- `pnpm publish` refuses to run with uncommitted changes or from a branch other than the default; pass `--no-git-checks` only when you mean to publish from elsewhere.
- Add `--dry-run` to a publish command to rehearse it without uploading.
- `NPM_CONFIG_USERCONFIG` replaces your personal `~/.npmrc` for that one command only.
- If the npm account uses two-factor authentication for publishing, use a granular or automation token that is allowed to publish, or pass `--otp <code>`.

## New versions

1. Raise `version` in `packages/net/package.json` and/or `packages/lockstep/package.json` (semver; anything that changes behaviour or the wire protocol of `@pocketrts/net/protocol` needs a new minor version before 1.0).
2. Commit, then follow the steps above for the packages that changed.
3. A change to `@pocketrts/net/protocol` also concerns the signaling service: deploy `apps/signal` with the same protocol (see its README) before games ship clients that rely on it.
