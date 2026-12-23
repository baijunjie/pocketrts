import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { npmRegistry, repository, type PackageEntry } from '../shared/packages.ts'

const hints = new Set(['grid', 'input', 'three', 'netplay', 'lockstep'])

function manifest(directory: string) {
  return JSON.parse(readFileSync(resolve(directory, 'package.json'), 'utf8')) as {
    name: string
    private?: boolean
    exports?: Record<string, unknown>
    dependencies?: Record<string, string>
  }
}

/** A demo normally has its package's name. Legacy names can be inferred from a sole public dependency. */
export function discover(apps = fileURLToPath(new URL('../../', import.meta.url))): PackageEntry[] {
  const library = resolve(apps, '../packages')
  const ids = new Map<string, string>()
  for (const dir of readdirSync(library).sort()) {
    const path = resolve(library, dir)
    if (!existsSync(resolve(path, 'package.json'))) continue
    const pkg = manifest(path)
    if (pkg.private) continue
    if (pkg.name !== '@pocketrts/' + dir) throw new Error('Unexpected package name in ' + path)
    ids.set(pkg.name, dir)
  }
  const demos = new Map<string, string>()
  for (const dir of readdirSync(apps).filter(name => name.endsWith('-demo'))) {
    // Switching branches can leave ignored dist or node_modules directories behind.
    if (!existsSync(resolve(apps, dir, 'package.json'))) continue
    const demo = dir.slice(0, -5)
    const deps = Object.keys(manifest(resolve(apps, dir)).dependencies ?? {}).filter(name => ids.has(name))
    const matching = deps.find(name => ids.get(name) === demo)
    const name = matching ?? (deps.length === 1 ? deps[0] : undefined)
    if (!name || demos.has(name)) throw new Error('Ambiguous or duplicate demo in ' + dir)
    demos.set(name, demo)
  }
  return Array.from(ids, ([name, id]) => {
    const demo = demos.get(name)
    if (!demo) throw new Error('Missing demo for ' + name)
    const paths = Object.keys(manifest(resolve(library, id)).exports ?? {})
    const levels = paths.filter(path => path.endsWith('/kit')).flatMap(path => {
      const core = path.slice(0, -3) + 'core'
      if (!paths.includes(core)) throw new Error('Missing Core entry for ' + name + path.slice(1))
      return [core, path].map(entry => ({
        path: name + entry.slice(1),
        label: id + entry.slice(1).replace(/[/-](\w)/g, (_, letter) => letter.toUpperCase()),
      }))
    })
    return {
      levels, name, id, demo, description: id + 'Description', hint: hints.has(demo) ? demo + 'Hint' : null,
      path: '/demos/' + demo + '/',
      source: repository + '/tree/main/packages/' + id,
      local: repository + '/tree/main/apps/' + demo + '-demo',
      npm: npmRegistry + name,
    }
  })
}

export const packages = discover()
