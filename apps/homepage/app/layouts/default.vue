<script setup lang="ts">
import { PhArrowUp } from '@phosphor-icons/vue'

const { t } = useI18n()
const localePath = useLocalePath()
const menuOpen = ref(false)
</script>

<template>
  <div id="top">
    <a class="skip" href="#main" :inert="menuOpen">{{ t('skip') }}</a>
    <SiteHeader v-model:menu-open="menuOpen" />
    <main id="main" tabindex="-1" :inert="menuOpen"><slot /></main>
    <footer :inert="menuOpen">
      <div class="shell foot">
        <a :href="localePath('/') + '#top'" :aria-label="t('home')"><BrandMark /></a>
        <a class="back" href="#top">{{ t('top') }} <PhArrowUp :size="15" /></a>
      </div>
    </footer>
  </div>
</template>
