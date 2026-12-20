import { getSetting, setSetting } from '../settings'
import { SimilarIssues } from '../reports'
import { validRepo } from '../../shared/feedback'

let similar: SimilarIssues | undefined

/** The one cache of GitHub searches for this process. */
export function useSimilarIssues(): SimilarIssues {
  similar ??= new SimilarIssues()
  return similar
}

/**
 * Where reports go: the GitHub repo for issues, and Flytower's intake (empty when a build has
 * none, which hides Send to Flytower).
 */
export function reportTargets() {
  const { reportRepo, feedbackUrl } = useRuntimeConfig().public
  return {
    repo: validRepo(String(reportRepo)) ?? 'teamflytower/flytower',
    feedbackUrl: String(feedbackUrl ?? ''),
  }
}

/** Whether this install offers reports to Flytower and GitHub (System, on by default). */
export function reportsOffered(): boolean {
  return getSetting(useDb(), 'feedback.offered') !== false
}

/** This install's random report id, made the first time it's needed. */
export function reportInstallId(): string {
  const db = useDb()
  const saved = getSetting(db, 'feedback.installId')
  if (saved) return saved
  const id = crypto.randomUUID()
  setSetting(db, 'feedback.installId', id)
  return id
}
