import type { LocaleCode } from '~~/shared/locales'

export function useLanguagePreference() {
  return useCookie<LocaleCode | 'pt-BR' | null>('pocketrts_language', {
    path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax',
  })
}
