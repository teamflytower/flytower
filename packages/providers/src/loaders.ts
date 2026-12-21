/**
 * What each loader is and can do, as plain data, so the panel's server and its pages ask the
 * loader instead of checking its name. Adding a loader means a provider and an entry here.
 * Kept free of network code so the browser can import it (`@flytower/providers/loaders`).
 */

export type LoaderId = 'vanilla' | 'fabric' | 'quilt' | 'neoforge' | 'paper' | 'purpur'
export const LOADER_IDS = [
  'vanilla',
  'fabric',
  'quilt',
  'neoforge',
  'paper',
  'purpur',
] as const satisfies readonly LoaderId[]

/** Kinds of content a server can take; mirrors `ContentKind` in content.ts. */
type Kind = 'mod' | 'plugin' | 'datapack'

export interface LoaderInfo {
  id: LoaderId
  /** Its name, as people know it. */
  name: string
  /** A few words for the loader picker. */
  description: string
  /** What the loader calls its own version, or null when it has none. */
  versionLabel: string | null
  /** The content it takes. Every loader takes datapacks. */
  accepts: readonly Kind[]
  /** The loader names Modrinth files its mods or plugins under, best match first. */
  modrinth: readonly string[]
  /** The console command that reloads datapacks. */
  reload: string
  /**
   * How it reads PROXY headers for real player addresses behind the router: our mod,
   * Paper's own setting, or not at all.
   */
  proxy: 'mod' | 'paper' | null
  /**
   * Its name in a Modrinth modpack's (.mrpack) dependencies, or null when players' modpacks
   * can't be made from it.
   */
  modpack: string | null
  /**
   * True when the server is made by running the loader's installer, which fills `libraries/`
   * with the server's own files (rather than a jar that unpacks itself).
   */
  installer: boolean
}

/** Plugin platforms whose plugins run on Paper. */
export const PLUGIN_LOADERS = ['paper', 'bukkit', 'spigot', 'purpur'] as const

export const LOADERS: Record<LoaderId, LoaderInfo> = {
  fabric: {
    id: 'fabric',
    name: 'Fabric',
    description: 'Runs Fabric mods',
    versionLabel: 'Fabric loader',
    accepts: ['mod', 'datapack'],
    modrinth: ['fabric'],
    reload: 'reload',
    proxy: 'mod',
    modpack: 'fabric-loader',
    installer: false,
  },
  neoforge: {
    id: 'neoforge',
    name: 'NeoForge',
    description: 'Runs NeoForge mods',
    versionLabel: 'NeoForge version',
    accepts: ['mod', 'datapack'],
    modrinth: ['neoforge'],
    reload: 'reload',
    // Real addresses come with flytower-probe (#424).
    proxy: null,
    modpack: 'neoforge',
    installer: true,
  },
  paper: {
    id: 'paper',
    name: 'Paper',
    description: 'Faster vanilla, runs plugins',
    versionLabel: 'Paper build',
    accepts: ['plugin', 'datapack'],
    modrinth: PLUGIN_LOADERS,
    // Plugins can register their own `reload`; the namespaced one is always Minecraft's.
    reload: 'minecraft:reload',
    proxy: 'paper',
    modpack: null,
    installer: false,
  },
  purpur: {
    id: 'purpur',
    name: 'Purpur',
    description: 'Paper with more settings',
    versionLabel: 'Purpur build',
    accepts: ['plugin', 'datapack'],
    modrinth: PLUGIN_LOADERS,
    reload: 'minecraft:reload',
    // Purpur reads Paper's config/paper-global.yml.
    proxy: 'paper',
    modpack: null,
    installer: false,
  },
  quilt: {
    id: 'quilt',
    name: 'Quilt',
    description: 'Runs Quilt and most Fabric mods',
    versionLabel: 'Quilt loader',
    accepts: ['mod', 'datapack'],
    modrinth: ['quilt', 'fabric'],
    reload: 'reload',
    // Real addresses come with flytower-probe (#424).
    proxy: null,
    modpack: 'quilt-loader',
    installer: true,
  },
  vanilla: {
    id: 'vanilla',
    name: 'Vanilla',
    description: 'Plain Minecraft',
    versionLabel: null,
    accepts: ['datapack'],
    modrinth: [],
    reload: 'reload',
    proxy: null,
    modpack: null,
    installer: false,
  },
}

/** Whether the loader takes mods, plugins, or only datapacks. */
export function contentFamily(id: LoaderId): 'mods' | 'plugins' | null {
  const { accepts } = LOADERS[id]
  return accepts.includes('mod') ? 'mods' : accepts.includes('plugin') ? 'plugins' : null
}
