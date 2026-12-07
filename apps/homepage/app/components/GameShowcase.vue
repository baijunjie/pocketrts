<script setup lang="ts">
import { PhArrowUpRight, PhGameController } from '@phosphor-icons/vue'
import { parseGameCard, type GameCard } from '~~/shared/game-card'
import { locales } from '~~/shared/locales'
import { site } from '~~/shared/site'

const { locale, t } = useI18n()
const cards = shallowRef<{ source: string; card: GameCard }[]>([])
const status = ref<'gamesLoading' | 'gamesUnavailable'>()

onMounted(async () => {
  status.value = 'gamesLoading'
  const results = await Promise.allSettled(site.gameSites.map(async source => {
    const base = new URL(source)
    const response = await fetch(new URL('game-card.json', base), {
      credentials: 'omit',
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) throw new Error(`Game card request failed: ${response.status}`)
    return { source, card: parseGameCard(await response.json(), base) }
  }))
  cards.value = results.flatMap(result => result.status === 'fulfilled' ? [result.value] : [])
  status.value = cards.value.length ? undefined : 'gamesUnavailable'
})

const games = computed(() => cards.value.flatMap(({ source, card }) => {
  const language = card.locales.has(locale.value) ? locale.value : card.defaultLocale
  const copy = card.locales.get(language)
  const direction = locales.find(item => item.code === language)?.dir ?? 'auto'
  return copy ? [{ ...card, source, language, direction, copy }] : []
}))
</script>
<template>
  <section id="games" tabindex="-1" class="games section shell" aria-labelledby="games-title">
    <div class="section-heading"><PhGameController :size="28" weight="duotone"/><h2 id="games-title">{{ t('showcase') }}</h2><span class="rule"/></div>
    <noscript>{{ t('gamesUnavailable') }}</noscript>
    <p v-if="status" role="status">{{ t(status) }}</p>
    <article v-for="game in games" :key="game.source" class="game-card" :lang="game.language" :dir="game.direction">
      <div v-if="game.image || game.icon || game.logo" class="game-art">
        <img v-if="game.image" class="game-screenshot" v-bind="game.image" loading="lazy" :alt="game.copy.imageAlt ?? ''">
        <div v-if="game.icon || game.logo" class="game-art-brand" aria-hidden="true" dir="ltr">
          <img v-if="game.icon" class="game-art-icon" v-bind="game.icon" loading="lazy" alt="">
          <img v-if="game.logo" class="game-art-wordmark" v-bind="game.logo" loading="lazy" alt="">
        </div>
      </div>
      <div class="game-info">
        <span v-if="game.copy.status" class="status"><i aria-hidden="true"/><span>{{ game.copy.status }}</span></span>
        <h3>{{ game.copy.name }}</h3>
        <p>{{ game.copy.description }}</p>
        <div class="game-actions">
          <a class="primary" :href="game.copy.url" target="_blank" rel="noopener noreferrer">
            <span>{{ game.copy.playLabel }}</span>
            <PhArrowUpRight :size="16" weight="bold" aria-hidden="true"/>
          </a>
          <a class="game-website" :href="game.source" :lang="locale" dir="auto" target="_blank" rel="noopener noreferrer">
            <span>{{ t('officialWebsite') }}</span>
            <PhArrowUpRight :size="16" weight="bold" aria-hidden="true"/>
          </a>
        </div>
      </div>
    </article>
  </section>
</template>
