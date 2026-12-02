<script setup lang="ts">
import { siteWordmark } from '~~/shared/site'
</script>

<template>
  <span class="brand" dir="ltr"><img src="/handheld.svg" width="29" height="29" alt=""><span>{{ siteWordmark.name }}<span v-if="siteWordmark.accent" class="brand-rts">{{ siteWordmark.accent }}</span></span></span>
</template>
