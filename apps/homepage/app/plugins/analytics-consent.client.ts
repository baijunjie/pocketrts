export default defineNuxtPlugin(() => {
  const route = useRoute()
  const { restore } = useAnalyticsConsent()
  // A lazy layout can still be hydrating when the root app mounts.
  onNuxtReady(() => {
    if (route.meta.layout !== false) restore()
  })
})
