/**
 * Following a Modrinth modpack (#453): whether a newer version is out, and the spec that moves
 * a server to it. Only the pack's own mods change; anything added by hand stays, and so does
 * a switched-off optional mod. The pack's config files are not copied again, so local edits
 * to them are kept.
 */
import type { ModpackVersion, ModrinthPack } from '@flytower/providers'
import { isEnabled, type ContentItem, type PackRef, type ServerSpec } from '../../shared/spec'
import type { PackUpdate } from '../../shared/updates'
import type { PackPlan } from './mrpack'

export interface FoundPackUpdate extends PackUpdate {
  newest: ModpackVersion
}

/** A newer version of the pack than the one the server is on, or null. */
export async function findPackUpdate(
  ref: PackRef,
  modrinth: Pick<ModrinthPack, 'modpackVersions' | 'projects'>,
): Promise<FoundPackUpdate | null> {
  const versions = await modrinth.modpackVersions(ref.modrinth)
  const current = versions.find((v) => v.versionId === ref.version)
  // Releases first, so a pack on a release is offered the newest release.
  const newest = versions.find((v) => v.channel === (current?.channel ?? 'release')) ?? versions[0]
  if (!newest || newest.versionId === ref.version) return null
  if (current && newest.published <= current.published) return null
  const [project] = await modrinth.projects([ref.modrinth])
  return {
    title: project?.title ?? ref.modrinth,
    from: current?.versionNumber ?? ref.version,
    to: newest.versionNumber,
    newest,
  }
}

const projectOf = (i: ContentItem) => ('modrinth' in i ? i.modrinth : null)

/** The spec that moves a server from the pack version in `before` to the one in `after`. */
export function specForPackUpdate(
  spec: ServerSpec,
  before: PackPlan,
  after: PackPlan,
  next: PackRef,
): ServerSpec {
  const fromPack = new Set(
    [...before.required, ...before.optional].map((i) => projectOf(i.item)).filter(Boolean),
  )
  const had = new Set(spec.content.map(projectOf))
  // Optional mods the pack offered before and that aren't on the server were switched off.
  const declined = new Set(
    before.optional.map((i) => projectOf(i.item)).filter((p) => p && !had.has(p)),
  )
  // Switched off on the Content tab: the new version stays off too.
  const off = new Set(spec.content.filter((i) => !isEnabled(i)).map(projectOf))
  const kept = spec.content.filter((i) => !fromPack.has(projectOf(i)))
  const added = [
    ...after.required,
    ...after.optional.filter((i) => !declined.has(projectOf(i.item))),
  ]
  return {
    ...spec,
    loader: {
      type: after.loader,
      minecraft: after.minecraft,
      ...(after.loaderVersion ? { version: after.loaderVersion } : {}),
    },
    content: [
      ...kept,
      ...added.map((i) => (off.has(projectOf(i.item)) ? { ...i.item, enabled: false } : i.item)),
    ],
    pack: next,
  }
}
