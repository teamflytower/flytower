import { BUILT_IN_STARTERS } from '../starters/files'
import { Starters } from '../starters/load'

let starters: Starters | undefined

/** The built-in starters, read once. */
export function useStarters(): Starters {
  starters ??= new Starters(BUILT_IN_STARTERS)
  return starters
}
