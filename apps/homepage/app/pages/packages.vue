<script setup lang="ts">
import { examples, type PackageEntry } from '~~/shared/packages'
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
    <a :href="examples">{{ t('integrationExamples') }} <PhArrowSquareOut aria-hidden="true" /></a>
    <ul class="package-index">
      <li v-for="pkg in packages" :key="pkg.id">
        <a :href="'#' + pkg.id">
          <component :is="icons[pkg.id] ?? PhCube" :size="18" weight="duotone" aria-hidden="true" />
          <bdi>{{ pkg.id }}</bdi>
        </a>
      </li>
    </ul>
    <div class="package-grid">
      <article v-for="pkg in packages" :id="pkg.id" :key="pkg.id" tabindex="-1" class="package-card">
        <h2>
          <component :is="icons[pkg.id] ?? PhCube" :size="28" weight="duotone" aria-hidden="true" />
          <bdi dir="ltr">{{ pkg.name }}</bdi>
        </h2>
        <p>{{ t(pkg.description) }}</p>
        <div v-if="demos.includes(pkg.demo)" class="demo">
          <p v-if="pkg.hint" :id="pkg.id + '-hint'" class="demo-hint">{{ t(pkg.hint) }}</p>
          <div class="package-actions">
            <a class="launch" :href="pkg.path" target="_blank" rel="noopener"
              :aria-describedby="pkg.hint ? pkg.id + '-hint' : undefined"
              :aria-label="t('tryDemo') + ' · ' + pkg.name + ' · ' + t('openDemo')">
              {{ t('tryDemo') }} <PhArrowSquareOut aria-hidden="true" />
            </a>
            <a :href="pkg.local" :aria-label="t('runLocally') + ' · ' + pkg.name">{{ t('runLocally') }}</a>
          </div>
        </div>
        <p v-else class="demo-hint">{{ t('demoPending') }}</p>
        <details v-if="pkg.levels.length">
          <summary>{{ t('packageImports') }}</summary>
          <dl class="package-levels">
            <div v-for="level in pkg.levels" :key="level.path">
              <dt>{{ t(level.label) }}</dt>
              <dd><code dir="ltr">{{ level.path }}</code></dd>
            </div>
          </dl>
        </details>
        <div class="package-links">
          <a :href="pkg.source" :aria-label="t('sourceCode') + ' · ' + pkg.name">{{ t('sourceCode') }} <PhArrowSquareOut aria-hidden="true" /></a>
          <a :href="pkg.npm" :aria-label="'npm · ' + pkg.name">npm <PhArrowSquareOut aria-hidden="true" /></a>
        </div>
      </article>
    </div>
  </div>
</template>

<style scoped>
.package-page { padding-block: clamp(36px, 5vw, 68px); overflow-wrap: anywhere }
.package-page h1 { font-size: clamp(38px, 6vw, 72px); max-width: 18ch; margin: 0 }
.package-intro { max-width: 70ch; margin-block-start: 16px; line-height: 1.6 }
.package-page a { display: inline-flex; align-items: center; gap: 6px; font-weight: 600; font-size: 14px; min-height: 44px; text-decoration: underline; text-underline-offset: 3px }
.package-page svg { flex: none }
.package-page a:hover { color: #355b37 }
.package-index { display: flex; flex-wrap: wrap; list-style: none; padding: 0; margin-block: 12px 24px; gap: 4px 8px }
.package-index a { font-family: var(--mono); text-decoration: none; padding-inline: 8px; border-radius: 3px }
.package-index a:hover, .package-index a:focus-visible { background: var(--lime); color: var(--ink) }
.package-grid { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 16px }
.package-card {
  display: flex; flex-direction: column; min-width: 0; background: #fdfdf7; scroll-margin-block-start: 16px;
  border: 1px solid var(--line); border-top: 3px solid #678266; border-radius: 4px;
  padding: clamp(16px, 2.5vw, 28px); padding-block-end: 10px
}
.package-card:target { border-color: #476647; box-shadow: 0 0 0 2px #678266 }
.package-card h2 { display: flex; align-items: center; gap: 12px; font: 650 clamp(16px, 2vw, 24px)/1.3 var(--mono); letter-spacing: -.035em; margin-block-end: 12px }
.package-card h2 svg, .package-index svg { color: #476647 }
.package-card p { line-height: 1.55 }
.demo { margin-block: 16px; padding: 14px; border-radius: 4px; background: #e9eddf }
.demo-hint { margin-block-end: 12px; color: #354935; font-size: 15px }
.package-links, .package-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 4px 18px }
.package-links { margin-block-start: auto; border-block-start: 1px solid var(--line); padding-block-start: 6px }
.package-card a.launch { text-decoration: none; background: var(--night); color: var(--paper); border-radius: 4px; padding: 10px 14px }
.package-card a.launch:hover { color: var(--lime) }
.package-card details { border-block-start: 1px solid var(--line) }
.package-card summary { cursor: pointer; font-size: 14px; font-weight: 650; line-height: 1.5; padding-block: 12px; color: #355b37 }
.package-card summary:focus-visible { outline: 3px solid #4f9bc7; outline-offset: 2px }
.package-levels { display: grid; gap: 10px; margin-block: 0 16px; font-size: 14px; line-height: 1.45 }
.package-levels dt { font-weight: 600 }
.package-levels dd { margin: 0 }
.package-levels code { font: 14px var(--mono); color: #476647; unicode-bidi: isolate }
@media (max-width: 720px) { .package-grid { grid-template-columns: 1fr } }
</style>
