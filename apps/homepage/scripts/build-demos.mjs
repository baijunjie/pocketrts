import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { parseEnv } from 'node:util'
import { packages } from './catalog.ts'

const apps = fileURLToPath(new URL('../../', import.meta.url))
const output = resolve(apps, 'homepage/.demo-build')
const defaults = parseEnv(await readFile(new URL('../.env', import.meta.url), 'utf8'))
const signalUrlOverride = process.env.VITE_SIGNAL_URL
const netplayEnv = {
  ...process.env,
  VITE_SIGNAL_URL: signalUrlOverride || defaults.VITE_SIGNAL_URL || '',
  VITE_SIGNAL_TURNSTILE_SITE_KEY: process.env.VITE_SIGNAL_TURNSTILE_SITE_KEY ?? (signalUrlOverride ? '' : defaults.VITE_SIGNAL_TURNSTILE_SITE_KEY ?? ''),
}
await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })

for (const { demo: name, path } of packages) {
  const cwd = resolve(apps, name + '-demo')

  const require = createRequire(resolve(cwd, 'package.json'))
  const viteManifest = require.resolve('vite/package.json')
  const vite = resolve(dirname(viteManifest), require(viteManifest).bin.vite)
  execFileSync(process.execPath, [vite, 'build', '--base', path, '--outDir', resolve(output, name)], {
    cwd,
    stdio: 'inherit',
    env: name === 'netplay' ? netplayEnv : process.env,
  })
}

await writeFile(resolve(output, 'catalog.json'), JSON.stringify(packages))
