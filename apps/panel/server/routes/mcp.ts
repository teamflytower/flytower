import { PROTOCOL_VERSIONS, handle } from '../mcp/protocol'
import { internalCallHeader } from '../auth/api-keys'

/**
 * Flytower's MCP server (#127), for AI assistants, at /mcp: Streamable HTTP, stateless, answered with
 * JSON. It needs an API key; each tool calls the API with that key, so the assistant can do
 * exactly what the key can. POST carries messages; there is no stream to GET and no session
 * to DELETE.
 */
export default defineEventHandler(async (event) => {
  const key = apiKeyOf(event)
  // Only a browser session gets here without a key; the auth middleware answers the rest.
  if (!key) {
    throw createError({
      statusCode: 401,
      statusMessage: 'Use an API key: Authorization: Bearer fty_…',
    })
  }
  const { access } = await requireSignedIn(event)
  if (event.method !== 'POST') {
    setResponseHeader(event, 'Allow', 'POST')
    throw createError({ statusCode: 405, statusMessage: 'Send MCP messages with POST.' })
  }
  const asked = getRequestHeader(event, 'mcp-protocol-version')
  if (asked && !PROTOCOL_VERSIONS.includes(asked)) {
    throw createError({ statusCode: 400, statusMessage: `Unsupported MCP version ${asked}.` })
  }
  const body = await readBody(event).catch(() => undefined)
  if (body === undefined || Array.isArray(body)) {
    return {
      jsonrpc: '2.0',
      id: null,
      error: { code: -32700, message: 'Send one JSON-RPC message.' },
    }
  }

  // Each tool is an ordinary API request with the same key, from the same address.
  const authorization = getRequestHeader(event, 'authorization')!
  const forwardedFor = clientIp(event)
  const api = (path: string, init?: { method?: string; body?: unknown }) =>
    $fetch(path, {
      method: (init?.method ?? 'GET') as 'GET',
      body: init?.body as Record<string, unknown> | undefined,
      headers: { authorization, 'x-forwarded-for': forwardedFor, ...internalCallHeader() },
    })

  const answer = await handle(body, {
    access,
    destructive: key.destructive,
    api,
    version: useRuntimeConfig().version,
  })
  if (answer === null) {
    setResponseStatus(event, 202)
    return null
  }
  return answer
})
