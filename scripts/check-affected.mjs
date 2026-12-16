import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { matchesGlob, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const root = fileURLToPath(new URL('../', import.meta.url))
const pnpmEntry = process.env.npm_execpath
const { values } = parseArgs({ options: { base: { type: 'string' }, plan: { type: 'boolean' } } })

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trimEnd()
}

function pnpm(args, stdio = 'pipe') {
  const command = pnpmEntry ? process.execPath : 'pnpm'
  return execFileSync(command, pnpmEntry ? [pnpmEntry, ...args] : args, { cwd: root, encoding: 'utf8', stdio })
}

function listPackages(filters = []) {
  return JSON.parse(pnpm(['--recursive', ...filters, 'list', '--depth', '-1', '--json']))
    .filter(project => relative(root, project.path) !== '')
}

function isDocumentation(file) {
  return file.startsWith('docs/') || /(^|\/)(?:README|AGENTS|CLAUDE(?:\.local)?)\.md$/.test(file)
}

const branch = git('branch', '--show-current')
const base = values.base ?? (branch === 'main' ? '@{upstream}' : 'main')
const ancestor = git('merge-base', 'HEAD', base)
const diffOptions = ['--no-renames', '--name-only', '-z']
const files = [...new Set([
  git('diff', ...diffOptions, ancestor, 'HEAD', '--'),
  git('diff', ...diffOptions, '--cached', 'HEAD', '--'),
  git('diff', ...diffOptions, '--'),
  git('ls-files', '--others', '--exclude-standard', '-z'),
].flatMap(output => output.split('\0')).filter(Boolean))]

console.log(`Checking changes since ${base} (${ancestor.slice(0, 7)})`)
const commands = []

if (files.length) {
  const rootManifest = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8'))
  const sharedInputs = Object.entries(rootManifest.sharedCheckInputs ?? {})
  const packages = listPackages().map(project => {
    const manifest = JSON.parse(readFileSync(resolve(project.path, 'package.json'), 'utf8'))
    const directory = relative(root, project.path).split(sep).join('/')
    return {
      name: project.name,
      directory,
      scripts: manifest.scripts ?? {},
      inputs: manifest.checkInputs ?? [],
      dependencies: manifest.checkDependencies ?? [],
    }
  })
  const affected = new Set()
  const shared = []
  for (const file of files) {
    const sharedConsumers = sharedInputs.filter(([pattern]) => matchesGlob(file, pattern)).flatMap(([, paths]) => paths)
    const consumers = packages.filter(project =>
      project.inputs.some(pattern => matchesGlob(file, pattern))
      || sharedConsumers.some(pattern => matchesGlob(project.directory, pattern)))
    consumers.forEach(project => affected.add(project.name))
    if (isDocumentation(file)) continue
    const owner = packages.find(project => file.startsWith(project.directory + '/'))
    if (owner) affected.add(owner.name)
    else if (!consumers.length) shared.push(file)
  }

  if (shared.length) {
    console.log(`Workspace checks required for shared or unowned files: ${shared.join(', ')}`)
    commands.push(...['typecheck', 'test', 'build', 'check:seo'].map(script => ['run', script]))
  } else if (affected.size) {
    // Follow both pnpm dependencies and workspace packages consumed by a build directly.
    let previousSize
    do {
      previousSize = affected.size
      const filters = [...affected].flatMap(name => ['--filter', `...${name}`])
      listPackages(filters).forEach(project => affected.add(project.name))
      const affectedPackages = packages.filter(project => affected.has(project.name))
      for (const project of packages) {
        if (project.dependencies.some(pattern => affectedPackages.some(dependency =>
          matchesGlob(dependency.directory, pattern)))) {
          affected.add(project.name)
        }
      }
    } while (affected.size > previousSize)

    const fallbackScripts = ['format:check', 'lint', 'typecheck', 'test', 'build', 'check:seo']
    for (const project of packages.filter(project => affected.has(project.name))) {
      const scripts = project.scripts.check ? ['check'] : fallbackScripts.filter(script => project.scripts[script])
      if (!scripts.length) console.log(`${project.name}: verify the changed behavior directly`)
      commands.push(...scripts.map(script => ['--filter', project.name, 'run', script]))
    }
  }
}

if (!commands.length) console.log('No package checks selected.')
for (const args of commands) console.log(`pnpm ${args.join(' ')}`)
if (!values.plan) {
  for (const args of commands) pnpm(args, 'inherit')
}
