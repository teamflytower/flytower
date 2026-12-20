import { z } from 'zod'
import {
  can,
  canAnywhere,
  isServerPermission,
  type Access,
  type Permission,
} from '../../shared/permissions'

/**
 * The tools Flytower's MCP server offers (#127). Each one calls the panel's own HTTP API with
 * the caller's API key, so permissions, scope, passkey-level checks, rate limits and Activity
 * are exactly the API's. A tool is listed only when the key could use it somewhere.
 */

/** Calls the API as the key behind this MCP request. */
export type ApiCall = (
  path: string,
  init?: { method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown },
) => Promise<unknown>

export interface Tool {
  name: string
  title: string
  description: string
  /** What the key needs, on at least one server for server permissions. */
  needs: Permission
  /** Only for keys made with destructive actions allowed. */
  destructive?: boolean
  readOnly?: boolean
  input: z.ZodObject
  run: (args: Record<string, unknown>, api: ApiCall) => Promise<unknown>
}

const server = z.string().min(1).max(40).describe("The server's name (its id, such as survival)")
const enc = encodeURIComponent
const at = (args: Record<string, unknown>) => `/api/servers/${enc(String(args.server))}`

/** The server's name typed back, as the panel asks a person to. */
const confirm = z
  .string()
  .describe("The server's name typed back, to confirm. It must match exactly.")

function checkConfirm(args: Record<string, unknown>) {
  if (args.confirm !== args.server) {
    throw new ToolError(`Set confirm to "${String(args.server)}" to go ahead.`)
  }
}

/** A failure the assistant is shown, so it can correct itself. */
export class ToolError extends Error {}

const power = (action: 'start' | 'stop' | 'restart', title: string, description: string): Tool => ({
  name: `${action}_server`,
  title,
  description,
  needs: 'server.power',
  input: z.object({ server }),
  run: (a, api) => api(`${at(a)}/${action}`, { method: 'POST' }),
})

