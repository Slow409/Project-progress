import translations from './translations.json' with { type: 'json' }

export const languages = [
  { code: 'de', label: 'Deutsch', locale: 'de-DE' },
  { code: 'en', label: 'English', locale: 'en-GB' },
  { code: 'fi', label: 'Suomi', locale: 'fi-FI' },
]

const storageKey = 'mpc-language'
const listeners = new Set()

function savedLanguage() {
  try {
    const saved = globalThis.localStorage?.getItem(storageKey)
    if (languages.some(({ code }) => code === saved)) return saved
  } catch {
    // The language can still be selected for this session when storage is disabled.
  }
  return 'en'
}

let language = savedLanguage()
if (globalThis.document) document.documentElement.lang = language

export const getLanguage = () => language
export const getIntlLocale = () => languages.find(({ code }) => code === language).locale

export function setLanguage(code) {
  if (code === language || !languages.some(option => option.code === code)) return
  language = code
  if (globalThis.document) document.documentElement.lang = code
  try { globalThis.localStorage?.setItem(storageKey, code) } catch { /* Session-only when storage is unavailable. */ }
  for (const listener of listeners) listener()
}

export function subscribeLanguage(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function tr(english, code = language) {
  if (code === 'en' || !english) return english
  const key = english.trim()
  const dictionary = translations[code]
  const translated = dictionary && Object.hasOwn(dictionary, key) && dictionary[key]
  return translated ? english.replace(key, () => translated) : english
}
