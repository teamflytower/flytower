<script setup lang="ts">
const site = useAppConfig().site
usePageSeo({
  title: 'Changelog',
  description:
    'Every Flytower release, newest first: what changed in the self-hosted Minecraft server panel, with notes and downloads.',
})

interface Release {
  tag_name: string
  name: string | null
  body: string | null
  html_url: string
  published_at: string
  prerelease: boolean
  draft: boolean
}

interface IssueWithMilestone {
  number: number
  milestone: { title: string } | null
}

const released = (date: string) =>
  new Date(date).toLocaleDateString('en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  })

const API = 'https://api.github.com/repos/teamflytower/flytower'

// Fetched once at build time and saved in the prerendered page; visitors never call GitHub.
const { data: months } = await useAsyncData('releases', async () => {
  const headers: Record<string, string> = { accept: 'application/vnd.github+json' }
  const token = import.meta.server ? process.env.GITHUB_TOKEN : undefined
  if (token) headers.authorization = `Bearer ${token}`
  const list = await $fetch<Release[]>(`${API}/releases`, { query: { per_page: 50 }, headers })

  // Each release's wave comes from the milestones of the issues and pull requests its notes link to.
  // Without them the page still builds, just without waves.
  const milestoneOf = new Map<number, string>()
  try {
    for (let page = 1; page <= 20; page++) {
      const items = await $fetch<IssueWithMilestone[]>(`${API}/issues`, {
        query: { milestone: '*', state: 'all', per_page: 100, page },
        headers,
      })
      for (const i of items) if (i.milestone) milestoneOf.set(i.number, i.milestone.title)
      if (items.length < 100) break
    }
  } catch (error) {
    console.warn('Changelog: could not read milestones, so releases show no wave.', error)
  }

  const releases = list
    .filter((r) => !r.draft)
    .map((r) => {
      const body = (r.body ?? '').trim()
      return {
        version: r.tag_name.replace(/^v/, ''),
        date: r.published_at,
        url: r.html_url,
        beta: r.prerelease,
        body,
        waves: wavesOf(body, milestoneOf),
      }
    })
  return groupByMonth(releases)
})
</script>

<template>
  <UContainer class="py-12">
    <UPageHeader
      title="Changelog"
      description="Every Flytower release, newest first. 2027.1.3 is the third release of January 2027."
    >
      <template #links>
        <UButton
          :to="site.releases"
          target="_blank"
          color="neutral"
          variant="outline"
          icon="i-simple-icons-github"
          >All releases on GitHub</UButton
        >
      </template>
    </UPageHeader>

    <section v-for="month in months ?? []" :key="month.key" class="mt-10">
      <h2 class="text-highlighted text-xl font-semibold">{{ month.label }}</h2>
      <UChangelogVersions class="mt-6">
        <UChangelogVersion
          v-for="r in month.releases"
          :key="r.version"
          :title="r.version"
          :date="r.date"
          :to="r.url"
          target="_blank"
        >
          <template #date>
            <time :datetime="r.date">{{ released(r.date) }}</time>
          </template>
          <template #badge>
            <div class="flex flex-wrap gap-1.5">
              <UBadge v-if="r.beta" label="Beta" color="warning" variant="subtle" />
              <UBadge
                v-for="wave in r.waves"
                :key="wave"
                :label="wave"
                color="neutral"
                variant="subtle"
              />
            </div>
          </template>
          <template #body>
            <MDC v-if="r.body" :value="r.body" tag="div" class="prose-sm" />
          </template>
        </UChangelogVersion>
      </UChangelogVersions>
    </section>
  </UContainer>
</template>
