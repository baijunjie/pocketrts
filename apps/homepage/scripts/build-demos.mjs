import { mkdir, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'

const apps = fileURLToPath(new URL('../../', import.meta.url))
const output = resolve(apps, 'homepage/.demo-build')
await rm(output, { recursive: true, force: true })
await mkdir(output, { recursive: true })

for (const name of ['netplay', 'lockstep', 'determinism', 'grid']) {
  const cwd = resolve(apps, name + '-demo')

  const require = createRequire(resolve(cwd, 'package.json'))
  const viteManifest = require.resolve('vite/package.json')
  const vite = resolve(dirname(viteManifest), require(viteManifest).bin.vite)
  execFileSync(process.execPath, [vite, 'build', '--base', '/demos/' + name + '/', '--outDir', resolve(output, name)], {
    cwd,
    stdio: 'inherit',
    env: {
      ...process.env,
      VITE_SIGNAL_URL: process.env.VITE_SIGNAL_URL || 'wss://pocketrts-signal.bjj19851010.workers.dev',
      VITE_SIGNAL_TURNSTILE_SITE_KEY: process.env.VITE_SIGNAL_TURNSTILE_SITE_KEY ?? (process.env.VITE_SIGNAL_URL ? '' : '0x4AAAAAAGcKT8C5c7_CHbgk'),
    },
  })
}
