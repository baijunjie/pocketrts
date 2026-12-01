export default defineNuxtPlugin((app) => {
  const route = useRoute()
  const { restore } = useAnalyticsConsent()
  app.hook('app:mounted', () => {
    if (route.meta.layout !== false) restore()
  })
})
