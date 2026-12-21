/** The built-in starters, bundled into the server as text. Add a file here and in ORDER. */
import community from 'raw:./community.yaml'
import creativeFlat from 'raw:./creative-flat.yaml'
import fastSurvival from 'raw:./fast-survival.yaml'
import smallMachine from 'raw:./small-machine.yaml'
import survival from 'raw:./survival.yaml'

export const BUILT_IN_STARTERS: Record<string, string> = {
  'survival.yaml': survival,
  'fast-survival.yaml': fastSurvival,
  'creative-flat.yaml': creativeFlat,
  'community.yaml': community,
  'small-machine.yaml': smallMachine,
}
