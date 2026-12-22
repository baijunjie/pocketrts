<script setup lang="ts">
import type { PackageEntry } from '~~/shared/packages'
import { PhArrowSquareOut, PhChartBar, PhCursor, PhArrowsClockwise, PhSpeakerHigh, PhShield, PhCube, PhGitBranch, PhGridFour, PhPersonSimpleRun, PhUsersThree } from '@phosphor-icons/vue'
import type { Component } from 'vue'

const { t } = useI18n()
useSitePageSeo('packages')
const { packages: entries, packageDemos: demos } = useRuntimeConfig().public
const packages = entries as PackageEntry[]
const icons: Record<string, Component> = { net: PhUsersThree, lockstep: PhGitBranch, determinism: PhCube, grid: PhGridFour, three: PhPersonSimpleRun,
  units: PhShield, input: PhCursor, sync: PhArrowsClockwise, audio: PhSpeakerHigh, measure: PhChartBar }
</script>

<template>
  <div class="package-page shell">
    <h1>{{ t('packagesTitle') }}</h1>
    <p class="package-intro">{{ t('packagesIntro') }}</p>
    <div class="package-grid">
      <article v-for="pkg in packages" :id="pkg.id" :key="pkg.id" class="package-card">
        <component :is="icons[pkg.id] ?? PhCube" :size="28" weight="duotone" aria-hidden="true" />
        <h2 dir="ltr">{{ pkg.name }}</h2>
        <p>{{ t(pkg.description) }}</p>
        <dl v-if="pkg.levels.length" class="package-levels">
          <div v-for="level in pkg.levels" :key="level.path">
            <dt>{{ t(level.label) }}</dt>
            <dd><code dir="ltr">{{ level.path }}</code></dd>
          </div>
        </dl>
        <div class="package-links">
          <a :href="pkg.npm">npm <PhArrowSquareOut aria-hidden="true" /></a>
          <a :href="pkg.source">{{ t('sourceCode') }} <PhArrowSquareOut aria-hidden="true" /></a>
        </div>
        <template v-if="demos.includes(pkg.demo)">
          <p v-if="pkg.hint" class="demo-hint">{{ t(pkg.hint) }}</p>
          <div class="package-actions">
            <a class="launch" :href="pkg.path" target="_blank" rel="noopener" :aria-label="t('tryDemo') + ' · ' + pkg.name + ' · ' + t('openDemo')">
              {{ t('tryDemo') }} <PhArrowSquareOut aria-hidden="true" />
            </a>
            <a :href="pkg.local">{{ t('runLocally') }}</a>
          </div>
        </template>
        <p v-else class="demo-hint">{{ t('demoPending') }}</p>
      </article>
    </div>
  </div>
</template>

<style scoped>
.package-page { padding-block: clamp(40px, 7vw, 88px) }
.package-page h1 { font-size: clamp(38px, 6vw, 72px); max-width: 18ch; margin: 0 }
.package-intro { max-width: 62ch; margin-block: 16px 36px; line-height: 1.6 }
.package-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px }
.package-card { min-width: 0; background: #fdfdf7; border: 1px solid var(--line); border-top: 3px solid #678266; border-radius: 4px; padding: clamp(16px, 3vw, 32px) }
.package-card > svg { color: #476647 }
.package-card h2 { text-align: match-parent; font: 650 clamp(17px, 2.2vw, 25px)/1.3 var(--mono); margin-block: 15px 10px; overflow-wrap: anywhere }
.package-card p { line-height: 1.6 }
.package-levels { display: grid; gap: 10px; margin-block-start: 16px; line-height: 1.45 }
.package-levels dt { font-weight: 600 }
.package-levels dd { margin: 0; overflow-wrap: anywhere }
.package-levels code { font: 14px var(--mono); color: #476647; unicode-bidi: isolate }
.package-links, .package-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 18px; margin-block-start: 16px }
.package-links:empty { display: none }
.package-card a { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; font-size: 14px }
.package-card a { text-decoration: underline; text-underline-offset: 3px }
.package-card a.launch { text-decoration: none; background: var(--night); color: var(--paper); border: 0; border-radius: 4px; padding: 10px 14px }
.demo-hint { margin-top: 18px; color: #536053; font-size: 14px }
@media (max-width: 720px) { .package-grid { grid-template-columns: 1fr } }
</style>
