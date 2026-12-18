<script setup lang="ts">
const site = useAppConfig().site

// Navigation and search data for every docs page, fetched once at build time and stored in
// each prerendered page's payload, so visitors never query a database.
const { data: navigation } = await useAsyncData('docs-navigation', () =>
  queryCollectionNavigation('docs', ['section', 'order']),
)
const { data: searchFiles } = useLazyAsyncData(
  'docs-search',
  () => queryCollectionSearchSections('docs'),
  { server: true },
)
provide('navigation', navigation)

// Every page names its one address on flytower.dev, so search engines treat PR previews, the
// workers.dev address and trailing-slash variants as copies of it. A page can override it (the
// docs home is served at both /docs and /docs/readme).
const route = useRoute()
const canonical = computed(() => new URL(route.path.replace(/(.)\/$/, '$1'), site.url).href)

useHead({
  // "Page · Flytower", unless the title already leads with the name (the home page's does).
  titleTemplate: (title) =>
    !title ? site.name : title.startsWith(site.name) ? title : `${title} · ${site.name}`,
  link: [{ rel: 'canonical', href: canonical, key: 'canonical' }],
  meta: [{ name: 'theme-color', content: '#10151f' }],
})
useSeoMeta({
  description: site.tagline,
  ogSiteName: site.name,
  ogType: 'website',
  ogLocale: 'en_GB',
  ogUrl: canonical,
  ogImage: `${site.url}/og.png`,
  ogImageWidth: 1200,
  ogImageHeight: 630,
  ogImageAlt: 'Flytower: a new kind of Minecraft panel',
  twitterCard: 'summary_large_image',
})
</script>

<template>
  <UApp>
    <SiteHeader />
    <UMain>
      <NuxtLayout>
        <NuxtPage />
      </NuxtLayout>
    </UMain>
    <SiteFooter />
    <ClientOnly>
      <LazyUContentSearch
        :files="searchFiles ?? []"
        :navigation="navigation ?? []"
        :fuse="{ resultLimit: 30 }"
      />
    </ClientOnly>
  </UApp>
</template>
