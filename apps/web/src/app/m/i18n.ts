import messages from "./messages.json";

export type Language = "th" | "en";
export type MessageKey = keyof typeof messages.th;

// Both assignments are intentional: catch missing keys in either language at build time.
const english: Record<keyof typeof messages.th, string> = messages.en;
const thai: Record<keyof typeof messages.en, string> = messages.th;
export const dictionary: Record<Language, Record<MessageKey, string>> = {
  th: thai,
  en: english,
};

export const LANGUAGE_STORAGE_KEY = "double-h.language";

export function readLanguage(): Language {
  try {
    return window.localStorage.getItem(LANGUAGE_STORAGE_KEY) === "en" ? "en" : "th";
  } catch {
    return "th";
  }
}

export function saveLanguage(language: Language): void {
  try {
    window.localStorage.setItem(LANGUAGE_STORAGE_KEY, language);
  } catch {
    // Storage is optional; the current page still works in memory.
  }
}
