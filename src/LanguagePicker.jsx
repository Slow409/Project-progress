import { languages, setLanguage, tr } from './locale.js'

export default function LanguagePicker({ language }) {
  return (
    <div className="language-picker" role="group" aria-label={tr('Language selection')}>
      {languages.map(({ code, label }) => (
        <button key={code} type="button" aria-label={label} aria-pressed={language === code}
          title={label} lang={code} onClick={() => setLanguage(code)}>
          <span className={`language-flag flag-${code}`} aria-hidden="true" />
        </button>
      ))}
    </div>
  )
}
