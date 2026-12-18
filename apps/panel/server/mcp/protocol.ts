import { z } from 'zod'
import type { Access } from '../../shared/permissions'
import { describeTool, toolsFor, ToolError, type ApiCall } from './tools'

/**
 * A small, stateless MCP server (Streamable HTTP, JSON answers) for Flytower (#127). It needs
 * only initialize, ping, tools/list and tools/call, so it's written here rather than pulled
 * in as a dependency. Every request carries its API key, so there's no session to keep.
 */

/** Newest first. A client asking for one we don't know gets the newest. */
export const PROTOCOL_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26']

const Request = z.object({
  jsonrpc: z.literal('2.0'),
  id: z.union([z.string(), z.number()]).optional(),
  method: z.string(),
  params: z.record(z.string(), z.unknown()).optional(),
})

export interface Caller {
  access: Access
  destructive: boolean
  api: ApiCall
  version: string
}

type Id = string | number | null
const reply = (id: Id, result: unknown) => ({ jsonrpc: '2.0' as const, id, result })
const fail = (id: Id, code: number, message: string) => ({
  jsonrpc: '2.0' as const,
  id,
  error: { code, message },
})

const INSTRUCTIONS =
  "Flytower runs Minecraft servers. Use list_servers first to learn the servers' names. " +
  'Destructive tools need the server name typed back in confirm; ask the person before using them.'

/**
 * Answers one JSON-RPC message. Null for a notification or a response, which get no answer
 * (the route sends 202).
 */
export async function handle(raw: unknown, caller: Caller) {
  const parsed = Request.safeParse(raw)
  if (!parsed.success) {
    // A response from the client (we never ask it anything), or junk.
    if (raw && typeof raw === 'object' && 'jsonrpc' in raw && !('method' in raw)) return null
    return fail(null, -32600, 'Invalid request.')
  }
  const { id, method, params } = parsed.data
  if (id === undefined) return null
  switch (method) {
    case 'initialize': {
      const asked = typeof params?.protocolVersion === 'string' ? params.protocolVersion : ''
      return reply(id, {
        protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'flytower', title: 'Flytower', version: caller.version },
        instructions: INSTRUCTIONS,
      })
    }
    case 'ping':
      return reply(id, {})
    case 'tools/list':
      return reply(id, {
        tools: toolsFor(caller.access, caller.destructive).map(describeTool),
      })
    case 'tools/call':
      return reply(id, await callTool(params ?? {}, caller))
    default:
      return fail(id, -32601, `Unknown method ${method}.`)
  }
}

/** Runs a tool. Failures go back as a result with isError, so the assistant can see them. */
async function callTool(params: Record<string, unknown>, caller: Caller) {
  const name = String(params.name ?? '')
  const tool = toolsFor(caller.access, caller.destructive).find((t) => t.name === name)
  if (!tool) return errorResult(`No tool called ${name} is available to this key.`)
  const args = tool.input.safeParse(params.arguments ?? {})
  if (!args.success) {
    return errorResult(
      `Those arguments aren't right: ${args.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ')}`,
    )
  }
  try {
    const out = await tool.run(args.data as Record<string, unknown>, caller.api)
    const structured = out && typeof out === 'object' && !Array.isArray(out) ? out : { result: out }
    return {
      content: [{ type: 'text', text: JSON.stringify(out ?? null) }],
      structuredContent: structured,
      isError: false,
    }
  } catch (err) {
    if (err instanceof ToolError) return errorResult(err.message)
    return errorResult(apiErrorMessage(err))
  }
}

function errorResult(text: string) {
  return { content: [{ type: 'text', text }], isError: true }
}

/** The API's own message for a failed call, such as "You don't have permission to do that." */
export function apiErrorMessage(err: unknown): string {
  const e = err as {
    statusCode?: number
    statusMessage?: string
    data?: { statusMessage?: string; message?: string }
    message?: string
  }
  const msg = e.data?.statusMessage ?? e.data?.message ?? e.statusMessage ?? e.message
  return e.statusCode ? `${e.statusCode}: ${msg}` : (msg ?? 'Something went wrong.')
}
