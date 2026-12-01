type Consent = 'granted' | 'denied'

export function useAnalyticsConsent() {
  const app = useNuxtApp()
  const consent = useCookie<Consent | null>('pocketrts_analytics_consent', {
    path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax',
  })
  const { initialize, enableAnalytics, disableAnalytics } = useGtag()
  const open = useState('analyticsConsentOpen', () => false)
  const opener = useState<HTMLElement | null>('analyticsConsentOpener', () => null)
  const focusRequests = useState('analyticsConsentFocusRequests', () => 0)

  function load() {
    enableAnalytics()
    // The tag belongs to the app so removing the prompt does not remove the script.
    app.runWithContext(() => initialize())
  }

  function restore() {
    watch(consent, (value) => {
      open.value = value !== 'granted' && value !== 'denied'
      if (value === 'granted') {
        load()
      } else {
        disableAnalytics()
        removeAnalyticsCookies()
      }
    }, { immediate: true })
  }

  function choose(value: Consent, returnTo: HTMLElement | null) {
    consent.value = value
    open.value = false
    const focusTarget = opener.value ?? returnTo
    focusTarget?.focus()
    opener.value = null
  }

  function reopen(event: MouseEvent) {
    opener.value = event.currentTarget as HTMLElement
    open.value = true
    focusRequests.value++
  }

  return { open, focusRequests, restore, choose, reopen }
}

function removeAnalyticsCookies() {
  // Analytics can set its cookies on a parent domain as well as on the current host.
  const names = document.cookie.split(';').map(entry => entry.split('=')[0]?.trim() ?? '')
    .filter(name => /^_ga(?:_|$)/.test(name))
  const labels = location.hostname.split('.')
  for (const name of names) {
    const expired = `${name}=; Max-Age=0; path=/`
    document.cookie = expired
    for (let index = 0; index < labels.length - 1; index++) {
      document.cookie = `${expired}; domain=${labels.slice(index).join('.')}`
    }
  }
}
