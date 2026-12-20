import { ReportError, SendBody, sendReport } from '../../reports'

/**
 * Sends a bug report or idea to Flytower (#410), with the diagnostics the person kept and up
 * to three screenshots. Answers with Flytower's reference and records it in Activity.
 */
export default defineEventHandler(async (event) => {
  const { session } = await requirePermission(event, 'system.feedback')
  const { feedbackUrl } = reportTargets()
  if (!reportsOffered()) {
    throw createError({
      statusCode: 409,
      statusMessage: 'Reporting is switched off on this panel.',
    })
  }
  if (!feedbackUrl) {
    throw createError({
      statusCode: 404,
      statusMessage: "This build doesn't send reports to Flytower. Open it on GitHub instead.",
    })
  }
  // Flytower's intake allows a few a day; this stops a stuck button spending them.
  limit(event, 'feedback-send', 5, 60 * 60_000)
  const body = await readValidatedBody(event, SendBody.parse)
  try {
    const reference = await sendReport(body, {
      url: feedbackUrl,
      version: useRuntimeConfig().version,
      installId: reportInstallId(),
    })
    audit(session.user.id, 'feedback.sent', null, {
      kind: body.kind,
      title: body.title,
      reference,
    })
    return { reference }
  } catch (err) {
    if (err instanceof ReportError) {
      throw createError({ statusCode: err.status, statusMessage: err.message })
    }
    throw err
  }
})
