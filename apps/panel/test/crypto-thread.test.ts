import { afterEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Decrypter, Encrypter, generateHybridIdentity, identityToRecipient } from 'age-encryption'
import {
  openStream,
  sealStream,
  useWorkerScript,
  workerScript,
} from '../server/backups/crypto-thread'
import { cipherSize } from '../server/backups/encryption'

const identity = await generateHybridIdentity()
const recipient = await identityToRecipient(identity)

function chunks(count: number, size = 1024 * 1024) {
  let sent = 0
  return new ReadableStream<Uint8Array>({
    pull(c) {
      if (sent >= count) return c.close()
      c.enqueue(new Uint8Array(size).fill(sent % 251))
      sent++
    },
  })
}

async function collect(stream: ReadableStream<Uint8Array>) {
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

afterEach(() => useWorkerScript(undefined))

describe('encryption off the main thread', () => {
  it('finds the worker script', () => {
    expect(workerScript()).toEndWith('crypto-worker.ts')
  })

  it('encrypts on a worker to a file age can open, of the size worked out beforehand', async () => {
    const sealed = await collect(await sealStream(chunks(3), recipient))
    expect(sealed.byteLength).toBe(await cipherSize(3 * 1024 * 1024, recipient))
    const d = new Decrypter()
    d.addIdentity(identity)
    const plain = await d.decrypt(sealed)
    expect(plain.byteLength).toBe(3 * 1024 * 1024)
    expect(plain[2 * 1024 * 1024]).toBe(2)
  })

  it('decrypts on a worker', async () => {
    const e = new Encrypter()
    e.addRecipient(recipient)
    const sealed = await e.encrypt(new Uint8Array(200_000).fill(7))
    const plain = await collect(
      await openStream(new Blob([new Uint8Array(sealed)]).stream(), identity),
    )
    expect(plain.byteLength).toBe(200_000)
    expect(plain[199_999]).toBe(7)
  })

  it('lets the panel run at once while a copy is encrypted', async () => {
    let ticks = 0
    const timer = setInterval(() => ticks++, 1)
    await collect(await sealStream(chunks(64), recipient))
    clearInterval(timer)
    expect(ticks).toBeGreaterThan(5)
  })

  it('passes an error reading the source through unchanged', async () => {
    const broken = new Error('the bucket went away')
    let sent = 0
    const input = new ReadableStream<Uint8Array>({
      pull(c) {
        if (sent++ < 2) return c.enqueue(new Uint8Array(1024 * 1024))
        c.error(broken)
      },
    })
    await expect(collect(await sealStream(input, recipient))).rejects.toBe(broken)
  })

  it('reports a copy that fails to decrypt', async () => {
    const other = await identityToRecipient(await generateHybridIdentity())
    const sealed = await collect(await sealStream(chunks(1), other))
    await expect(
      collect(await openStream(new Blob([new Uint8Array(sealed)]).stream(), identity)),
    ).rejects.toThrow()
  })

  it('works on this thread when there is no worker script', async () => {
    useWorkerScript(null)
    const sealed = await collect(await sealStream(chunks(2), recipient))
    const plain = await collect(
      await openStream(new Blob([new Uint8Array(sealed)]).stream(), identity),
    )
    expect(plain.byteLength).toBe(2 * 1024 * 1024)
  })

  it('fails, rather than waiting forever, when the worker dies between reads', async () => {
    // A stand-in worker that answers one pull, then exits.
    const script = join(mkdtempSync(join(tmpdir(), 'ft-worker-')), 'dies.ts')
    writeFileSync(
      script,
      `self.onmessage = (e) => {
        if (e.data.type !== 'pull') return
        self.postMessage({ type: 'data', data: new Uint8Array(4) })
        setTimeout(() => process.exit(0), 10)
      }`,
    )
    useWorkerScript(script)
    const reader = (await sealStream(chunks(4), recipient)).getReader()
    // The stream holds the one chunk it pulled ahead, so nothing is waiting when the worker exits.
    await Bun.sleep(100)
    expect((await reader.read()).value?.byteLength).toBe(4)
    await expect(reader.read()).rejects.toThrow('The encryption worker stopped.')
  })
})
