<script setup lang="ts">
// The link preview card for every page (1200x630), drawn at build time by Nuxt OG Image.
// The home page shows the panel; other pages show their title and description.
const {
  title = 'A new kind of Minecraft panel',
  description = 'Free and self-hosted. Run vanilla, modded and plugin servers on your own VPS, from the browser.',
  path = '',
  home = false,
} = defineProps<{ title?: string; description?: string; path?: string; home?: boolean }>()
</script>

<template>
  <div
    class="w-full h-full flex flex-col relative"
    :style="{
      padding: '64px 72px',
      backgroundColor: '#10151f',
      backgroundImage:
        'radial-gradient(ellipse 60% 75% at 90% 0%, rgba(242, 169, 59, 0.16), rgba(16, 21, 31, 0) 70%)',
      color: '#e9edf3',
      fontFamily: 'OG Sans',
    }"
  >
    <div class="flex items-center" :style="{ gap: '18px' }">
      <img src="/flytower-mark.svg" width="60" height="60" />
      <span
        :style="{
          fontFamily: 'OG Display',
          fontWeight: 700,
          fontSize: '44px',
          letterSpacing: '0.02em',
          textTransform: 'uppercase',
        }"
      >
        Flytower
      </span>
    </div>
    <h1
      class="flex flex-wrap"
      :style="{
        marginTop: '48px',
        width: home ? '600px' : '1000px',
        fontFamily: 'OG Display',
        fontWeight: 800,
        fontSize: title.length > 40 ? '76px' : '92px',
        lineHeight: 0.92,
        textTransform: 'uppercase',
      }"
    >
      {{ title }}
    </h1>
    <p
      :style="{
        marginTop: '24px',
        width: home ? '560px' : '900px',
        fontSize: '26px',
        lineHeight: 1.4,
        color: '#aeb9cb',
      }"
    >
      {{ description }}
    </p>
    <div
      :style="{
        position: 'absolute',
        left: '72px',
        bottom: '52px',
        fontSize: '24px',
        fontWeight: 600,
        color: '#f2a93b',
      }"
    >
      flytower.dev{{ path === '/' ? '' : path }}
    </div>
    <img
      v-if="home"
      src="/home/servers-dark.webp"
      :style="{
        position: 'absolute',
        left: '720px',
        top: '110px',
        width: '760px',
        border: '1px solid #3e4a61',
        borderRadius: '12px',
        boxShadow: '0 30px 80px rgba(0, 0, 0, 0.6)',
      }"
    />
  </div>
</template>
