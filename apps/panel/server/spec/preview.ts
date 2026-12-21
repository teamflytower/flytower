/**
 * What creating a server from a spec would download, before anything exists: the server
 * itself, its Java and each mod, plugin or datapack with its dependencies. The wizard's
 * Review step shows it; the create job then installs the same content before the first start.
 */
import {
  ACCEPTS,
  resolveAll,
  type ContentProvider,
  type LoaderId,
  type LoaderProvider,
  type VanillaTweaksProvider,
} from '@flytower/providers'
import { DEFAULT_MEMORY_MB, type ServerSpec } from '../../shared/spec'
import { toWanted } from './plan'

export interface PreviewItem {
  title: string
  versionNumber: string
  kind: string
  size: number | null
  /** Empty when it was asked for; otherwise what needs it. */
  requiredBy: string[]
}

export interface CreatePreview {
  loader: LoaderId
  minecraft: string
  loaderVersion: string | null
  javaMajor: number
  memoryMb: number
  content: PreviewItem[]
  /** Content only: the server's own download size isn't published by every source. */
  downloadBytes: number
  problems: string[]
  warnings: string[]
}

export interface PreviewDeps {
  loaders: Record<LoaderId, LoaderProvider>
  modrinth: ContentProvider
  hangar?: ContentProvider
  vanillatweaks?: VanillaTweaksProvider
  /** Names already taken, ports in use, and the memory check, from the panel. */
  nameTaken: (name: string) => boolean
  portTaken: (port: number) => boolean
  memoryProblem: (name: string, memoryMb: number) => string | null
}

export async function previewCreate(spec: ServerSpec, deps: PreviewDeps): Promise<CreatePreview> {
  const problems: string[] = []
  const warnings: string[] = []
  if (deps.nameTaken(spec.name)) problems.push(`There's already a server called ${spec.name}.`)
  if (spec.port !== undefined && deps.portTaken(spec.port)) {
    problems.push(`Port ${spec.port} is already used by another server.`)
  }
  const memoryMb = spec.memory ?? DEFAULT_MEMORY_MB
  const tooBig = deps.memoryProblem(spec.name, memoryMb)
  if (tooBig) problems.push(tooBig)

  const { type: loader, minecraft } = spec.loader
  const server = await deps.loaders[loader].resolve(minecraft, spec.loader.version)

  let content: PreviewItem[] = []
  let downloadBytes = 0
  if (spec.content.length) {
    const set = await resolveAll(spec.content.map(toWanted), { loader, minecraft }, deps.modrinth, {
      hangar: deps.hangar,
      vanillatweaks: deps.vanillatweaks,
    })
    problems.push(...set.problems)
    warnings.push(...set.warnings)
    for (const item of set.items) {
      if (!ACCEPTS[loader].includes(item.kind)) {
        problems.push(`${item.title} is a ${item.kind}, which a ${loader} server can't run.`)
      }
    }
    content = set.items.map((i) => ({
      title: i.title,
      versionNumber: i.versionNumber,
      kind: i.kind,
      size: i.size,
      requiredBy: i.requiredBy,
    }))
    downloadBytes = set.items.reduce((n, i) => n + (i.size ?? 0), 0)
  }

  return {
    loader,
    minecraft,
    loaderVersion: server.loaderVersion,
    javaMajor: server.javaMajor,
    memoryMb,
    content,
    downloadBytes,
    problems: [...new Set(problems)],
    warnings: [...new Set(warnings)],
  }
}
