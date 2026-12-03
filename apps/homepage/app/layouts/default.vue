<script setup lang="ts">
import { PhArrowUp } from '@phosphor-icons/vue'
import { site, siteNameParams } from '~~/shared/site'
import { repository } from '~~/shared/packages'

const { locale, t } = useI18n()
const localePath = useLocalePath()
const menuOpen = ref(false)
const { enabled: analyticsEnabled, open, reopen } = useAnalyticsConsent()
</script>

<template>
  <div id="top">
    <a class="skip" href="#main" :inert="menuOpen">{{ t('skip') }}</a>
    <SiteHeader v-model:menu-open="menuOpen" />
    <main id="main" tabindex="-1" :inert="menuOpen"><slot /></main>
    <AnalyticsConsent v-if="analyticsEnabled && !menuOpen" />
    <footer :inert="menuOpen">
      <div class="shell foot">
        <div class="footer-brand">
          <a :href="localePath('/') + '#top'" :aria-label="t('home', siteNameParams(locale))"><BrandMark /></a>
          <small dir="ltr">© {{ site.copyrightYear }} {{ site.operator }}</small>
        </div>
        <div class="footer-actions">
          <a class="back github-link" :href="repository" aria-label="GitHub">
            <img src="/art/github-invertocat-white.svg" width="24" height="24" alt="">
          </a>
          <button v-if="analyticsEnabled" type="button" class="back" data-analytics-settings :aria-expanded="open" @click="reopen">
            {{ t('footerAnalyticsSettings') }}
          </button>
          <a class="back" href="#top">{{ t('top') }} <PhArrowUp :size="15" /></a>
        </div>
      </div>
    </footer>
  </div>
</template>
