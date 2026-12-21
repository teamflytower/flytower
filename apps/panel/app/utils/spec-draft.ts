/** Where the wizard leaves a spec for From YAML to open, so Edit as YAML carries it across. */
export const SPEC_DRAFT_KEY = 'flytower:spec-draft'

/** Takes the spec the wizard left, once. */
export function takeSpecDraft(): string | null {
  try {
    const draft = sessionStorage.getItem(SPEC_DRAFT_KEY)
    sessionStorage.removeItem(SPEC_DRAFT_KEY)
    return draft
  } catch {
    return null
  }
}
