<script setup lang="ts">
import { PhCheck, PhCaretDown, PhGlobe, PhList, PhX } from '@phosphor-icons/vue'
import type { LocaleCode } from '~~/shared/locales'
import { siteNameParams } from '~~/shared/site'
const { t, locale, locales, localeProperties } = useI18n()
const localePath = useLocalePath()
const switchLocalePath = useSwitchLocalePath()
const preference = useLanguagePreference()
const menuOpen = defineModel<boolean>('menuOpen', { required: true })
const languageOpen = ref(false)
const header = ref<HTMLElement>()
const nav = ref<HTMLElement>()
const langButton = ref<HTMLButtonElement>()
const menuButton = ref<HTMLButtonElement>()
function close() {
  languageOpen.value = false
  menuOpen.value = false
}
function closeOnOutside(event: PointerEvent) {
  if (!header.value?.contains(event.target as Node)) close()
}
function closeOnEscape() {
  if (languageOpen.value) langButton.value?.focus()
  if (menuOpen.value) menuButton.value?.focus()
  close()
}
async function toggleNavigation() {
  menuOpen.value = !menuOpen.value
  await nextTick()
  if (menuOpen.value) {
    nav.value?.querySelector('a')?.focus()
  }
}
async function goToSection(id: string) {
  close()
  await nextTick()
  document.getElementById(id)?.focus({ preventScroll: true })
}
function selectLanguage(event: Event) {
  const code = (event.target as HTMLSelectElement).value as LocaleCode
  preference.value = code
  close()
  return navigateTo(switchLocalePath(code))
}
let mobile: MediaQueryList
onMounted(() => {
  mobile = window.matchMedia('(max-width: 590px)')
  mobile.addEventListener('change', close)
  document.addEventListener('pointerdown', closeOnOutside)
})
onBeforeUnmount(() => {
  mobile?.removeEventListener('change', close)
  document.removeEventListener('pointerdown', closeOnOutside)
})
const route = useRoute()
watch(() => route.fullPath, close)
</script>
<template>
  <header ref="header" class="site-header" @keydown.esc="closeOnEscape" @focusout="!header?.contains($event.relatedTarget as Node) && close()">
    <div class="shell header-inner">
      <a :href="localePath('/') + '#top'" :aria-label="t('home', siteNameParams(locale))"><BrandMark /></a>
      <div class="nav-wrap">
        <nav id="site-nav" ref="nav" :aria-label="t('menu')" :class="{ visible: menuOpen }">
          <a :href="localePath('/') + '#games'" @click="goToSection('games')">{{ t('games') }}</a>
          <a :href="localePath('/') + '#vision'" @click="goToSection('vision')">{{ t('vision') }}</a>
          <NuxtLink :to="localePath('/packages/')" @click="close">{{ t('packagesTitle') }}</NuxtLink>
        </nav>
        <div class="lang-wrap">
          <button ref="langButton" class="lang-button desktop-language" aria-controls="languages" :aria-label="`${t('language')} · ${localeProperties.name}`" :aria-expanded="languageOpen" @click="languageOpen = !languageOpen">
            <PhGlobe :size="17" /><bdi>{{ localeProperties.name }}</bdi><PhCaretDown :size="12" />
          </button>
          <div v-show="languageOpen" id="languages" class="lang-menu">
            <NuxtLink v-for="item in locales" :key="item.code" :to="switchLocalePath(item.code)" :prefetch="false" :lang="item.language" :hreflang="item.language" :aria-current="item.code === locale ? 'page' : undefined" @click="preference = item.code; closeOnEscape()">
              <bdi :dir="item.dir">{{ item.name }}</bdi>
              <PhCheck v-if="item.code === locale" :size="15" />
            </NuxtLink>
          </div>
          <label class="lang-button mobile-language">
            <PhGlobe :size="17" aria-hidden="true" /><bdi aria-hidden="true">{{ localeProperties.name }}</bdi><PhCaretDown :size="12" aria-hidden="true" />
            <select :value="locale" :aria-label="t('language')" @focus="close" @change="selectLanguage">
              <option v-for="item in locales" :key="item.code" :value="item.code" :lang="item.language" :dir="item.dir">{{ item.name }}</option>
            </select>
          </label>
        </div>
        <button ref="menuButton" class="menu-button" :aria-label="t('menu')" aria-controls="site-nav" :aria-expanded="menuOpen" @click="toggleNavigation">
          <component :is="menuOpen ? PhX : PhList" :size="22"/>
        </button>
      </div>
    </div>
  </header>
</template>
