import type { ContentProvider, LoaderProvider } from '@flytower/providers'
import type { Registry } from '../registry'
import { contentRegistry, loaderRegistry } from '../sources'

let loaderSources: Registry<LoaderProvider> | undefined
let contentSources: Registry<ContentProvider> | undefined

/** The loaders servers can run, by id, sharing `useLoaders()`'s caches. */
export function useLoaderSources(): Registry<LoaderProvider> {
  loaderSources ??= loaderRegistry(Object.values(useLoaders()))
  return loaderSources
}

/** The content sources people can search, by id, sharing their caches. */
export function useContentSources(): Registry<ContentProvider> {
  contentSources ??= contentRegistry([useModrinth(), useHangar()])
  return contentSources
}
