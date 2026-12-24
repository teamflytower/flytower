/** server/utils/probe.ts: the one watcher, and its profile listener added only once. */
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { freshImport, installAutoImports, setGlobals } from './helpers/harness'

const taken: string[] = []
let restore: () => void
let probe: typeof import('../server/utils/probe')

beforeAll(async () => {
  installAutoImports()
  restore = setGlobals({
    useProfiles: () => ({ take: (_server: string, event: { id: string }) => taken.push(event.id) }),
  })
  probe = await freshImport<typeof import('../server/utils/probe')>(
    new URL('../server/utils/probe.ts', import.meta.url),
    'probe-util',
  )
})

afterAll(() => restore())

test('hands each profile step on once, however often the watcher is asked for', () => {
  const watcher = probe.useProbes()
  expect(probe.useProbes()).toBe(watcher)
  probe.useProbes()
  const take = (watcher as unknown as { heard: (server: string, event: unknown) => void }).heard
  take.call(watcher, 'survival', { type: 'profile', id: 'abc12345', state: 'done' })
  expect(taken).toEqual(['abc12345'])
})
