<script setup lang="ts">
import { PhCheck, PhCaretDown, PhGlobe, PhList, PhX } from '@phosphor-icons/vue'
const { t, locale, locales, localeProperties } = useI18n()
const switchLocalePath = useSwitchLocalePath()
const expanded = ref<'language' | 'menu' | null>(null)
const header = ref<HTMLElement>()
const langButton = ref<HTMLButtonElement>()
const menuButton = ref<HTMLButtonElement>()
function closeOnOutside(event: PointerEvent) {
  if (!header.value?.contains(event.target as Node)) expanded.value = null
}
function closeOnEscape() {
  if (expanded.value === 'language') langButton.value?.focus()
  if (expanded.value === 'menu') menuButton.value?.focus()
  expanded.value = null
}
onMounted(() => document.addEventListener('pointerdown', closeOnOutside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeOnOutside))
const route = useRoute()
watch(() => route.fullPath, () => { expanded.value = null })
</script>
<template>
  <header ref="header" class="site-header" @keydown.esc="closeOnEscape" @focusout="!header?.contains($event.relatedTarget as Node) && (expanded = null)">
    <div class="shell header-inner">
      <a href="#top" :aria-label="t('home')"><BrandMark /></a>
      <div class="nav-wrap">
        <nav id="site-nav" :aria-label="t('menu')" :class="{ visible: expanded === 'menu' }">
          <a href="#games" @click="expanded = null">{{ t('games') }}</a><a href="#vision" @click="expanded = null">{{ t('vision') }}</a>
        </nav>
        <div class="lang-wrap">
          <button ref="langButton" class="lang-button" aria-controls="languages" :aria-label="`${t('language')} · ${localeProperties.name}`" :aria-expanded="expanded === 'language'" @click="expanded = expanded === 'language' ? null : 'language'">
            <PhGlobe :size="17" /><bdi>{{ localeProperties.name }}</bdi><PhCaretDown :size="12" />
          </button>
          <div v-if="expanded === 'language'" id="languages" class="lang-menu">
            <a v-for="item in locales" :key="item.code" :href="switchLocalePath(item.code)" :lang="item.language" :hreflang="item.language" :aria-current="item.code === locale ? 'page' : undefined">
              <bdi :dir="item.dir">{{ item.name }}</bdi>
              <PhCheck v-if="item.code === locale" :size="15" />
            </a>
          </div>
        </div>
        <button ref="menuButton" class="menu-button" :aria-label="t('menu')" aria-controls="site-nav" :aria-expanded="expanded === 'menu'" @click="expanded = expanded === 'menu' ? null : 'menu'">
          <component :is="expanded === 'menu' ? PhX : PhList" :size="22"/>
        </button>
      </div>
    </div>
  </header>
</template>
