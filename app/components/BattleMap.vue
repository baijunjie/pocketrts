<script setup lang="ts">
import { PhCompass, PhMapTrifold } from '@phosphor-icons/vue'
const { t } = useI18n()
</script>
<template>
  <figure class="map-panel">
    <div class="map-picture">
      <img src="/art/battle.webp" srcset="/art/battle-small.webp 720w, /art/battle.webp 1536w" sizes="(max-width: 780px) 94vw, (max-width: 1300px) 50vw, 650px" width="1536" height="1024" fetchpriority="high" :alt="t('mapAlt')">
      <span v-for="corner in ['tl','tr','bl','br']" :key="corner" :class="['corner', corner]" aria-hidden="true"/>
    </div>
    <figcaption><span><PhMapTrifold :size="15"/>{{ t('map') }}</span><PhCompass :size="17" aria-hidden="true"/></figcaption>
  </figure>
</template>
