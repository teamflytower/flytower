/**
 * Modpacks waiting to become servers: an uploaded `.mrpack`, or one fetched from Modrinth, is
 * unpacked into its own folder, planned (see mrpack.ts), and its override files sorted into
 * what may be copied into the new server. Left for a day, then swept.
 */
import { createHash } from 'node:crypto'
import { cp, lstat, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { join, relative } from 'node:path'
import type { ModrinthPack } from '@flytower/providers'
import { unzip, ZipError } from '../unzip'
import { PackIndex, planPack, refusedOverride, type PackPlan } from './mrpack'

export const PACK_ID = /^pack-[a-f0-9]{20}$/
/** A pack file itself; its mods are downloaded separately. */
export const MAX_PACK_BYTES = 100 * 2 ** 20
/** What a pack may unpack to. */
const MAX_UNPACKED = 1024 * 2 ** 20
const TTL_MS = 24 * 3_600_000

export class PackError extends Error {
  override name = 'PackError'
}

export interface StagedPack {
  id: string
  /** Where it came from: a file name, or the Modrinth project and version. */
  from: { file: string } | { modrinth: string; version: string }
  plan: PackPlan
  /** Files from the pack's overrides that will be copied in. */
  files: { count: number; bytes: number }
  /** Override files left out, and why. */
  refused: { path: string; reason: string }[]
  createdAt: number
}

export interface PackStageDeps {
  dir: string
  modrinth: Pick<ModrinthPack, 'byHashes' | 'projects' | 'modpackVersions'>
  fetch?: typeof fetch
  now?: () => number
}

export class PackStage {
  private now: () => number

  constructor(private deps: PackStageDeps) {
    this.now = deps.now ?? Date.now
  }

  private folder(id: string) {
    if (!PACK_ID.test(id)) throw new PackError('No such pack.')
    return join(this.deps.dir, id)
  }

  /** The folder of files to copy into the new server. */
  serverFiles(id: string) {
    return join(this.folder(id), 'server-files')
  }

  async get(id: string): Promise<StagedPack> {
    const text = await readFile(join(this.folder(id), 'pack.json'), 'utf8').catch(() => null)
    if (!text) throw new PackError('That pack is gone. Choose it again.')
    return JSON.parse(text) as StagedPack
  }

  /** Stages an uploaded `.mrpack`. */
  async fromUpload(fileName: string, body: ReadableStream<Uint8Array>): Promise<StagedPack> {
    const id = await this.begin()
    try {
      await this.receive(id, body)
      return await this.unpack(id, { file: fileName.slice(0, 200) })
    } catch (err) {
      await this.remove(id)
      throw err
    }
  }

  /** Stages a modpack from Modrinth: a version id, or the newest release when left out. */
  async fromModrinth(project: string, versionId?: string): Promise<StagedPack> {
    const versions = await this.deps.modrinth.modpackVersions(project)
    const v = versionId ? versions.find((x) => x.versionId === versionId) : versions[0]
    if (!v) throw new PackError('Modrinth has no server-ready version of that pack.')
    if (v.file.size > MAX_PACK_BYTES) throw new PackError('That pack is too big.')
    const res = await (this.deps.fetch ?? fetch)(v.file.url, {
      signal: AbortSignal.timeout(120_000),
    }).catch(() => null)
    if (!res?.ok || !res.body) throw new PackError("Couldn't download the pack from Modrinth.")
    const id = await this.begin()
    try {
      const hash = await this.receive(id, res.body)
      if (hash !== v.file.sha512) throw new PackError("The pack didn't match Modrinth's checksum.")
      return await this.unpack(id, { modrinth: project, version: v.versionId })
    } catch (err) {
      await this.remove(id)
      throw err
    }
  }

  async remove(id: string) {
    await rm(this.folder(id), { recursive: true, force: true })
  }

  /** Removes packs older than a day. */
  async sweep() {
    for (const id of await readdir(this.deps.dir).catch(() => [] as string[])) {
      if (!PACK_ID.test(id)) continue
      const st = await stat(join(this.deps.dir, id)).catch(() => null)
      if (st && this.now() - st.mtimeMs > TTL_MS) await this.remove(id)
    }
  }

  private async begin() {
    await mkdir(this.deps.dir, { recursive: true, mode: 0o750 })
    await this.sweep().catch(() => {})
    const id = `pack-${Buffer.from(crypto.getRandomValues(new Uint8Array(10))).toString('hex')}`
    await mkdir(this.folder(id), { mode: 0o750 })
    return id
  }

  /** Writes the pack file, stopping past the size limit. Returns its SHA-512. */
  private async receive(id: string, body: ReadableStream<Uint8Array>) {
    const file = Bun.file(join(this.folder(id), 'pack.mrpack')).writer()
    const hash = createHash('sha512')
    let size = 0
    try {
      for await (const chunk of body) {
        size += chunk.byteLength
        if (size > MAX_PACK_BYTES) throw new PackError('That pack is too big.')
        hash.update(chunk)
        file.write(chunk)
      }
    } finally {
      await file.end()
    }
    return hash.digest('hex')
  }

  private async unpack(id: string, from: StagedPack['from']): Promise<StagedPack> {
    const dir = this.folder(id)
    const unpacked = join(dir, 'unpacked')
    try {
      await unzip(join(dir, 'pack.mrpack'), unpacked, { maxBytes: MAX_UNPACKED })
    } catch (err) {
      if (err instanceof ZipError) throw new PackError(`That isn't a readable pack: ${err.message}`)
      throw err
    }
    await rm(join(dir, 'pack.mrpack'), { force: true })
    const raw = await readFile(join(unpacked, 'modrinth.index.json'), 'utf8').catch(() => null)
    if (!raw) throw new PackError("That isn't a Modrinth pack: it has no modrinth.index.json.")
    let json: unknown
    try {
      json = JSON.parse(raw)
    } catch {
      throw new PackError("The pack's index isn't valid JSON.")
    }
    const index = PackIndex.safeParse(json)
    if (!index.success) {
      throw new PackError(index.error.issues[0]?.message ?? "The pack's index isn't valid.")
    }
    const plan = await planPack(index.data, this.deps.modrinth)

    // overrides first, then server-overrides on top, as the format says.
    const out = join(dir, 'server-files')
    await mkdir(out, { recursive: true })
    const refused: StagedPack['refused'] = []
    const files = { count: 0, bytes: 0 }
    for (const part of ['overrides', 'server-overrides']) {
      const from = join(unpacked, part)
      for (const rel of await walk(from)) {
        const reason = refusedOverride(rel)
        if (reason) {
          if (!refused.some((r) => r.path === rel)) refused.push({ path: rel, reason })
          continue
        }
        const target = join(out, rel)
        await mkdir(join(target, '..'), { recursive: true })
        await cp(join(from, rel), target, { force: true })
      }
    }
    for (const rel of await walk(out)) {
      files.count++
      files.bytes += (await stat(join(out, rel))).size
    }
    await rm(unpacked, { recursive: true, force: true })
    const staged: StagedPack = { id, from, plan, files, refused, createdAt: this.now() }
    await writeFile(join(dir, 'pack.json'), JSON.stringify(staged))
    return staged
  }
}

/** Regular files under a folder, as relative paths. Links are never followed. */
async function walk(root: string): Promise<string[]> {
  const out: string[] = []
  async function go(dir: string) {
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const p = join(dir, name)
      const st = await lstat(p)
      if (st.isDirectory()) await go(p)
      else if (st.isFile()) out.push(relative(root, p))
    }
  }
  await go(root)
  return out.sort()
}
