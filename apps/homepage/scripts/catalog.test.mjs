import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { discover } from './catalog.ts'

test('finds each public library once, including legacy names and demos with helper dependencies', t => {
  const root = mkdtempSync(join(tmpdir(), 'demo-catalog-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const apps = join(root, 'apps')
  function manifest(path, data) {
    const dir = join(root, path)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify(data))
  }
  manifest('packages/tool', { name: '@pocketrts/tool', private: true })
  manifest('packages/a', { name: '@pocketrts/a' })
  manifest('packages/b', { name: '@pocketrts/b' })
  mkdirSync(join(apps, 'removed-demo/dist'), { recursive: true })
  manifest('apps/legacy-demo', { dependencies: { '@pocketrts/a': 'workspace:*' } })
  assert.throws(() => discover(apps), /Missing demo for @pocketrts\/b/)
  manifest('apps/b-demo', { dependencies: { '@pocketrts/a': 'workspace:*', '@pocketrts/b': 'workspace:*' } })
  assert.deepEqual(discover(apps).map(pkg => [pkg.id, pkg.path]), [['a', '/demos/legacy/'], ['b', '/demos/b/']])
  manifest('packages/b', { name: '@pocketrts/b', exports: {
    './core': './core.js', './kit': './kit.js', './map/core': './map.js', './map/kit': './radar.js',
  } })
  assert.deepEqual(discover(apps).find(pkg => pkg.id === 'b').levels, [
    { path: '@pocketrts/b/core', label: 'bCore' }, { path: '@pocketrts/b/kit', label: 'bKit' },
    { path: '@pocketrts/b/map/core', label: 'bMapCore' }, { path: '@pocketrts/b/map/kit', label: 'bMapKit' },
  ])
  manifest('packages/b', { name: '@pocketrts/b', exports: { './kit': './kit.js' } })
  assert.deepEqual(discover(apps).find(pkg => pkg.id === 'b').levels, [{ path: '@pocketrts/b/kit', label: 'bKit' }])
  manifest('apps/another-demo', { dependencies: { '@pocketrts/a': 'workspace:*' } })
  assert.throws(() => discover(apps), /duplicate demo/)
})

test('pairs Core and Kit imports discovered from published entry points', () => {
  const paired = discover().flatMap(pkg => pkg.levels.map(level => level.path))
  for (const feature of ['audio', 'input/battlefield', 'input/minimap', 'input/pointer-lock', 'input/hud', 'lockstep', 'measure', 'net/lobby', 'three/scene']) {
    for (const layer of ['core', 'kit']) assert.ok(paired.includes('@pocketrts/' + feature + '/' + layer))
  }
  // A Core dropped by mistake would otherwise go unnoticed. Add a Kit here only if it has nothing for a Core to hold.
  const alone = paired.filter(path => path.endsWith('/kit') && !paired.includes(path.slice(0, -3) + 'core'))
  assert.deepEqual(alone, ['@pocketrts/input/page/kit'])
})
