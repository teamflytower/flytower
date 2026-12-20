/**
 * Where to read about an installed mod, plugin or datapack, if it has a page. A Hangar
 * plugin's page is owner/project, and the lock keeps only the project, so the owner comes from
 * its download address (https://hangarcdn.papermc.io/plugins/<owner>/<project>/versions/...).
 */
export function contentPage(item: { source: string; slug: string; url?: string }): string | null {
  if (item.source === 'modrinth') return `https://modrinth.com/project/${item.slug}`
  if (item.source === 'vanillatweaks') return 'https://vanillatweaks.net/picker/datapacks/'
  if (item.source === 'hangar' && item.url) {
    const m = /\/plugins\/([\w.-]+)\/([\w.-]+)\/versions\//.exec(item.url)
    if (m && m[2]!.toLowerCase() === item.slug.toLowerCase()) {
      return `https://hangar.papermc.io/${m[1]}/${m[2]}`
    }
  }
  return null
}
