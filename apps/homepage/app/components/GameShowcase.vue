<script setup lang="ts">
import { PhArrowUpRight, PhGameController } from '@phosphor-icons/vue'
import { site } from '~~/shared/site'
const { t } = useI18n()
</script>
<template>
  <section id="games" tabindex="-1" class="games section shell" aria-labelledby="games-title">
    <div class="section-heading"><PhGameController :size="28" weight="duotone"/><h2 id="games-title">{{ t('showcase') }}</h2><span class="rule"/></div>
    <article class="game-card">
      <div class="game-art">
        <img src="/art/pocket-war-icon.png" width="512" height="512" loading="lazy" alt="">
      </div>
      <div class="game-info">
        <span class="status"><i/>{{ t('status') }}</span>
        <h3>{{ site.game.name }}</h3>
        <p>{{ t('gameIntroduction') }}</p>
        <a class="project-link" :href="site.game.url" target="_blank" rel="noopener noreferrer">{{ t('startGame') }} <PhArrowUpRight :size="16" weight="bold"/></a>
      </div>
    </article>
  </section>
</template>
