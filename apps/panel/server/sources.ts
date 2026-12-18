/**
 * Where servers and their content come from: loaders (Vanilla, Fabric, Paper) and searchable
 * content sources (Modrinth, Hangar), each in a registry by id so callers look them up instead
 * of naming them.
 */
import type { ContentProvider, LoaderProvider } from '@flytower/providers'
import { Registry } from './registry'

export function loaderRegistry(loaders: Iterable<LoaderProvider>): Registry<LoaderProvider> {
  const r = new Registry<LoaderProvider>('loader')
  for (const l of loaders) r.register(l)
  return r
}

export function contentRegistry(sources: Iterable<ContentProvider>): Registry<ContentProvider> {
  const r = new Registry<ContentProvider>('content source')
  for (const s of sources) r.register(s)
  return r
}
