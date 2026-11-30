<script setup lang="ts">
import { PhArrowUpRight, PhGameController } from '@phosphor-icons/vue'
import { site } from '~~/shared/site'
const { t } = useI18n()
</script>
<template>
  <section id="games" tabindex="-1" class="games section shell" aria-labelledby="games-title">
    <div class="section-heading"><PhGameController :size="28" weight="duotone"/><h2 id="games-title">{{ t('showcase') }}</h2><span class="rule"/></div>
    <article class="game-card">
      <div class="game-art" aria-hidden="true">
        <div class="blueprint-frame"></div>
        <svg class="cartridge" viewBox="0 0 144 120" fill="none" shape-rendering="crispEdges">
          <path fill="#15272a" d="M35 19h74v8h7v83H35z"/><path fill="#86a8a5" d="M29 12h72v6h7v84H29z"/><path fill="#d3ddd0" d="M29 12h72v6H34v79h-5z"/><path fill="#536f75" d="M34 84h69v13H34z"/><path fill="#476367" d="M39 24h57v52H39z"/><path fill="#c8d0b8" d="M41 26h53v46H41z"/><path fill="#9fac98" d="M41 65h53v7H41z"/><path fill="#364d4d" d="M55 37h4v27h-4z"/><path fill="#a85436" d="M59 35h18v4h7v4h-7v5H59z"/><path fill="#e0955e" d="M59 35h18v4H59z"/><path fill="#43595f" d="M77 84h3v13h-3zm7 0h3v13h-3zm7 0h3v13h-3z"/><path fill="#d0d8c6" d="M36 79h20v2H36z"/>
        </svg>
      </div>
      <div class="game-info">
        <span class="status"><i/>{{ t('status') }}</span>
        <h3>{{ site.game.name }}</h3>
        <p>{{ t('placeholder') }}</p>
        <a class="project-link" :href="site.game.url" target="_blank" rel="noopener noreferrer">{{ t('gameSite') }} <PhArrowUpRight :size="16" weight="bold"/></a>
      </div>
    </article>
  </section>
</template>
