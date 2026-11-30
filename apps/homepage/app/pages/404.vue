<script setup lang="ts">
import copy from '~~/i18n/locales/en'
import { site } from '~~/shared/site'
defineI18nRoute(false)
definePageMeta({ layout: false })
const image = site.origin + '/og-image-en.png'
const alt = [site.name, copy.headline + ' ' + copy.accent, copy.mapAlt].join(' — ')
useHead({ htmlAttrs: { lang: 'en', dir: 'ltr' } })
useSeoMeta({
  title: 'Page not found · Pocket RTS', robots: 'noindex, nofollow', ogType: 'website',
  ogImage: image, ogImageWidth: 1200, ogImageHeight: 630, ogImageAlt: alt,
  twitterCard: 'summary_large_image', twitterImage: image, twitterImageAlt: alt,
})
</script>
<template><main class="shell section"><img src="/handheld.svg" width="64" height="64" alt="Pocket RTS">
  <h1>{{ copy.notFound }}</h1><p>The address may have changed.</p><p><a class="primary" href="/">{{ copy.home }}</a></p>
</main></template>
