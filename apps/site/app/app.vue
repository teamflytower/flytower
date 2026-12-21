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

// Nuxt SEO Utils adds the canonical address (on flytower.dev, without a trailing slash), og:url,
// og:site_name, og:locale and the X card for every page.
useHead({
  // "Page · Flytower", unless the title already leads with the name (the home page's does).
  titleTemplate: (title) =>
    !title ? site.name : title.startsWith(site.name) ? title : `${title} · ${site.name}`,
  meta: [
    { name: 'theme-color', content: '#f5f7fa', media: '(prefers-color-scheme: light)' },
    { name: 'theme-color', content: '#10151f', media: '(prefers-color-scheme: dark)' },
  ],
})
</script>

<template>
  <UApp>
    <a
      href="#main"
      class="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-[100] focus:rounded-md focus:bg-elevated focus:px-4 focus:py-2 focus:text-highlighted focus:ring-2 focus:ring-primary"
      >Skip to content</a
    >
    <SiteHeader />
    <UMain id="main" tabindex="-1" class="focus:outline-none">
      <NuxtLayout>
        <NuxtPage />
      </NuxtLayout>
    </UMain>
    <SiteFooter />
    <!-- After a deploy removes scripts this tab loaded, offer a reload (Nuxt Skew Protection). -->
    <SkewNotification v-slot="{ isCurrentChunksOutdated, dismiss, reload }">
      <UAlert
        v-if="isCurrentChunksOutdated"
        role="status"
        class="fixed bottom-4 right-4 z-50 max-w-sm"
        color="neutral"
        variant="subtle"
        icon="i-lucide-refresh-cw"
        title="The site has been updated"
        description="Reload to get the latest version."
        :actions="[
          { label: 'Reload', color: 'primary', onClick: reload },
          { label: 'Not now', color: 'neutral', variant: 'ghost', onClick: dismiss },
        ]"
      />
    </SkewNotification>
    <ClientOnly>
      <LazyUContentSearch
        :files="searchFiles ?? []"
        :navigation="navigation ?? []"
        :fuse="{ resultLimit: 30 }"
      />
    </ClientOnly>
  </UApp>
</template>
