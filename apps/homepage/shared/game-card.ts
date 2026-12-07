type GameImage = { src: string; width: number; height: number }

type GameCopy = {
  name: string
  description: string
  playLabel: string
  url: string
  imageAlt?: string
  status?: string
}

export type GameCard = {
  defaultLocale: string
  locales: ReadonlyMap<string, GameCopy>
  image?: GameImage
  icon?: GameImage
  logo?: GameImage
}

function record(value: unknown): Record<string, unknown> | undefined {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>
  }
}

function string(value: unknown) {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

function webUrl(value: unknown, base: URL) {
  const path = string(value)
  if (!path) return
  try {
    const url = new URL(path, base)
    if (!url.username && !url.password && (url.protocol === 'https:' ||
      (url.protocol === 'http:' && url.origin === base.origin))) {
      return url.href
    }
  } catch {
    return
  }
}

function parseImage(value: unknown, base: URL): GameImage | undefined {
  const image = record(value)
  if (!image) return
  const { width, height } = image
  const src = webUrl(image.src, base)
  if (src && typeof width === 'number' && Number.isSafeInteger(width) && width > 0 &&
    typeof height === 'number' && Number.isSafeInteger(height) && height > 0) {
    return { src, width, height }
  }
}

export function parseGameCard(value: unknown, base: URL): GameCard {
  const resource = record(value)
  const defaultLocale = string(resource?.defaultLocale)
  const translations = record(resource?.locales)
  if (resource?.version !== 1 || !defaultLocale || !translations) {
    throw new Error('Invalid game card')
  }

  const locales = new Map<string, GameCopy>()
  for (const [locale, value] of Object.entries(translations)) {
    const copy = record(value)
    if (!copy) continue
    const name = string(copy.name)
    const description = string(copy.description)
    const playLabel = string(copy.playLabel)
    const url = webUrl(copy.url, base)
    if (name && description && playLabel && url) {
      locales.set(locale, { name, description, playLabel, url,
        imageAlt: string(copy.imageAlt), status: string(copy.status) })
    }
  }
  if (!locales.has(defaultLocale)) throw new Error('Invalid default game card locale')

  return {
    defaultLocale, locales,
    image: parseImage(resource.image, base),
    icon: parseImage(resource.icon, base),
    logo: parseImage(resource.logo, base),
  }
}
