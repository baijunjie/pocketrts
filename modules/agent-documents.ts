import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { addTemplate, defineNuxtModule } from 'nuxt/kit'
import { defaultLocale, homePath, locales, markdownPath } from '../shared/locales'
import { principles, questions, site } from '../shared/site'
import english from '../i18n/locales/en'

type Copy = typeof english

function homepage(copy: Copy, canonical: string) {
  return [
    '# ' + copy.headline + ' ' + copy.accent,
    'Canonical: ' + canonical,
    copy.intro,
    '## ' + copy.showcase,
    '### ' + site.game.name,
    copy.status, copy.placeholder,
    `[${copy.gameSite}](${site.game.url})`,
    '## ' + copy.visionTitle,
    ...principles.flatMap(({ key, body }) => ['### ' + copy[key], copy[body]]),
    '## ' + copy.faq,
    ...questions.flatMap(({ question, answer }) => ['### ' + copy[question], copy[answer]]),
  ].join('\n\n')
}

export default defineNuxtModule({
  async setup(_options, nuxt) {
    const root = nuxt.options.rootDir
    const directory = resolve(nuxt.options.buildDir, 'agent-documents')
    nuxt.options.watch.push(/i18n\/locales\/[^/]+\.ts$/)
    const ordered = [...locales.filter(l => l.code === defaultLocale), ...locales.filter(l => l.code !== defaultLocale)]
    const pages = await Promise.all(ordered.map(async locale => {
      const file = pathToFileURL(resolve(root, 'i18n/locales', locale.file))
      file.searchParams.set('mtime', String((await stat(file)).mtimeMs))
      const { default: copy }: { default: Copy } = await import(file.href)
      for (const key of Object.keys(english) as (keyof Copy)[]) {
        if (typeof copy[key] !== 'string' || !copy[key].trim()) {
          throw new Error(`Missing translation for ${locale.code}: ${key}`)
        }
      }
      const canonical = site.origin + homePath(locale.code)
      const md = markdownPath(locale.code)
      const body = homepage(copy, canonical)
      const bundle = 'llms-full-' + locale.code + '.txt'
      const part = [`## ${copy.seoTitle}`, '**Source:** ' + canonical, copy.description, body].join('\n\n')
      return { ...locale, copy, md, body, bundle, part }
    }))
    const en = pages[0]!
    const header = (copy: Copy) => `# ${site.name}\n\n> ${copy.description}\n\nCanonical Origin: ${site.origin}/`
    const overview = [header(en.copy), '## Notes', en.copy.intro,
      `${site.game.name} — ${en.copy.status}. ${en.copy.placeholder} [${en.copy.gameSite}](${site.game.url})`,
      ...principles.map(({ key, body }) => `**${en.copy[key]}** — ${en.copy[body]}`),
      ...questions.map(({ question, answer }) => `**${en.copy[question]}** ${en.copy[answer]}`),
      '## Pages', `- [${en.copy.seoTitle}](${site.origin}${en.md}) — ${en.copy.description}`,
      '## Languages', 'Choose a single-language bundle for the complete homepage in that language.',
      pages.map(p => `- ${p.name} (${p.code}): [Full text](${site.origin}/${p.bundle})` +
        (p === en ? '' : ` · [${p.copy.seoTitle}](${site.origin}${p.md})`)).join('\n'),
      '## Indexes', `- [All languages](${site.origin}/llms-full.txt)\n- [Markdown sitemap](${site.origin}/sitemap.md)`,
    ].join('\n\n')
    const files = new Map([
      ['llms.txt', overview],
      ['llms-full.txt', [header(en.copy), ...pages.map(p => p.part)].join('\n\n')],
      ['sitemap.md', ['# Pocket RTS — Markdown sitemap', ...pages.map(p =>
        `## ${p === en ? 'Root' : p.code}\n- [${p.copy.seoTitle}](${site.origin}${p.md})`)].join('\n\n')],
    ])
    for (const p of pages) {
      files.set(p.md.slice(1), p.body)
      files.set(p.bundle, header(p.copy) + '\n\n' + p.part)
    }
    for (const [name, body] of files) {
      addTemplate({ filename: 'agent-documents/' + name, getContents: () => body + '\n', write: true })
    }
    nuxt.options.nitro.publicAssets ||= []
    nuxt.options.nitro.publicAssets.push({ dir: directory, baseURL: '/', maxAge: 0 })
  },
})
