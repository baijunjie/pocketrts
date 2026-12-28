<script setup lang="ts">
import { PhArrowDown, PhArrowRight, PhCursorClick, PhFlagPennant, PhDeviceMobile, PhUsersThree } from '@phosphor-icons/vue'
import { principles, questions, siteNameParams } from '~~/shared/site'
const { locale, t } = useI18n()
useSitePageSeo('home')
const icons = { easy: PhCursorClick, mobile: PhDeviceMobile, friends: PhUsersThree }
</script>
<template>
  <div>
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
    <section id="vision" tabindex="-1" class="vision" aria-labelledby="vision-title"><div class="shell section">
      <div class="section-heading"><PhFlagPennant :size="28" weight="duotone"/><h2 id="vision-title">{{ t('visionTitle') }}</h2><span class="rule"/></div>
      <div class="vision-intro">
        <p>{{ t('visionIntro') }}</p>
        <p>{{ t('visionPlay') }}</p>
        <p><strong>{{ t('visionTagline') }}</strong></p>
      </div>
      <div class="ideas"><article v-for="idea in principles" :key="idea.key">
        <component :is="icons[idea.key]" :size="32" weight="duotone"/><h3>{{ t(idea.key) }}</h3><p>{{ t(idea.body) }}</p>
      </article></div>
    </div></section>
    <section class="section shell faq" aria-labelledby="faq-title">
      <div class="section-heading"><h2 id="faq-title">{{ t('faq') }}</h2><span class="rule"/></div>
      <details v-for="item in questions" :key="item.question">
        <summary>{{ t(item.question, siteNameParams(locale)) }}</summary><p>{{ t(item.answer) }}</p>
      </details>
    </section>
  </div>
</template>
