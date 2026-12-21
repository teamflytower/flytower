/**
 * The loaders that the main smoke test doesn't cover (#388), each made, started and checked on
 * a freshly installed panel: vanilla, Quilt and NeoForge with flytower-probe timing ticks and
 * reading PROXY headers, and Purpur answering its console. One at a time, stopped after, so the
 * runner's memory holds out. Run weekly and by hand (.github/workflows/e2e-loaders.yml).
 *
 *   E2E_URL=http://localhost:3000 E2E_SETUP_TOKEN=... bun tests/e2e/loaders.ts
 *
 * E2E_LOADERS picks some, comma separated (quilt,neoforge, say).
 */
import { api, firstRunSetup, openBrowser, until } from './browser.ts'

const base = process.env.E2E_URL ?? 'http://localhost:3000'
const token = process.env.E2E_SETUP_TOKEN ?? 'dev-setup-token'

interface Case {
  loader: 'vanilla' | 'quilt' | 'neoforge' | 'purpur'
  memoryMb: number
  /** Whether flytower-probe loads on it. Purpur reads PROXY headers itself, like Paper. */
  probe: boolean
}
const CASES: Case[] = [
  { loader: 'vanilla', memoryMb: 1024, probe: true },
  { loader: 'quilt', memoryMb: 1536, probe: true },
  { loader: 'neoforge', memoryMb: 2048, probe: true },
  { loader: 'purpur', memoryMb: 1536, probe: false },
]
// An empty list (the weekly run) means all of them.
const picked = (process.env.E2E_LOADERS ?? '')
  .split(',')
  .map((s) => s.trim())
  .filter(Boolean)
const unknown = picked.filter((l) => !CASES.some((c) => c.loader === l))
if (unknown.length) throw new Error(`no such loader to test: ${unknown.join(', ')}`)

const step = (msg: string) => console.log(`✓ ${msg}`)
const view = await openBrowser(base + '/')

function waitForJob(id: number, what: string, timeoutMs: number) {
  return until(
    what,
    async () => {
      const j = await api<{ state: string; step: string; message: string }>(view, `/api/jobs/${id}`)
      if (j.body.state === 'failed')
        throw Object.assign(new Error(`job failed at ${j.body.step}: ${j.body.message}`), {
          fatal: true,
        })
      return j.body.state === 'succeeded' ? j.body : null
    },
    timeoutMs,
    2000,
  )
}

interface ProbeView {
  live: boolean
  reason: string | null
  summary: { hooks: Record<string, string>; windows: Record<string, { ticks: number }> } | null
}

async function check(c: Case) {
  const name = `e2e-${c.loader}`
  const versions = await api<{ id: string }[]>(view, `/api/loaders/${c.loader}/minecraft`)
  const mc = versions.body[0]?.id
  if (!mc) throw new Error(`no Minecraft versions for ${c.loader} (${versions.status})`)
  const created = await api<{ jobId: number }>(view, '/api/servers', {
    body: {
      name,
      displayName: name,
      loader: c.loader,
      mcVersion: mc,
      memoryMb: c.memoryMb,
      acceptEula: true,
    },
  })
  if (created.status !== 202) throw new Error(`create failed: ${JSON.stringify(created.body)}`)
  // The installers download the game and their libraries, which takes a while.
  const job = await waitForJob(created.body.jobId, `the ${c.loader} create job`, 15 * 60_000)
  step(`created ${c.loader} ${mc}: ${job.message}`)

  await until(
    `${c.loader} to answer its console`,
    async () =>
      (await api(view, `/api/servers/${name}/command`, { body: { command: 'list' } })).status ===
      200,
    8 * 60_000,
    3000,
  )
  step(`${c.loader} started and answers its console`)

  if (c.probe) {
    const probe = await until(
      `${c.loader}'s probe to report`,
      async () => {
        const r = await api<ProbeView>(view, `/api/servers/${name}/probe`)
        return r.body.live && (r.body.summary?.windows['10s']?.ticks ?? 0) > 0 ? r.body : null
      },
      2 * 60_000,
      3000,
    )
    const hooks = probe.summary!.hooks
    for (const hook of ['server', 'world', 'proxy']) {
      if (hooks[hook] !== 'ok') throw new Error(`${c.loader}'s ${hook} hook: ${hooks[hook]}`)
    }
    step(`${c.loader}'s probe times ticks and reads PROXY headers (${JSON.stringify(hooks)})`)
  }

  const stopped = await api(view, `/api/servers/${name}/stop`, { body: {} })
  if (stopped.status !== 200) throw new Error(`stop failed: ${JSON.stringify(stopped.body)}`)
  step(`${c.loader} stopped`)
}

try {
  await firstRunSetup(view, token)
  step('setup')
  for (const c of CASES) {
    if (picked.length && !picked.includes(c.loader)) continue
    await check(c)
  }
  console.log('loader test passed')
} catch (err) {
  console.error(`✗ ${(err as Error).message}`)
  process.exitCode = 1
} finally {
  view.close()
  Bun.WebView.closeAll()
}
