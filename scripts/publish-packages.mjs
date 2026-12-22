#!/usr/bin/env node
// Publishes the public workspace packages to npm with the token in BJJ_NPM_TOKEN.
//
//   pnpm publish:packages [--dry-run] [package name …]
//
// With no package names, every package in PACKAGES is considered, in its order: a package comes after the workspace
// packages it depends on, so their versions are on npm before it. A version that is already on npm is skipped, so
// the script can be rerun after raising one package's version or after a partial failure. The token's value is never
// printed or written: npm reads a temporary user config that holds only the reference `${BJJ_NPM_TOKEN}`; see
// docs/publishing.md's "Token" section.

import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const PACKAGES = {
  '@pocketrts/audio': 'packages/audio',
  '@pocketrts/measure': 'packages/measure',
  '@pocketrts/net': 'packages/net',
  '@pocketrts/lockstep': 'packages/lockstep',
  '@pocketrts/determinism': 'packages/determinism',
  '@pocketrts/grid': 'packages/grid',
  '@pocketrts/units': 'packages/units',
  '@pocketrts/input': 'packages/input',
  '@pocketrts/sync': 'packages/sync',
  '@pocketrts/three': 'packages/three',
};
// After publishing, how often (s) and how many times to ask the registry whether the new version is listed yet. The
// registry's CDN serves package metadata with max-age=300, and the lookup made before publishing can leave the old
// metadata in that cache, so a new version may take up to five minutes to show
const VISIBLE_EVERY_S = 10;
const VISIBLE_TRIES = 31;
// Paths a published tarball may contain (npm prefixes every entry with `package/`)
const ALLOWED = [/^package\/package\.json$/, /^package\/README\.md$/, /^package\/LICENSE$/, /^package\/dist\/.+\.(js|d\.ts)$/];

const root = fileURLToPath(new URL('..', import.meta.url));

class Failure extends Error {}

function run(cmd, args, env = process.env) {
  console.log(`$ ${cmd} ${args.join(' ')}`);
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', env });
  if (r.status !== 0) throw new Failure(`${cmd} ${args.join(' ')} failed`);
}

