/**
 * Title and description for a page, also given to link previews (Open Graph and X, filled in
 * by Nuxt SEO Utils), and the page's preview card drawn by Nuxt OG Image. The site name is
 * added to the tab title by app.vue's title template, but not to the preview title, which
 * shows the site name separately.
 */
export function usePageSeo(page: {
  title: MaybeRefOrGetter<string | undefined>
  description?: MaybeRefOrGetter<string | undefined>
  /** Keep the page out of search results, such as a placeholder. */
  noindex?: MaybeRefOrGetter<boolean>
}) {
  const site = useAppConfig().site
  const route = useRoute()
  const description = () => toValue(page.description) || site.tagline
  useSeoMeta({
    title: () => toValue(page.title),
    description,
    robots: () => (toValue(page.noindex) ? 'noindex, follow' : undefined),
  })
  if (toValue(page.noindex)) return
  const home = route.path === '/'
  defineOgImage(
    'Card',
    home
      ? { home: true, path: '/' }
      : { title: toValue(page.title), description: description(), path: route.path },
    { alt: home ? 'Flytower: a new kind of Minecraft panel' : `${toValue(page.title)} · Flytower` },
  )
}
