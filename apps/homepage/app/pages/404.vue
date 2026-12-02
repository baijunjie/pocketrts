<script setup lang="ts">
import { defaultLocale } from '~~/shared/locales'
import { site, siteNameParams } from '~~/shared/site'
defineI18nRoute(false)
definePageMeta({ layout: false })
const { t } = useI18n()
const english = { locale: defaultLocale } as const
const notFound = t('notFound', {}, english)
const home = t('home', siteNameParams(defaultLocale), english)
const image = site.origin + '/og-image-en.png'
const alt = [site.name, t('headline', {}, english) + ' ' + t('accent', {}, english), t('mapAlt', {}, english)].join(' — ')
useHead({ htmlAttrs: { lang: 'en', dir: 'ltr' } })
useSeoMeta({
  title: `${notFound} · ${site.name}`, robots: 'noindex, nofollow', ogType: 'website',
  ogImage: image, ogImageWidth: 1200, ogImageHeight: 630, ogImageAlt: alt,
  twitterCard: 'summary_large_image', twitterImage: image, twitterImageAlt: alt,
})
</script>
<template><main class="shell section"><img src="/handheld.svg" width="64" height="64" :alt="site.name">
  <h1>{{ notFound }}</h1><p>The address may have changed.</p><p><a class="primary" href="/">{{ home }}</a></p>
</main></template>
