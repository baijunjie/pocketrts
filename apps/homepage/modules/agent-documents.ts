import { stat } from 'node:fs/promises'
import { resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { addTemplate, defineNuxtModule } from 'nuxt/kit'
import { defaultLocale, homePath, locales, markdownPath } from '../shared/locales'
import { formatSiteName, principles, questions, site } from '../shared/site'
import { examples } from '../shared/packages'
import { packages } from '../scripts/catalog'
import english from '../i18n/locales/en'

type Copy = typeof english

function visionIntro(copy: Copy) {
  return [copy.visionIntro, copy.visionPlay, '**' + copy.visionTagline + '**']
}

function homepage(copy: Copy, canonical: string) {
  return [
    '# ' + copy.headline + ' ' + copy.accent,
    'Canonical: ' + canonical,
    copy.intro,
    '## ' + copy.showcase,
    `[${copy.browse}](${canonical}#games)`,
    '## ' + copy.visionTitle,
    ...visionIntro(copy),
    ...principles.flatMap(({ key, body }) => ['### ' + copy[key], copy[body]]),
    '## ' + copy.faq,
    ...questions.flatMap(({ question, answer }) => ['### ' + copy[question], copy[answer]]),
  ].join('\n\n')
}

export default defineNuxtModule({
  async setup(_options, nuxt) {
    const root = nuxt.options.rootDir
    const directory = resolve(nuxt.options.buildDir, 'agent-documents')
    nuxt.options.watch.push(/i18n\/locales\/[^/]+\.ts$/, resolve(root, '../brand.json'))
    const ordered = [...locales.filter(l => l.code === defaultLocale), ...locales.filter(l => l.code !== defaultLocale)]
    const pages = await Promise.all(ordered.map(async locale => {
      const file = pathToFileURL(resolve(root, 'i18n/locales', locale.file))
      file.searchParams.set('mtime', String((await stat(file)).mtimeMs))
      const { default: messages }: { default: Copy } = await import(file.href)
      const copy = { ...messages }
      for (const key of Object.keys(english) as (keyof Copy)[]) {
        if (typeof messages[key] !== 'string' || !messages[key].trim()) {
          throw new Error(`Missing translation for ${locale.code}: ${key}`)
        }
        copy[key] = formatSiteName(messages[key], locale.code)
      }
      const canonical = site.origin + homePath(locale.code)
      const md = markdownPath(locale.code)
      const body = homepage(copy, canonical)
      const bundle = 'llms-full-' + locale.code + '.txt'
      const part = [`## ${copy.seoTitle}`, '**Source:** ' + canonical, copy.description, body].join('\n\n')
      const packageMd = homePath(locale.code) + 'packages.md'
      const packageUrl = canonical + 'packages/'
      const demos = nuxt.options.runtimeConfig.public.packageDemos as string[]
      const packageBody = [
        '# ' + copy.packagesTitle, 'Canonical: ' + packageUrl, copy.packagesIntro,
        `[${copy.integrationExamples}](${examples})`,
        ...packages.flatMap(pkg => {
          const description = copy[pkg.description as keyof Copy]
          const hint = pkg.hint ? copy[pkg.hint as keyof Copy] : ''
          if (!description?.trim() || (pkg.hint && !hint?.trim())) {
            throw new Error(`Missing catalog translation for ${locale.code}: ${pkg.name}`)
          }
          const links = [`[npm](${pkg.npm})`]
          links.push(`[${copy.sourceCode}](${pkg.source})`)
          if (demos.includes(pkg.demo)) {
            links.push(`[${copy.tryDemo}](${site.origin}${pkg.path})`, `[${copy.runLocally}](${pkg.local})`)
            if (hint) links.push(hint)
          } else links.push(copy.demoPending)
          const levels = pkg.levels.map(({ path, label }) => {
            const text = copy[label as keyof Copy]
            if (!text?.trim()) throw new Error(`Missing catalog translation for ${locale.code}: ${path}`)
            return '`' + path + '` — ' + text
          })
          return ['## ' + pkg.name, description, ...levels, ...links]
        }),
      ].join('\n\n')
      const packagePart = ['## ' + copy.packagesTitle, '**Source:** ' + packageUrl, packageBody].join('\n\n')
      return { ...locale, copy, md, body, bundle, part: part + '\n\n' + packagePart, packageMd, packageBody }
    }))
    const en = pages[0]!
    const header = (copy: Copy) => `# ${site.name}\n\n> ${copy.description}\n\nCanonical Origin: ${site.origin}/`
    const overview = [header(en.copy), '## Notes', en.copy.intro,
      ...visionIntro(en.copy),
      ...principles.map(({ key, body }) => `**${en.copy[key]}** — ${en.copy[body]}`),
      ...questions.map(({ question, answer }) => `**${en.copy[question]}** ${en.copy[answer]}`),
      '## Pages', `- [${en.copy.seoTitle}](${site.origin}${en.md}) — ${en.copy.description}`,
      `- [${en.copy.packagesTitle}](${site.origin}${en.packageMd}) — ${en.copy.packagesIntro}`,
      '## Languages', 'Choose a single-language bundle for the complete site in that language.',
      pages.map(p => `- ${p.name} (${p.code}): [Full text](${site.origin}/${p.bundle})` +
        (p === en ? '' : ` · [${p.copy.seoTitle}](${site.origin}${p.md}) · [${p.copy.packagesTitle}](${site.origin}${p.packageMd})`)).join('\n'),
      '## Indexes', `- [All languages](${site.origin}/llms-full.txt)\n- [Markdown sitemap](${site.origin}/sitemap.md)`,
    ].join('\n\n')
    const files = new Map([
      ['llms.txt', overview],
      ['llms-full.txt', [header(en.copy), ...pages.map(p => p.part)].join('\n\n')],
      ['sitemap.md', [`# ${site.name} — Markdown sitemap`, ...pages.map(p =>
        `## ${p === en ? 'Root' : p.code}\n- [${p.copy.seoTitle}](${site.origin}${p.md})\n- [${p.copy.packagesTitle}](${site.origin}${p.packageMd})`)].join('\n\n')],
    ])
    for (const p of pages) {
      files.set(p.packageMd.slice(1), p.packageBody + '\n')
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
