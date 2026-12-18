/**
 * Title and description for a page, also given to link previews (Open Graph and X). The site
 * name is added to the tab title by app.vue's title template, but not to the preview title,
 * which shows the site name separately.
 */
export function usePageSeo(page: {
  title: MaybeRefOrGetter<string | undefined>
  description?: MaybeRefOrGetter<string | undefined>
  /** Keep the page out of search results, such as a placeholder. */
  noindex?: MaybeRefOrGetter<boolean>
}) {
  const site = useAppConfig().site
  const description = () => toValue(page.description) || site.tagline
  useSeoMeta({
    title: () => toValue(page.title),
    description,
    ogTitle: () => toValue(page.title),
    ogDescription: description,
    twitterTitle: () => toValue(page.title),
    twitterDescription: description,
    robots: () => (toValue(page.noindex) ? 'noindex, follow' : undefined),
  })
}

/** Adds a schema.org JSON-LD block to the page, for search engines' rich results. */
export function useJsonLd(data: MaybeRefOrGetter<Record<string, unknown>>) {
  useHead({
    script: [
      {
        type: 'application/ld+json',
        // JSON in a script tag only needs `<` escaped, so it can't close the tag early.
        innerHTML: () =>
          JSON.stringify({ '@context': 'https://schema.org', ...toValue(data) }).replace(
            /</g,
            '\\u003c',
          ),
      },
    ],
  })
}
