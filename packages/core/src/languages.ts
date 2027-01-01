/** Languages to read a chat in, by their code, with their name in English (for the AI) and their own. */
export const languages = [
  { code: "en", name: "English", own: "English" },
  { code: "ml", name: "Malayalam", own: "മലയാളം" },
  { code: "hi", name: "Hindi", own: "हिन्दी" },
  { code: "ta", name: "Tamil", own: "தமிழ்" },
  { code: "kn", name: "Kannada", own: "ಕನ್ನಡ" },
  { code: "te", name: "Telugu", own: "తెలుగు" },
  { code: "mr", name: "Marathi", own: "मराठी" },
  { code: "bn", name: "Bengali", own: "বাংলা" },
  { code: "gu", name: "Gujarati", own: "ગુજરાતી" },
  { code: "pa", name: "Punjabi", own: "ਪੰਜਾਬੀ" },
  { code: "ur", name: "Urdu", own: "اردو" },
  { code: "ar", name: "Arabic", own: "العربية" },
  { code: "fr", name: "French", own: "Français" },
  { code: "es", name: "Spanish", own: "Español" },
  { code: "pt", name: "Portuguese", own: "Português" },
  { code: "de", name: "German", own: "Deutsch" },
  { code: "nl", name: "Dutch", own: "Nederlands" },
  { code: "it", name: "Italian", own: "Italiano" },
  { code: "tr", name: "Turkish", own: "Türkçe" },
  { code: "ru", name: "Russian", own: "Русский" },
  { code: "id", name: "Indonesian", own: "Bahasa Indonesia" },
  { code: "zh", name: "Chinese", own: "中文" },
] as const;

export type LanguageCode = (typeof languages)[number]["code"];

export const languageName = (code: string): string | null =>
  languages.find((l) => l.code === code)?.name ?? null;

/** The one for a phone's language ("en-IN"), or English. */
export const languageOf = (locale: string): LanguageCode =>
  languages.find((l) => l.code === locale.toLowerCase().split(/[-_]/)[0])?.code ?? "en";