export const TOOLS: Tool[] = [
  {
    name: 'list_servers',
    title: 'List servers',
    description:
      'Every Minecraft server this key can see, with its status (running, stopped, starting and so on), game version, loader and address.',
    needs: 'server.view',
    readOnly: true,
    input: z.object({}),
    run: (_, api) => api('/api/servers'),
  },
  {
    name: 'get_server',
    title: 'Server details',
    description: "One server's status and settings.",
    needs: 'server.view',
    readOnly: true,
    input: z.object({ server }),
    run: (a, api) => api(at(a)),
  },
  power('start', 'Start a server', 'Starts a stopped server.'),
  power('stop', 'Stop a server', 'Stops a running server. Players on it are disconnected.'),
  power('restart', 'Restart a server', 'Stops and starts a server. Players are disconnected.'),
  {
    name: 'send_command',
    title: 'Run a console command',
    description:
      'Runs a command in the server console, without the leading slash (for example "say Hello" or "time set day"), and returns its reply. Anything an operator can type.',
    needs: 'console.command',
    input: z.object({ server, command: z.string().min(1).max(1000) }),
    run: (a, api) => api(`${at(a)}/command`, { method: 'POST', body: { command: a.command } }),
  },
  {
    name: 'read_log',
    title: 'Read the console log',
    description:
      "The last lines of the server's live log (latest.log), optionally only lines containing some text. The log shows players' IP addresses.",
    needs: 'console.read',
    readOnly: true,
    input: z.object({
      server,
      lines: z.number().int().min(1).max(500).default(100).describe('How many lines, newest last'),
      contains: z.string().max(200).default('').describe('Only lines containing this text'),
    }),
    run: async (a, api) => {
      const q = new URLSearchParams({ name: 'latest.log', q: String(a.contains ?? '') })
      const log = (await api(`${at(a)}/logs/view?${q}`)) as { lines: string[]; matched: number }
      const n = Number(a.lines ?? 100)
      return { lines: log.lines.slice(-n), matched: log.matched }
    },
  },
  {
    name: 'list_players',
    title: 'Players',
    description: "Who's online now, and the whitelist, operators and bans.",
    needs: 'server.view',
    readOnly: true,
    input: z.object({ server }),
    run: (a, api) => api(`${at(a)}/players`),
  },
  {
    name: 'manage_player',
    title: 'Manage a player',
    description:
      'Adds or removes a player from the whitelist, makes them an operator or not, bans, pardons or kicks them.',
    needs: 'players.manage',
    input: z.object({
      server,
      action: z.enum(['whitelist-add', 'whitelist-remove', 'op', 'deop', 'ban', 'pardon', 'kick']),
      player: z.string().min(1).max(16).describe('Minecraft username'),
      reason: z.string().max(200).optional().describe('For bans and kicks'),
    }),
    run: (a, api) =>
      api(`${at(a)}/players`, {
        method: 'POST',
        body: { action: a.action, player: a.player, reason: a.reason },
      }),
  },
  {
    name: 'server_metrics',
    title: 'Server metrics',
    description: 'CPU, memory and player counts over the last hour.',
    needs: 'server.view',
    readOnly: true,
    input: z.object({ server }),
    run: (a, api) => api(`${at(a)}/metrics`),
  },
  {
    name: 'list_backups',
    title: 'List backups',
    description: "A server's backups, newest first, and its backup schedule.",
    needs: 'server.view',
    readOnly: true,
    input: z.object({ server }),
    run: (a, api) => api(`${at(a)}/backups`),
  },
  {
    name: 'create_backup',
    title: 'Take a backup',
    description: 'Backs the server up now. Returns a job id; check it with get_job.',
    needs: 'backups.create',
    input: z.object({ server, note: z.string().max(200).optional() }),
    run: (a, api) => api(`${at(a)}/backups`, { method: 'POST', body: { note: a.note } }),
  },
  {
    name: 'get_job',
    title: 'Job progress',
    description: 'How a backup, restore or other long job is getting on.',
    needs: 'server.view',
    readOnly: true,
    input: z.object({ job: z.number().int().positive() }),
    run: (a, api) => api(`/api/jobs/${Number(a.job)}`),
  },
  {
    name: 'recent_activity',
    title: 'Recent activity',
    description: 'Who did what recently, newest first, optionally for one server.',
    needs: 'server.view',
    readOnly: true,
    input: z.object({
      server: server.optional(),
      limit: z.number().int().min(1).max(100).default(25),
    }),
    run: (a, api) => {
      const q = new URLSearchParams({ limit: String(a.limit ?? 25) })
      if (a.server) q.set('server', String(a.server))
      return api(`/api/audit?${q}`)
    },
  },

  // Destructive: only for keys made with destructive actions allowed, and confirmed.
  {
    name: 'restore_backup',
    title: 'Restore a backup',
    description:
      "Replaces the server's world with a backup. The server stops while it runs. Returns a job id.",
    needs: 'backups.restore',
    destructive: true,
    input: z.object({ server, backup: z.number().int().positive(), confirm }),
    run: (a, api) => {
      checkConfirm(a)
      return api(`${at(a)}/backups/${Number(a.backup)}/restore`, { method: 'POST' })
    },
  },
  {
    name: 'delete_backup',
    title: 'Delete a backup',
    description: 'Deletes one backup for good.',
    needs: 'backups.delete',
    destructive: true,
    input: z.object({ server, backup: z.number().int().positive(), confirm }),
    run: (a, api) => {
      checkConfirm(a)
      return api(`${at(a)}/backups/${Number(a.backup)}`, { method: 'DELETE' })
    },
  },
  {
    name: 'reset_world',
    title: 'Reset the world',
    description:
      'Backs the world up, then replaces it with a new one: the same seed, a random one, or a given seed. Returns a job id.',
    needs: 'world.manage',
    destructive: true,
    input: z.object({
      server,
      seed: z
        .string()
        .max(64)
        .optional()
        .describe('A seed, "keep" for the same seed, or leave out for a random one'),
      confirm,
    }),
    run: (a, api) => {
      checkConfirm(a)
      const seed =
        a.seed === 'keep' ? { keep: true } : a.seed ? { seed: String(a.seed) } : { random: true }
      return api(`${at(a)}/world/reset`, { method: 'POST', body: seed })
    },
  },
  {
    name: 'gather_diagnostics',
    title: 'Gather diagnostics for a report',
    description:
      "What a bug report or idea for Flytower would include: Flytower's version and machine, recent panel errors, the server's setup and content, and the panel's and agent's last log lines. Names, addresses, players and secrets are already scrubbed. Each section says whether the report form includes it by default; nothing is sent anywhere.",
    needs: 'system.feedback',
    readOnly: true,
    input: z.object({
      kind: z.enum(['bug', 'idea']).default('bug').describe('A bug report or an idea'),
      server: z.string().min(1).max(40).optional().describe('The server it is about, if any'),
    }),
    run: (a, api) => {
      const q = new URLSearchParams({ kind: String(a.kind) })
      if (a.server) q.set('server', String(a.server))
      return api(`/api/feedback/diagnostics?${q}`)
    },
  },
  {
    name: 'delete_server',
    title: 'Delete a server',
    description:
      'Deletes a server. Flytower archives its folder first, so it can still be recovered from the machine.',
    needs: 'server.delete',
    destructive: true,
    input: z.object({ server, confirm }),
    run: (a, api) => {
      checkConfirm(a)
      return api(at(a), { method: 'DELETE', body: { confirm: a.confirm } })
    },
  },
]

/** The tools this key could use. */
export function toolsFor(access: Access, destructive: boolean): Tool[] {
  return TOOLS.filter(
    (t) =>
      (!t.destructive || destructive) &&
      (isServerPermission(t.needs) ? canAnywhere(access, t.needs) : can(access, t.needs)),
  )
}

/** A tool as `tools/list` describes it. */
export function describeTool(t: Tool) {
  return {
    name: t.name,
    title: t.title,
    description: t.description,
    inputSchema: z.toJSONSchema(t.input, { io: 'input' }),
    annotations: {
      title: t.title,
      readOnlyHint: !!t.readOnly,
      destructiveHint: !!t.destructive,
      idempotentHint: !!t.readOnly,
      openWorldHint: false,
    },
  }
}
