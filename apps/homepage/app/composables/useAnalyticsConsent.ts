type Consent = 'granted' | 'denied'

const consentCookie = 'pocketrts_analytics_consent_v2'
const legacyCookie = 'pocketrts_analytics_consent'
const consentMaxAge = 60 * 60 * 24 * 365

export function useAnalyticsConsent() {
  const app = useNuxtApp()
  const { analyticsEnabled, analyticsCookieDomain } = useRuntimeConfig().public
  const cookieDomain = import.meta.client ? domainForHost(analyticsCookieDomain, location.hostname) : ''
  const { initialize, enableAnalytics, disableAnalytics } = useGtag()
  const lastStoredConsent = useState<Consent | null | undefined>('analyticsConsent', () => undefined)
  const open = useState('analyticsConsentOpen', () => false)
  const opener = useState<HTMLElement | null>('analyticsConsentOpener', () => null)
  const focusRequests = useState('analyticsConsentFocusRequests', () => 0)

  function writeConsent(value: Consent) {
    const domainAttribute = cookieDomain ? `; Domain=${cookieDomain}` : ''
    const secure = location.protocol === 'https:' ? '; Secure' : ''
    setCookie(`${consentCookie}=${value}; Path=/; SameSite=Lax; Max-Age=${consentMaxAge}${domainAttribute}${secure}`)
  }

  function applyConsent(value: Consent | null) {
    if (value === 'granted') {
      enableAnalytics()
      // The tag belongs to the app so removing the prompt does not remove the script.
      app.runWithContext(() => initialize())
    } else {
      disableAnalytics()
      removeAnalyticsCookies()
    }
  }

  function syncConsent() {
    const stored = readConsent()
    if (stored === undefined || lastStoredConsent.value === stored) return
    lastStoredConsent.value = stored
    open.value = stored === null
    opener.value = null
    applyConsent(stored)
  }

  function forgetLegacyConsent() {
    if (cookieEntries()?.some(entry => entry.startsWith(`${legacyCookie}=`))) {
      setCookie(`${legacyCookie}=; Path=/; Max-Age=0`)
    }
  }

  function restore() {
    // Without a measurement ID nothing is collected, so there is nothing to ask about.
    if (!analyticsEnabled) return
    const entries = cookieEntries() ?? []
    if (!entries.some(entry => entry.startsWith(`${consentCookie}=`))
      && ['denied', '%22denied%22', '"denied"'].some(value => entries.includes(`${legacyCookie}=${value}`))) {
      writeConsent('denied')
    }
    syncConsent()
    if (lastStoredConsent.value === undefined) {
      open.value = true
      applyConsent(null)
    } else if (lastStoredConsent.value) {
      forgetLegacyConsent()
    }

    window.addEventListener('focus', syncConsent)
    window.addEventListener('pageshow', syncConsent)
    function syncWhenVisible() {
      if (document.visibilityState === 'visible') syncConsent()
    }
    document.addEventListener('visibilitychange', syncWhenVisible)
    window.cookieStore?.addEventListener('change', (event) => {
      if (event.changed.some(cookie => cookie.name === consentCookie)
        || event.deleted.some(cookie => cookie.name === consentCookie)) syncConsent()
    })
    // Cookie Store change events can omit replacements of an existing cookie.
    window.setInterval(syncWhenVisible, 1000)
  }

  function choose(value: Consent, returnTo: HTMLElement | null) {
    const focusTarget = opener.value ?? returnTo
    writeConsent(value)
    const stored = readConsent()
    if (stored !== undefined) lastStoredConsent.value = stored
    // Withdrawal applies immediately even if the browser blocks the cookie write.
    applyConsent(value === 'denied' ? 'denied' : stored ?? null)
    if (stored === value) forgetLegacyConsent()
    open.value = false
    focusTarget?.focus()
    opener.value = null
  }

  function reopen(event: MouseEvent) {
    opener.value = event.currentTarget as HTMLElement
    open.value = true
    focusRequests.value++
  }

  return { enabled: analyticsEnabled, open, focusRequests, restore, choose, reopen, shared: Boolean(cookieDomain) }
}

function domainForHost(configured: string, hostname: string) {
  const domain = configured.trim().toLowerCase().replace(/^\./, '')
  return domain && (hostname === domain || hostname.endsWith(`.${domain}`)) ? domain : ''
}

function readConsent(): Consent | null | undefined {
  const entries = cookieEntries()
  if (!entries) return
  if (entries.includes(`${consentCookie}=denied`)) return 'denied'
  return entries.includes(`${consentCookie}=granted`) ? 'granted' : null
}

function cookieEntries() {
  try {
    return document.cookie.split(';').map(entry => entry.trim())
  } catch {
    // An inaccessible cookie jar does not signal a changed choice.
  }
}

function setCookie(cookie: string) {
  try {
    document.cookie = cookie
  } catch {
    // Some browsers disallow cookie writes in restricted browsing contexts.
  }
}

function removeAnalyticsCookies() {
  // Analytics can set its cookies on a parent domain as well as on the current host.
  const names = (cookieEntries() ?? []).map(entry => entry.split('=')[0] ?? '')
    .filter(name => /^_ga(?:_|$)/.test(name))
  const labels = location.hostname.split('.')
  for (const name of names) {
    const expired = `${name}=; Max-Age=0; path=/`
    setCookie(expired)
    for (let index = 0; index < labels.length - 1; index++) {
      setCookie(`${expired}; domain=${labels.slice(index).join('.')}`)
    }
  }
}
