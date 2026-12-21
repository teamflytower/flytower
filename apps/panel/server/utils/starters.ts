import type { Starter } from '../../shared/starters'
import { BUILT_IN_STARTERS } from '../starters/files'
import { Starters } from '../starters/load'
import { SavedStarters } from '../starters/saved'

let starters: Starters | undefined

/** The built-in starters, read once. */
export function useStarters(): Starters {
  starters ??= new Starters(BUILT_IN_STARTERS)
  return starters
}

/** Starters saved on this panel. */
export function useSavedStarters(): SavedStarters {
  return new SavedStarters(useDb())
}

/** A saved or built-in starter by id. */
export function findStarter(id: string): Starter | undefined {
  return useSavedStarters().get(id) ?? useStarters().get(id)
}

/** Runs a save, turning "too many" into a 409. */
export function saveStarter(save: () => string): string {
  try {
    return save()
  } catch (err) {
    throw createError({ statusCode: 409, statusMessage: (err as Error).message })
  }
}
