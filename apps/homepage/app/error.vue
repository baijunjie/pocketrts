<script setup lang="ts">
import type { NuxtError } from '#app'
import { defaultLocale, homePath, locales } from '~~/shared/locales'
import { siteNameParams } from '~~/shared/site'
const props = defineProps<{ error: NuxtError }>()
const { t } = useI18n()
const route = useRoute()
const code = computed(() => locales.find(l => l.code === route.path.split('/')[1])?.code ?? defaultLocale)
const title = computed(() => t(props.error.statusCode === 404 ? 'notFound' : 'loadError', {}, { locale: code.value }))
useSeoMeta({ title, robots: 'noindex, nofollow' })
useHead(() => ({ htmlAttrs: { lang: code.value, dir: code.value === 'ar' ? 'rtl' : 'ltr' } }))
</script>
<template><main class="shell section"><h1>{{ title }}</h1><a class="primary" :href="homePath(code)">{{ t('home', siteNameParams(code), { locale: code }) }}</a></main></template>
