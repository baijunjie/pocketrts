import { defineLink } from '@unhead/vue'
import { homePath, locales, markdownPath } from '~~/shared/locales'
import { principles, questions, site } from '~~/shared/site'

export function useHomepageSeo() {
  const { locale, t } = useI18n()
  const active = computed(() => locales.find(item => item.code === locale.value)!)
  const canonical = computed(() => site.origin + homePath(active.value.code))
  const image = computed(() => site.origin + '/og-image-' + active.value.code + '.png')
  const imageAlt = computed(() => [site.name, t('headline') + ' ' + t('accent'), t('mapAlt')].join(' — '))
  useSeoMeta({
    title: () => t('seoTitle'), description: () => t('description'),
    ogType: 'website', ogSiteName: site.name, ogUrl: canonical,
    ogTitle: () => t('seoTitle'), ogDescription: () => t('description'),
    ogLocale: () => active.value.ogLocale, ogImage: image, ogImageType: 'image/png',
    ogImageWidth: 1200, ogImageHeight: 630, ogImageAlt: imageAlt,
    twitterCard: 'summary_large_image', twitterImage: image, twitterImageAlt: imageAlt,
    twitterTitle: () => t('seoTitle'), twitterDescription: () => t('description'),
  })
  useHead(() => {
    const current = active.value
    const identity = site.origin + '/#identity'
    const website = canonical.value + '#website'
    const game = site.origin + '/#pocket-war'
    const graph = [
      { '@type': 'Person', '@id': identity, name: site.operator, email: site.email, url: site.origin + '/' },
      { '@type': 'WebSite', '@id': website, url: canonical.value, name: site.name,
        description: t('description'), inLanguage: current.code, publisher: { '@id': identity } },
      { '@type': 'FAQPage', '@id': canonical.value + '#webpage', url: canonical.value,
        name: t('seoTitle'), description: t('description'), inLanguage: current.code,
        isPartOf: { '@id': website }, about: { '@id': game },
        mainEntity: questions.map(({ question, answer }) => ({
          '@type': 'Question', name: t(question), acceptedAnswer: { '@type': 'Answer', text: t(answer) },
        })),
        hasPart: { '@type': 'ItemList', name: t('visionTitle'), itemListElement: principles.map(({ key }, i) => ({
          '@type': 'ListItem', position: i + 1, name: t(key),
        })) },
      },
      { '@type': 'VideoGame', '@id': game, name: site.game.name, url: site.game.url, creativeWorkStatus: 'In development' },
    ]
    const alternates = [...locales.map(l => ({ hreflang: l.code, path: homePath(l.code) })),
      { hreflang: 'zh', path: homePath('zh-CN') }, { hreflang: 'pt', path: homePath('pt-BR') },
      { hreflang: 'x-default', path: '/' }]
    return {
      htmlAttrs: { lang: current.code, dir: current.dir },
      link: [
        { rel: 'canonical', href: canonical.value },
        ...alternates.map(({ hreflang, path }) => ({ rel: 'alternate' as const, type: 'text/html', hreflang, href: site.origin + path })),
        { rel: 'alternate', type: 'text/markdown', href: site.origin + markdownPath(current.code) },
        defineLink({ rel: 'describedby', href: site.origin + '/llms.txt' }),
      ],
      meta: locales.filter(l => l !== current).map(l => ({
        key: 'og-alt-' + l.code, property: 'og:locale:alternate', content: l.ogLocale,
      })),
      script: [{ key: 'site-schema', type: 'application/ld+json', innerHTML: JSON.stringify({
        '@context': 'https://schema.org', '@graph': graph,
      }).replaceAll('<', '\\u003c') }],
    }
  })
}
