"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import { dictionary, readLanguage, saveLanguage, type Language, type MessageKey } from "./i18n";

type LanguageContextValue = {
  language: Language;
  changeLanguage: (language: Language) => void;
  t: (key: MessageKey) => string;
};

const LanguageContext = createContext<LanguageContextValue | null>(null);

export function LanguageProvider({ children }: { children: ReactNode }) {
  const [ready, setReady] = useState(false);
  const [language, setLanguage] = useState<Language>("th");

  useEffect(() => {
    setLanguage(readLanguage());
    setReady(true);
    const previousLanguage = document.documentElement.lang;
    return () => { document.documentElement.lang = previousLanguage; };
  }, []);

  useEffect(() => {
    document.documentElement.lang = language;
  }, [language]);

  function changeLanguage(next: Language) {
    setLanguage(next);
    saveLanguage(next);
  }

  return (
    <LanguageContext.Provider value={{ language, changeLanguage, t: (key) => dictionary[language][key] }}>
      <div lang={language} style={{ visibility: ready ? "visible" : "hidden" }}>{children}</div>
    </LanguageContext.Provider>
  );
}

export function useLanguage() {
  const context = useContext(LanguageContext);
  if (!context) throw new Error("useLanguage requires LanguageProvider");
  return context;
}
