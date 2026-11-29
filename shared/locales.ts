export const defaultLocale = 'en'

const languages = [
  ['ar', 'العربية', 'ar_AR'],
  ['de', 'Deutsch', 'de_DE'],
  ['en', 'English', 'en_US'],
  ['es', 'Español', 'es_ES'],
  ['fr', 'Français', 'fr_FR'],
  ['hi', 'हिन्दी', 'hi_IN'],
  ['id', 'Bahasa Indonesia', 'id_ID'],
  ['it', 'Italiano', 'it_IT'],
  ['ja', '日本語', 'ja_JP'],
  ['ko', '한국어', 'ko_KR'],
  ['pt-BR', 'Português (Brasil)', 'pt_BR'],
  ['ru', 'Русский', 'ru_RU'],
  ['th', 'ไทย', 'th_TH'],
  ['tr', 'Türkçe', 'tr_TR'],
  ['vi', 'Tiếng Việt', 'vi_VN'],
  ['zh-CN', '简体中文', 'zh_CN'],
  ['zh-TW', '繁體中文', 'zh_TW'],
] as const

export const locales = languages.map(([code, name, ogLocale]) => ({
  code,
  language: code,
  name,
  ogLocale,
  file: `${code}.ts`,
  dir: code === 'ar' ? 'rtl' as const : 'ltr' as const,
}))

export type LocaleCode = typeof locales[number]['code']

export function homePath(code: LocaleCode) {
  return code === defaultLocale ? '/' : `/${code}/`
}

export function markdownPath(code: LocaleCode) {
  return code === defaultLocale ? '/index.md' : `/${code}.md`
}

export const homePaths = locales.map(({ code }) => homePath(code))
