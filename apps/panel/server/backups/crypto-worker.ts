/**
 * Encrypts or decrypts one off-site copy on its own thread, so a large copy doesn't hold up the
 * panel. crypto-thread.ts starts one worker per copy and drives it chunk by chunk: the worker
 * asks for plain input when it needs some ("need") and answers each "pull" with one chunk of
 * output, so neither side ever holds more than a chunk or two.
 *
 * Production builds bundle this file to crypto-worker.mjs next to the server's index.mjs.
 */
import { Decrypter, Encrypter } from 'age-encryption'

declare const self: Worker

type Start = { type: 'start'; mode: 'encrypt' | 'decrypt'; key: string }
type FromMain =
  | Start
  | { type: 'chunk'; data: Uint8Array }
  | { type: 'end' }
  | { type: 'fail' }
  | { type: 'pull' }

let feed: { controller: ReadableStreamDefaultController<Uint8Array>; done: () => void } | null =
  null
let output: Promise<ReadableStreamDefaultReader<Uint8Array>> | null = null

function begin({ mode, key }: Start) {
  const input = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        return new Promise<void>((done) => {
          feed = { controller, done }
          self.postMessage({ type: 'need' })
        })
      },
    },
    { highWaterMark: 0 },
  )
  output = (async () => {
    if (mode === 'encrypt') {
      const e = new Encrypter()
      e.addRecipient(key)
      return (await e.encrypt(input)).getReader()
    }
    const d = new Decrypter()
    d.addIdentity(key)
    return (await d.decrypt(input)).getReader()
  })()
}

async function pull() {
  try {
    const reader = await output!
    const { done, value } = await reader.read()
    if (done) return self.postMessage({ type: 'done' })
    // A copy of its own, so handing the buffer over can't touch the cipher's state.
    const data = value.slice()
    self.postMessage({ type: 'data', data }, [data.buffer])
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) })
  }
}

self.onmessage = (event: MessageEvent<FromMain>) => {
  const m = event.data
  if (m.type === 'start') return begin(m)
  if (m.type === 'pull') return void pull()
  const waiting = feed
  feed = null
  if (!waiting) return
  if (m.type === 'chunk') waiting.controller.enqueue(m.data)
  else if (m.type === 'end') waiting.controller.close()
  else waiting.controller.error(new Error('The copy stopped being read.'))
  waiting.done()
}
