<script setup lang="ts">
import { PhArrowDown, PhArrowRight, PhArrowUp, PhCursorClick, PhFlagPennant, PhDeviceMobile, PhUsersThree } from '@phosphor-icons/vue'
import { principles, questions } from '~~/shared/site'
const { t } = useI18n()
useHomepageSeo()
const icons = { easy: PhCursorClick, mobile: PhDeviceMobile, friends: PhUsersThree }
</script>
<template>
  <div id="top">
    <a class="skip" href="#main">{{ t('skip') }}</a>
    <SiteHeader />
    <main id="main">
      <section class="hero" aria-labelledby="hero-title">
        <div class="shell hero-inner">
          <div class="hero-copy">
            <div class="genre"><i aria-hidden="true"/>{{ t('genre') }}</div>
            <h1 id="hero-title">{{ t('headline') }}<br><em>{{ t('accent') }}</em></h1>
            <p>{{ t('intro') }}</p>
            <div class="hero-actions">
              <a class="primary" href="#games">{{ t('browse') }} <PhArrowRight :size="18" weight="bold" /></a>
              <a class="secondary" href="#vision">{{ t('readVision') }} <PhArrowDown :size="15"/></a>
            </div>
          </div>
          <BattleMap/>
        </div>
      </section>
      <GameShowcase />
      <section id="vision" class="vision" aria-labelledby="vision-title"><div class="shell section">
        <div class="section-heading"><PhFlagPennant :size="28" weight="duotone"/><h2 id="vision-title">{{ t('visionTitle') }}</h2><span class="rule"/></div>
        <div class="ideas"><article v-for="idea in principles" :key="idea.key">
          <component :is="icons[idea.key]" :size="32" weight="duotone"/><h3>{{ t(idea.key) }}</h3><p>{{ t(idea.body) }}</p>
        </article></div>
      </div></section>
      <section class="section shell faq" aria-labelledby="faq-title">
        <div class="section-heading"><h2 id="faq-title">{{ t('faq') }}</h2><span class="rule"/></div>
        <details v-for="item in questions" :key="item.question">
          <summary>{{ t(item.question) }}</summary><p>{{ t(item.answer) }}</p>
        </details>
      </section>
    </main>
    <footer><div class="shell foot"><a href="#top" :aria-label="t('home')"><BrandMark/></a><a class="back" href="#top">{{ t('top') }} <PhArrowUp :size="15"/></a></div></footer>
  </div>
</template>
