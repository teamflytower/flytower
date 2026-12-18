import ExperimentConfirmModal from '~/components/ExperimentConfirmModal.vue'

interface UpdateState {
  last: { state: string; to: string; reason: string | null } | null
}

const channelName = (c: string) => (c === 'beta' ? 'Beta' : 'Stable')

/**
 * Trying a pull request's build or a nightly, and going back. Both ask for confirmation and a
 * passkey, then follow the panel's restart as an update does.
 */
export function useTestBuilds() {
  const overlay = useOverlay()
  const confirm = overlay.create(ExperimentConfirmModal)
  const withElevation = useElevation()
  const toast = useToast()
  const working = useState<string | null>('test-build-working', () => null)

  /** The panel restarts partway; wait for it to come back on `target`, then reload. */
  async function follow(target: string) {
    const deadline = Date.now() + 4 * 60_000
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 3000))
      const s = await $fetch<UpdateState>('/api/system/updates').catch(() => null)
      if (!s?.last || s.last.to !== target || s.last.state === 'running') continue
      if (s.last.state === 'succeeded') {
        toast.add({ title: `Flytower ${target} is running`, color: 'success' })
        window.location.reload()
        return
      }
      toast.add({
        title: s.last.state === 'rolled-back' ? 'Switching rolled back' : 'Switching failed',
        description: s.last.reason ?? undefined,
        color: 'error',
      })
      return
    }
    toast.add({
      title: 'Still switching',
      description: 'Check back in a minute.',
      color: 'warning',
    })
  }

  async function run(key: string, call: () => Promise<{ version: string }>) {
    working.value = key
    try {
      const { version } = await withElevation(call)
      await follow(version)
    } catch (err) {
      toast.add({ title: "Couldn't switch", description: errorMessage(err), color: 'error' })
    } finally {
      working.value = null
    }
  }

  /**
   * Tries `build`. `what` names it ("pull request #116", "the nightly build"); `trying` is
   * whether a test build already runs; `quiet` skips the confirm (a newer nightly on Nightly).
   */
  async function tryBuild(build: string, what: string, trying: boolean, quiet = false) {
    if (!quiet) {
      const ok = await confirm.open({
        title: `Try ${what}?`,
        description:
          'A test build, not a release: it may have rough edges, and its changes may never ship as they are.',
        confirmLabel: 'Try it',
        points: [
          trying
            ? 'The database is put back as it was before the first test build, then this one starts from there.'
            : 'Flytower copies its database (people, settings, schedules and the rest) before switching.',
          'Going back puts that copy back, so anything changed while trying it is lost.',
          "Worlds and server files aren't copied. Take a backup of anything you care about first.",
          'Minecraft servers keep running. The panel restarts and comes back in under a minute.',
        ],
      }).result
      if (!ok) return
    }
    await run(build, () =>
      $fetch<{ version: string }>('/api/system/experiments/try', {
        method: 'POST',
        body: { build },
      }),
    )
  }

  /** Goes back to the newest release on `channel`, putting the database back. */
  async function leave(channel: string, since: string | null) {
    const ok = await confirm.open({
      title: `Go back to ${channelName(channel)}?`,
      description: `Flytower installs the newest ${channel === 'beta' ? 'beta or stable release' : 'stable release'} and puts its database back as it was${since ? ` on ${formatDateTime(since)}` : ''}.`,
      confirmLabel: `Back to ${channelName(channel)}`,
      points: [
        'Anything changed since then (people, settings, schedules and the rest) is lost.',
        'Minecraft servers keep running. The panel restarts and comes back in under a minute.',
      ],
    }).result
    if (!ok) return
    await run('leave', () =>
      $fetch<{ version: string }>('/api/system/experiments/leave', { method: 'POST' }),
    )
  }

  return { working, tryBuild, leave, channelName }
}
