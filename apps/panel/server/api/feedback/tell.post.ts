import { z } from 'zod'
import { TEXT_MAX, TITLE_MAX } from '../../../shared/feedback'

const Body = z.object({
  kind: z.enum(['bug', 'idea']),
  title: z.string().trim().min(1, 'Give it a title.').max(TITLE_MAX),
  text: z.string().trim().min(1, 'Say what happened, or what your idea is.').max(TEXT_MAX),
  page: z.string().max(500).default(''),
})

/**
 * "Tell an admin" (#410): someone who can't send reports themselves passes one to the people
 * who can, as a personal notification. Says how many of their channels it reached, so the
 * form can be honest when nobody will hear.
 */
export default defineEventHandler(async (event) => {
  const { session } = await requireSignedIn(event)
  limit(event, 'feedback-tell', 5, 60 * 60_000)
  const body = await readValidatedBody(event, Body.parse)
  const who = session.user.name
  const what = body.kind === 'bug' ? 'a problem' : 'an idea'
  const reached = useNotify().tell({
    kind: 'feedback.told',
    title: `${who} told admins about ${what}: ${body.title}`.slice(0, 256),
    detail: `${body.text}${body.page ? `\n\nOn ${body.page}` : ''}`.slice(0, 3500),
    severity: body.kind === 'bug' ? 'warning' : 'info',
    link: /^\/(?!\/)/.test(body.page) ? body.page : null,
  })
  audit(session.user.id, 'feedback.told', null, { kind: body.kind, title: body.title })
  return { reached }
})
