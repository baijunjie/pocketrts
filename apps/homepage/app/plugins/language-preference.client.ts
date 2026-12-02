import { defaultLocale, locales } from '~~/shared/locales'

export default defineNuxtPlugin((app) => {
  const preference = useLanguagePreference()
  const route = useRoute()
  app.hook('app:mounted', async () => {
    if (preference.value === 'pt-BR') {
      preference.value = 'pt'
    }
    const code = preference.value
    if (route.path === '/' && code && code !== defaultLocale && locales.some(locale => locale.code === code)) {
      await app.$i18n.setLocale(code)
    }
  })
})
