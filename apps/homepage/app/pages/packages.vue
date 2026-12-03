<script setup lang="ts">
import { PhArrowSquareOut, PhCube, PhGitBranch, PhGridFour, PhPersonSimpleRun, PhUsersThree } from '@phosphor-icons/vue'
import { packages, repository } from '~~/shared/packages'

const { t } = useI18n()
useSitePageSeo('packages')
const demos = useRuntimeConfig().public.packageDemos
const icons = { net: PhUsersThree, lockstep: PhGitBranch, determinism: PhCube, grid: PhGridFour, three: PhPersonSimpleRun }
</script>

<template>
  <div class="package-page shell">
    <h1>{{ t('packagesTitle') }}</h1>
    <p class="package-intro">{{ t('packagesIntro') }}</p>
    <div class="package-grid">
      <article v-for="pkg in packages" :id="pkg.id" :key="pkg.id" class="package-card">
        <component :is="icons[pkg.id]" :size="28" weight="duotone" aria-hidden="true" />
        <h2 dir="ltr">@pocketrts/{{ pkg.id }}</h2>
        <p>{{ t(pkg.description) }}</p>
        <div class="package-links">
          <a :href="'https://www.npmjs.com/package/@pocketrts/' + pkg.id">npm <PhArrowSquareOut aria-hidden="true" /></a>
          <a :href="repository + '/tree/main/packages/' + pkg.id">{{ t('sourceCode') }} <PhArrowSquareOut aria-hidden="true" /></a>
        </div>
        <template v-if="demos.includes(pkg.demo)">
          <p v-if="'hint' in pkg" class="demo-hint">{{ t(pkg.hint) }}</p>
          <div class="package-actions">
            <a class="launch" :href="'/demos/' + pkg.demo + '/'" target="_blank" rel="noopener" :aria-label="t('tryDemo') + ' · ' + t('openDemo')">
              {{ t('tryDemo') }} <PhArrowSquareOut aria-hidden="true" />
            </a>
            <a :href="repository + '/tree/main/apps/' + pkg.demo + '-demo'">{{ t('runLocally') }}</a>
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
.package-card:last-child:nth-child(odd) { grid-column: 1 / -1 }
.package-card { min-width: 0; background: #fdfdf7; border: 1px solid var(--line); border-top: 3px solid #678266; border-radius: 4px; padding: clamp(16px, 3vw, 32px) }
.package-card > svg { color: #476647 }
.package-card h2 { text-align: match-parent; font: 650 clamp(17px, 2.2vw, 25px)/1.3 var(--mono); margin-block: 15px 10px; overflow-wrap: anywhere }
.package-card p { line-height: 1.6 }
.package-links, .package-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 12px 18px; margin-block-start: 16px }
.package-links:empty { display: none }
.package-card a { display: inline-flex; align-items: center; gap: 5px; font-weight: 600; font-size: 14px }
.package-card a { text-decoration: underline; text-underline-offset: 3px }
.package-card a.launch { text-decoration: none; background: var(--night); color: var(--paper); border: 0; border-radius: 4px; padding: 10px 14px }
.demo-hint { margin-top: 18px; color: #536053; font-size: 14px }
@media (max-width: 720px) { .package-grid { grid-template-columns: 1fr } }
</style>
