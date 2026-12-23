export const repository = 'https://github.com/baijunjie/pocketrts'
export const examples = repository + '/blob/main/docs/rts-integration.md'
export const npmRegistry = 'https://www.npmjs.com/package/'

export interface PackageEntry {
  id: string
  name: string
  demo: string
  path: string
  source: string
  local: string
  npm: string
  description: string
  hint: string | null
  levels: { path: string, label: string }[]
}
