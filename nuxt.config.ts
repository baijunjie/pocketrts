import { readFile, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defaultLocale, homePaths, locales } from './shared/locales'
import { site } from './shared/site'

export default defineNuxtConfig({
  compatibilityDate: '2026-09-01',
  devtools: { enabled: false },
  modules: ['@nuxtjs/i18n'],
  css: ['@fontsource-variable/geist', '~/assets/css/main.css'],
  nitro: {
    preset: 'static',
    prerender: { ignore: ['/200.html'], routes: [...homePaths, '/sitemap.xml', '/robots.txt', '/404/'], failOnError: true },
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
  },
})
