<script setup lang="ts">
import { PhArrowUp } from '@phosphor-icons/vue'
import { site } from '~~/shared/site'

const { t } = useI18n()
const localePath = useLocalePath()
const menuOpen = ref(false)
const { open, reopen } = useAnalyticsConsent()
</script>

<template>
  <div id="top">
    <a class="skip" href="#main" :inert="menuOpen">{{ t('skip') }}</a>
    <SiteHeader v-model:menu-open="menuOpen" />
    <main id="main" tabindex="-1" :inert="menuOpen"><slot /></main>
    <footer :inert="menuOpen">
      <div class="shell foot">
        <div class="footer-brand">
          <a :href="localePath('/') + '#top'" :aria-label="t('home')"><BrandMark /></a>
          <small dir="ltr">© {{ site.copyrightYear }} {{ site.operator }}</small>
        </div>
        <div class="footer-actions">
          <button type="button" class="back" data-analytics-settings :aria-expanded="open" @click="reopen">
            {{ t('footerAnalyticsSettings') }}
          </button>
          <a class="back" href="#top">{{ t('top') }} <PhArrowUp :size="15" /></a>
        </div>
      </div>
    </footer>
    <AnalyticsConsent v-if="!menuOpen" />
  </div>
</template>
