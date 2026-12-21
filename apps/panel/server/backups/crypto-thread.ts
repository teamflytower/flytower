/**
 * Runs off-site encryption and decryption on a worker thread (crypto-worker.ts), so the panel
 * keeps answering at full speed while a large copy is made. Where the worker isn't available
 * (`nuxt dev`), the work stays on this thread but still lets the panel run between chunks.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { breathing, decryptStream, encryptStream } from './encryption'

type Mode = 'encrypt' | 'decrypt'

let found: string | null | undefined

/** The worker script: bundled beside index.mjs in a build, or the source when run from it. */
export function workerScript(): string | null {
  if (found !== undefined) return found
  const candidates = [join(dirname(Bun.main), 'crypto-worker.mjs')]
  try {
    candidates.push(fileURLToPath(new URL('./crypto-worker.ts', import.meta.url)))
  } catch {
    // Not a file URL: only the built copy can be used.
  }
  found = candidates.find((path) => existsSync(path)) ?? null
  return found
}

/** For tests: forget which worker script was found, or pretend there is none. */
export function useWorkerScript(path: string | null | undefined) {
  found = path
}

/** Encrypts a stream to a recipient, off this thread where it can. */
export async function sealStream(input: ReadableStream<Uint8Array>, recipient: string) {
  const script = workerScript()
  if (script) return onWorker(script, input, 'encrypt', recipient)
  return breathing(await encryptStream(input, recipient))
}

/** Decrypts a stream with an identity, off this thread where it can. */
export async function openStream(input: ReadableStream<Uint8Array>, identity: string) {
  const script = workerScript()
  if (script) return onWorker(script, input, 'decrypt', identity)
  return breathing(await decryptStream(input, identity))
}

type FromWorker =
  | { type: 'need' }
  | { type: 'data'; data: Uint8Array }
  | { type: 'done' }
  | { type: 'error'; message: string }

/**
 * Streams `input` through a worker. An error reading `input` comes out unchanged, so callers can
 * still tell the bucket's errors from the cipher's; the cipher's own come out as plain Errors.
 */
function onWorker(
  script: string,
  input: ReadableStream<Uint8Array>,
  mode: Mode,
  key: string,
): ReadableStream<Uint8Array> {
  const worker = new Worker(script)
  const source = input.getReader()
  let sourceError: unknown = null
  let finished = false
  let waiting: {
    resolve: (chunk: Uint8Array | null) => void
    reject: (err: unknown) => void
  } | null = null

  const finish = () => {
    if (finished) return
    finished = true
    worker.terminate()
  }
  // Once the worker has failed or gone, every later pull gets the same error rather than waiting
  // on a worker that will never answer.
  let dead: unknown = null
  const fail = (err: unknown) => {
    dead ??= err
    const w = waiting
    waiting = null
    w?.reject(err)
  }

  worker.onmessage = async (event: MessageEvent<FromWorker>) => {
    const m = event.data
    if (m.type === 'need') {
      try {
        const { done, value } = await source.read()
        if (done) return worker.postMessage({ type: 'end' })
        const data = value.slice()
        worker.postMessage({ type: 'chunk', data }, [data.buffer])
      } catch (err) {
        sourceError = err
        if (!finished) worker.postMessage({ type: 'fail' })
        fail(err)
      }
      return
    }
    const w = waiting
    waiting = null
    if (m.type === 'data') w?.resolve(m.data)
    else if (m.type === 'done') w?.resolve(null)
    else w?.reject(sourceError ?? new Error(m.message))
  }
  worker.addEventListener('close', () => {
    if (!finished) fail(sourceError ?? new Error('The encryption worker stopped.'))
  })
  worker.onerror = (event) => {
    event.preventDefault()
    fail(sourceError ?? new Error(event.message || 'The encryption worker stopped.'))
  }

  return new ReadableStream<Uint8Array>({
    start() {
      worker.postMessage({ type: 'start', mode, key })
    },
    async pull(controller) {
      try {
        if (dead) throw dead
        const chunk = await new Promise<Uint8Array | null>((resolve, reject) => {
          waiting = { resolve, reject }
          worker.postMessage({ type: 'pull' })
        })
        if (chunk) return controller.enqueue(chunk)
        finish()
        controller.close()
      } catch (err) {
        finish()
        await source.cancel().catch(() => {})
        controller.error(err)
      }
    },
    async cancel(reason) {
      finish()
      await source.cancel(reason).catch(() => {})
    },
  })
}
