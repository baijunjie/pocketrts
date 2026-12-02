<script setup lang="ts">
import { site } from '~~/shared/site'

const { t } = useI18n()
const { open, focusRequests, choose, shared } = useAnalyticsConsent()
const panel = ref<HTMLElement | null>(null)
let previousFocus: HTMLElement | null = null
let pressedUnfocused = false
let answeredLocally = false
let resize: ResizeObserver | undefined

watch(focusRequests, () => panel.value?.focus(), { flush: 'post' })

watch(open, (isOpen) => {
  if (isOpen) return
  if (!answeredLocally && panel.value?.contains(document.activeElement)) {
    focusAfterClose()?.focus()
  }
  previousFocus = null
  answeredLocally = false
})

function rememberFocus(event: FocusEvent) {
  const from = event.relatedTarget
  if (from instanceof HTMLElement && !panel.value?.contains(from)) previousFocus = from
}

function pressing(event: PointerEvent) {
  pressedUnfocused = event.currentTarget !== document.activeElement
}

function focusAfterClose() {
  return previousFocus?.isConnected
    ? previousFocus
    : document.querySelector<HTMLElement>('[data-analytics-settings]')
}

function answer(value: 'granted' | 'denied') {
  answeredLocally = true
  choose(value, pressedUnfocused ? null : focusAfterClose())
  pressedUnfocused = false
}

function clearInset() {
  resize?.disconnect()
  document.documentElement.style.removeProperty('--analytics-consent-inset')
}

watch(panel, (element) => {
  clearInset()
  if (!element) return
  resize = new ResizeObserver(() => {
    // Account for the part of the viewport the sticky prompt can cover when scrolling to a target.
    document.documentElement.style.setProperty('--analytics-consent-inset',
      `calc(${element.offsetHeight}px + var(--analytics-consent-gap))`)
  })
  resize.observe(element)
})
onBeforeUnmount(clearInset)
</script>

<template>
  <section v-if="open" ref="panel" class="analytics-consent" :aria-label="t('consentLabel')"
    aria-describedby="analytics-consent-description" tabindex="-1" @focusin="rememberFocus">
    <p id="analytics-consent-description">
      {{ t(shared ? 'consentSharedQuestion' : 'consentQuestion', { siteName: site.name }) }} {{ t('consentBody') }}
    </p>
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
