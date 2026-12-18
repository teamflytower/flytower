/** Experiments as the browser sees them: what's running, and what's on offer. */

/** The test build running, for the banner on every page. */
export interface RunningExperiment {
  build: string
  kind: 'pr' | 'nightly'
  version: string
  /** A pull request build's number. */
  number: number | null
  title: string | null
  url: string
  /** Whether the pull request is still open; `unknown` when GitHub couldn't be asked. */
  state: 'open' | 'merged' | 'closed' | 'unknown'
  /** The version that ran before, or null if this build was installed by hand. */
  from: string | null
  since: string | null
  /** A nightly's pull requests. */
  includes: { number: number; title?: string }[]
}

export interface ExperimentBuild {
  tag: string
  version: string
  url: string
  publishedAt: string
  notes: string
}

export interface OfferedExperiment {
  number: number
  title: string
  body: string
  author: string
  url: string
  draft: boolean
  behind: number | null
  stale: boolean
  build: ExperimentBuild
}

export interface ExperimentsStatus {
  enabled: boolean
  running: RunningExperiment | null
  /** Where going back goes: the newest release on the chosen channel. */
  backTo: { channel: 'stable' | 'beta'; version: string | null }
  offered: OfferedExperiment[]
  nightly:
    | (ExperimentBuild & {
        includes: { number: number; title?: string }[]
        skipped: { number: number; title?: string; reason: string }[]
      })
    | null
  checkError: string | null
}
