import { defineLink } from '@unhead/vue'
import { homePath, locales, markdownPath } from '~~/shared/locales'
import { principles, questions, site, siteNameParams } from '~~/shared/site'
import { packages } from '~~/shared/packages'

export function useSitePageSeo(page: 'home' | 'packages') {
  const { locale, t } = useI18n()
  const localeHead = useLocaleHead({ seo: true })
  const active = computed(() => locales.find(item => item.code === locale.value)!)
  const isHome = page === 'home'
  const home = computed(() => site.origin + homePath(active.value.code))
  const canonical = computed(() => home.value + (isHome ? '' : 'packages/'))
  const brand = computed(() => siteNameParams(locale.value))
  const title = () => isHome ? t('seoTitle', brand.value) : t('packagesTitle') + ' · ' + site.name
  const siteDescription = () => t('description', brand.value)
  const description = () => isHome ? siteDescription() : t('packagesIntro')
  const image = computed(() => site.origin + '/og-image-' + active.value.code + '.png')
  const imageAlt = computed(() => [site.name, t('headline') + ' ' + t('accent'), t('mapAlt')].join(' — '))
  useSeoMeta({
    title, description,
    ogType: 'website', ogSiteName: site.name, ogUrl: canonical,
    ogTitle: title, ogDescription: description,
    ogLocale: () => active.value.ogLocale, ogImage: image, ogImageType: 'image/png',
    ogImageWidth: 1200, ogImageHeight: 630, ogImageAlt: imageAlt,
    twitterCard: 'summary_large_image', twitterImage: image, twitterImageAlt: imageAlt,
    twitterTitle: title, twitterDescription: description,
  })
  useHead(() => {
    const current = active.value
    const identity = site.origin + '/#identity'
    const website = home.value + '#website'
    const game = site.origin + '/#pocket-war'
    const graph = [
      { '@type': 'Person', '@id': identity, name: site.operator, email: site.email, url: site.origin + '/' },
      { '@type': 'WebSite', '@id': website, url: home.value, name: site.name,
        description: siteDescription(), inLanguage: current.code, publisher: { '@id': identity } },
      ...(isHome ? [
        { '@type': 'FAQPage', '@id': canonical.value + '#webpage', url: canonical.value,
          name: title(), description: siteDescription(), inLanguage: current.code,
          isPartOf: { '@id': website }, about: { '@id': game },
          mainEntity: questions.map(({ question, answer }) => ({
            '@type': 'Question', name: t(question, brand.value), acceptedAnswer: { '@type': 'Answer', text: t(answer) },
          })),
          hasPart: { '@type': 'ItemList', name: t('visionTitle'), itemListElement: principles.map(({ key }, i) => ({
            '@type': 'ListItem', position: i + 1, name: t(key),
          })) },
        },
        { '@type': 'VideoGame', '@id': game, name: site.game.name, url: site.game.url, creativeWorkStatus: 'Playtesting' },
      ] : [{
        '@type': 'CollectionPage', '@id': canonical.value + '#webpage', url: canonical.value,
        name: title(), description: description(), inLanguage: current.code, isPartOf: { '@id': website },
        mainEntity: { '@type': 'ItemList', itemListElement: packages.map((pkg, index) => ({
          '@type': 'ListItem', position: index + 1, name: '@pocketrts/' + pkg.id, url: canonical.value + '#' + pkg.id,
        })) },
      }]),
    ]
    return {
      htmlAttrs: localeHead.value.htmlAttrs,
      link: [
        ...(localeHead.value.link || []).map(link => ({
          ...link,
          href: String(link.href).replace(/\/?$/, '/'),
          ...(link.rel === 'alternate' && { type: 'text/html' }),
        })),
        { rel: 'alternate', type: 'text/markdown', href: isHome ? site.origin + markdownPath(current.code) : home.value + 'packages.md' },
        defineLink({ rel: 'describedby', href: site.origin + '/llms.txt' }),
      ],
      meta: locales.filter(l => l !== current).map(l => ({
        key: 'og-alt-' + l.code, property: 'og:locale:alternate', content: l.ogLocale,
      })),
      script: [{ key: 'site-schema', type: 'application/ld+json', textContent: {
        '@context': 'https://schema.org', '@graph': graph,
      } }],
    }
  })
}
