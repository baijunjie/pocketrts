import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defaultLocale, homePaths, locales } from './shared/locales'
import { packages } from './scripts/catalog'
import { site } from './shared/site'

const demoDir = fileURLToPath(new URL('./.demo-build/', import.meta.url))
const staged = packages.filter(pkg => existsSync(resolve(demoDir, pkg.demo, 'index.html')))
const gtagId = process.env.NUXT_PUBLIC_GTAG_ID ?? ''

export default defineNuxtConfig({
  compatibilityDate: '2026-09-01',
  devtools: { enabled: false },
  modules: ['@nuxtjs/i18n', '@nuxtjs/robots', '@nuxtjs/sitemap', 'nuxt-gtag'],
  gtag: { id: gtagId, initMode: 'manual', enabled: process.env.NODE_ENV === 'production' && Boolean(gtagId) },
  site: { url: site.origin, name: site.name, trailingSlash: true },
  robots: {
    groups: [{
      userAgent: '*',
      allow: '/',
      contentSignal: { search: 'yes', 'ai-input': 'yes', 'ai-train': 'yes' },
      contentUsage: ['train-ai=y'],
    }],
  },
  sitemap: {
    sitemaps: false,
    exclude: ['/404', '/404/', '/demos/**'],
    discoverImages: false,
  },
  css: ['@fontsource-variable/geist', '~/assets/css/main.css'],
  runtimeConfig: { public: { packages, packageDemos: staged.map(pkg => pkg.demo), analyticsEnabled: Boolean(gtagId), analyticsCookieDomain: '' } },
  nitro: {
    publicAssets: staged.map(pkg => ({ dir: resolve(demoDir, pkg.demo), baseURL: pkg.path.slice(0, -1) })),
    preset: 'static',
    prerender: { ignore: ['/200.html', /^\/demos\//], routes: [...homePaths, ...homePaths.map(path => path + 'packages/'), '/404/'], failOnError: true },
  },
  app: { head: {
    viewport: 'width=device-width, initial-scale=1',
    link: [
      { rel: 'icon', type: 'image/x-icon', sizes: '16x16 32x32 48x48', href: '/favicon.ico' },
      { rel: 'icon', type: 'image/png', sizes: '32x32', href: '/favicon-32.png' },
      { rel: 'icon', type: 'image/svg+xml', sizes: 'any', href: '/favicon.svg' },
      { rel: 'apple-touch-icon', sizes: '180x180', href: '/apple-touch-icon.png' },
    ],
    meta: [{ name: 'theme-color', content: '#161d1b' }],
  } },
  i18n: {
    baseUrl: site.origin,
    strategy: 'prefix_except_default',
    defaultLocale,
    trailingSlash: true,
    detectBrowserLanguage: false,
    locales,
  },
  hooks: {
    'nitro:init'(nitro) {
      nitro.hooks.hook('prerender:done', async () => {
        const directory = nitro.options.output.publicDir
        const page = await readFile(resolve(directory, '404/index.html'), 'utf8')
        // GitHub Pages serves this file at any missing URL, including nested paths.
        const fallback = page.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')
          .replace(/<link\b[^>]*rel="(?:preload|modulepreload)"[^>]*>/gi, '')
        await writeFile(resolve(directory, '404.html'), fallback)
      })
    },
    async 'nitro:build:public-assets'(nitro) {
      const directory = nitro.options.output.publicDir
      const brandName = site.name.replaceAll('&', '&amp;').replaceAll('<', '&lt;')

      // GitHub Pages serves static files, so old localized URLs need files of their own.
      for (const suffix of ['', 'packages/']) {
        const legacy = resolve(directory, 'pt-BR', suffix)
        const target = '/pt/' + suffix
        await mkdir(legacy, { recursive: true })
        await writeFile(resolve(legacy, 'index.html'), `<!doctype html>
<html lang="pt">
<head>
<meta charset="utf-8">
<script>location.replace(${JSON.stringify(target)} + location.search + location.hash)</script>
<meta http-equiv="refresh" content="0; url=${target}">
<link rel="canonical" href="${site.origin + target}">
<title>${brandName}</title>
</head>
<body><a href="${target}">${brandName}</a></body>
</html>
`)
      }
      const legacyAssets = [
        ['pt.md', 'pt-BR.md'],
        ['pt/packages.md', 'pt-BR/packages.md'],
        ['llms-full-pt.txt', 'llms-full-pt-BR.txt'],
        ['og-image-pt.png', 'og-image-pt-BR.png'],
      ] as const
      await Promise.all(legacyAssets.map(([source, legacy]) =>
        copyFile(resolve(directory, source), resolve(directory, legacy))))
    },
  },
})
