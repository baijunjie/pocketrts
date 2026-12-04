import brand from '../../brand.json' with { type: 'json' }

export const site = {
  name: brand.name,
  origin: 'https://pocketrts.com',
  operator: 'BaiJunjie',
  copyrightYear: 2026,
  email: 'bjj19851010@gmail.com',
  game: {
    name: 'Pocket War',
    url: 'https://war.pocketrts.com/',
    icon: { src: 'https://war.pocketrts.com/icon-512.png', width: 512, height: 512 },
    logo: { src: 'https://war.pocketrts.com/assets/pocket-war-logo.webp', width: 1280, height: 266 },
  },
}

const localizedNames: Partial<Record<string, string>> = brand.localizedNames
const lastSpace = site.name.lastIndexOf(' ')

export const siteWordmark = {
  name: lastSpace < 0 ? site.name : site.name.slice(0, lastSpace),
  accent: lastSpace < 0 ? '' : site.name.slice(lastSpace + 1),
}

export function siteNameParams(locale: string) {
  return { siteName: site.name, localizedSiteName: localizedNames[locale] ?? site.name }
}

export function formatSiteName(message: string, locale: string) {
  const { siteName, localizedSiteName } = siteNameParams(locale)
  return message.replace(/\{(?:siteName|localizedSiteName)\}/g,
    token => token === '{siteName}' ? siteName : localizedSiteName)
}

export const principles = [
  { key: 'easy', body: 'easyBody' },
  { key: 'mobile', body: 'mobileBody' },
  { key: 'friends', body: 'friendsBody' },
] as const

export const questions = [
  { question: 'aboutQuestion', answer: 'intro' },
  { question: 'faqPlayModesQuestion', answer: 'faqPlayModesAnswer' },
  { question: 'faqTrainingQuestion', answer: 'faqTrainingAnswer' },
  { question: 'faqWinningQuestion', answer: 'faqWinningAnswer' },
] as const