function output(cmd, args, env = process.env) {
  return execFileSync(cmd, args, { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
}

/** Like output(), but a failure becomes a Failure with the command's stderr and a hint. */
function checked(cmd, args, hint, env = process.env) {
  try {
    return output(cmd, args, env);
  } catch (e) {
    throw new Failure(`${cmd} ${args.join(' ')} failed (${hint}):\n${String(e.stderr ?? e.message).trim()}`);
  }
}

const versionOf = name => JSON.parse(readFileSync(join(root, PACKAGES[name], 'package.json'), 'utf8')).version;

/** Whether name@version is on npm; anything but "not found" (network, auth) is an error, not a "no". */
function isPublished(name, version, env) {
  try {
    return output('npm', ['view', `${name}@${version}`, 'version'], env) === version;
  } catch (e) {
    if (String(e.stderr).includes('E404')) return false;
    throw new Failure(`npm view ${name}@${version} failed:\n${String(e.stderr).trim()}`);
  }
}

function main(argv, workDir) {
  const dryRun = argv.includes('--dry-run');
  const unknownFlags = argv.filter(a => a.startsWith('-') && a !== '--dry-run');
  const names = argv.filter(a => !a.startsWith('-'));
  if (unknownFlags.length) throw new Failure(`unknown option ${unknownFlags.join(', ')}`);
  for (const n of names) {
    if (!(n in PACKAGES)) throw new Failure(`unknown package ${n}; known: ${Object.keys(PACKAGES).join(', ')}`);
  }
  if (!process.env.BJJ_NPM_TOKEN) throw new Failure('BJJ_NPM_TOKEN is not set');
  if (checked('git', ['status', '--porcelain'], 'run it inside the repository')) throw new Failure('the working tree has uncommitted changes');
  if (!dryRun) {
    // Publish only what is on GitHub's main. This check replaces pnpm's own branch check, which on any other branch
    // asks for confirmation and, without a terminal, gives up while still exiting 0
    checked('git', ['fetch', '--quiet', 'origin', 'main'], 'cannot reach origin');
    const head = checked('git', ['rev-parse', 'HEAD'], 'no commit checked out');
    const remote = checked('git', ['rev-parse', 'origin/main'], 'origin/main is missing');
    if (head !== remote) throw new Failure(`HEAD ${head.slice(0, 7)} is not origin/main ${remote.slice(0, 7)}; push main first`);
  }

  const selected = Object.keys(PACKAGES).filter(n => !names.length || names.includes(n));
  const filters = selected.flatMap(n => ['--filter', n]);

  // npm expands the reference itself when it reads this file; the value never touches the disk
  const userconfig = join(workDir, 'npmrc');
  writeFileSync(userconfig, '//registry.npmjs.org/:_authToken=${BJJ_NPM_TOKEN}\n', { mode: 0o600 });
  const npmEnv = { ...process.env, NPM_CONFIG_USERCONFIG: userconfig };

  // Fails early on a missing, expired or wrong token, even in a dry run (which never authenticates)
  console.log(`npm user: ${checked('npm', ['whoami'], 'is BJJ_NPM_TOKEN valid?', npmEnv)}`);

  const todo = selected.filter(name => {
    const version = versionOf(name);
    if (!isPublished(name, version, npmEnv)) return true;
    console.log(`${name}@${version} is already on npm, skipping`);
    return false;
  });
  if (!todo.length) {
    console.log('Nothing to publish.');
    return;
  }
  const todoFilters = todo.flatMap(n => ['--filter', n]);
  // pnpm turns `workspace:^` into the dependency's current version: that version must be on npm, or be published here
  for (const name of todo) {
    const deps = JSON.parse(readFileSync(join(root, PACKAGES[name], 'package.json'), 'utf8')).dependencies ?? {};
    for (const [dep, range] of Object.entries(deps)) {
      if (!String(range).startsWith('workspace:') || todo.includes(dep)) continue;
      if (!(dep in PACKAGES)) throw new Failure(`${name} depends on unpublishable workspace package ${dep}`);
      if (!isPublished(dep, versionOf(dep), npmEnv)) throw new Failure(`${name} needs ${dep}@${versionOf(dep)} on npm; publish it too`);
    }
  }

  run('pnpm', ['install', '--frozen-lockfile']);
  run('pnpm', [...filters, 'run', 'typecheck']);
  run('pnpm', [...filters, 'run', 'test']);

  // tsc never empties dist/, so a stale file from a removed module would otherwise ship; `pack` runs `prepack`,
  // which rebuilds dist/
  for (const name of todo) rmSync(join(root, PACKAGES[name], 'dist'), { recursive: true, force: true });
  // A package's build reads the types of its workspace dependencies from their dist/ (gitignored), so build those first
  run('pnpm', [...todo.flatMap(n => ['--filter', `${n}^...`]), 'run', 'build']);
  const packDir = join(workDir, 'pack');
  run('pnpm', [...todoFilters, 'pack', '--pack-destination', packDir]);
  const tarballs = readdirSync(packDir).filter(f => f.endsWith('.tgz'));
  if (tarballs.length !== todo.length) throw new Failure(`expected ${todo.length} tarballs, got ${tarballs.length}`);
  for (const file of tarballs) {
    const entries = output('tar', ['-tzf', join(packDir, file)]).split('\n');
    const stray = entries.filter(e => !ALLOWED.some(re => re.test(e)));
    if (stray.length) throw new Failure(`${file} contains unexpected files: ${stray.join(', ')}`);
    if (!entries.some(e => e.startsWith('package/dist/'))) throw new Failure(`${file} has no dist/ files`);
    console.log(`${file}: ${entries.length} files, contents checked`);
  }

  for (const name of todo) {
    // Git state was checked above; pnpm's own branch prompt would silently give up without a terminal
    run('pnpm', ['--filter', name, 'publish', '--access', 'public', '--no-git-checks', ...(dryRun ? ['--dry-run'] : [])], npmEnv);
  }
  if (dryRun) return;
  // pnpm can exit 0 without uploading, so confirm on the registry, allowing for its lag right after a publish
  const missing = todo.filter(name => {
    const version = versionOf(name);
    for (let attempt = 0; attempt < VISIBLE_TRIES; attempt++) {
      if (attempt > 0 && spawnSync('sleep', [String(VISIBLE_EVERY_S)]).signal) throw new Failure('interrupted');
      let seen = false;
      try {
        seen = isPublished(name, version, npmEnv);
      } catch {
        // A transient registry error here says nothing about the upload; keep trying
      }
      if (seen) {
        console.log(`published ${name}@${version}`);
        return false;
      }
    }
    return true;
  });
  if (missing.length) {
    throw new Failure(
      `pnpm exited successfully, but npm does not list these after ${(VISIBLE_TRIES - 1) * VISIBLE_EVERY_S / 60} `
      + `minutes: ${missing.join(', ')}. Check with \`npm view <name>@<version> version\`; rerunning this script `
      + 'skips what is already on npm.',
    );
  }
}

const workDir = mkdtempSync(join(tmpdir(), 'pocketrts-publish-'));
const cleanUp = () => rmSync(workDir, { recursive: true, force: true });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    cleanUp();
    process.exit(1);
  });
}
try {
  main(process.argv.slice(2), workDir);
} catch (e) {
  console.error(`publish: ${e instanceof Failure ? e.message : e.stack}`);
  process.exitCode = 1;
} finally {
  cleanUp();
}
