<script setup lang="ts">
const { t } = useI18n()
const { open, focusRequests, choose } = useAnalyticsConsent()
const panel = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null
let pressedUnfocused = false
let resize: ResizeObserver | undefined

watch(focusRequests, () => panel.value?.focus(), { flush: 'post' })

function rememberFocus(event: FocusEvent) {
  const from = event.relatedTarget
  if (from instanceof HTMLElement && !panel.value?.contains(from)) previousFocus = from
}

function pressing(event: PointerEvent) {
  pressedUnfocused = event.currentTarget !== document.activeElement
}

function answer(value: 'granted' | 'denied') {
  const settings = document.querySelector<HTMLElement>('[data-analytics-settings]')
  const returnTo = previousFocus?.isConnected ? previousFocus : settings
  choose(value, pressedUnfocused ? null : returnTo)
  previousFocus = null
  pressedUnfocused = false
}

// Keep focused content and the footer reachable above the fixed prompt.
function clearInset() {
  resize?.disconnect()
  document.documentElement.style.removeProperty('--analytics-consent-inset')
}

watch(panel, (element) => {
  clearInset()
  if (!element) return
  resize = new ResizeObserver(() => {
    const gap = window.innerHeight - element.getBoundingClientRect().bottom
    document.documentElement.style.setProperty('--analytics-consent-inset', `${element.offsetHeight + 2 * gap}px`)
  })
  resize.observe(element)
})
onBeforeUnmount(clearInset)
</script>

<template>
  <section v-if="open" ref="panel" class="analytics-consent" :aria-label="t('consentLabel')"
    aria-describedby="analytics-consent-description" tabindex="-1" @focusin="rememberFocus">
    <p id="analytics-consent-description">{{ t('consentBody') }}</p>
    <p>
      <a href="https://policies.google.com/privacy" target="_blank" rel="noopener noreferrer">
        Google · {{ t('privacyTitle') }}
      </a>
    </p>
    <div class="analytics-consent-actions">
      <button type="button" class="consent-button" @pointerdown="pressing"
        @keydown="pressedUnfocused = false" @click="answer('granted')">
        {{ t('consentAllow') }}
      </button>
      <button type="button" class="consent-button" @pointerdown="pressing"
        @keydown="pressedUnfocused = false" @click="answer('denied')">
        {{ t('consentDecline') }}
      </button>
    </div>
  </section>
</template>
