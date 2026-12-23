import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import type { AssocCategory } from "./types";

export type LocaleMode = "system" | "zh" | "en";
export type ResolvedLocale = "zh" | "en";

export const LOCALE_STORAGE_KEY = "latch-locale-mode";

export function readStoredLocaleMode(): LocaleMode {
  try {
    const raw = localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === "zh" || raw === "en" || raw === "system") return raw;
  } catch {
    // ignore
  }
  return "system";
}

export function resolveLocale(mode: LocaleMode): ResolvedLocale {
  if (mode === "zh" || mode === "en") return mode;
  if (typeof navigator !== "undefined") {
    const lang = (navigator.language || "").toLowerCase();
    if (lang.startsWith("zh")) return "zh";
    if (lang.length > 0) return "en";
  }
  return "zh";
}

const CATEGORY_LABELS_ZH: Record<AssocCategory | "all", string> = {
  all: "全部",
  documents: "文档",
  images: "图片",
  video: "视频",
  audio: "音频",
  archives: "压缩",
  code: "代码",
  web_protocols: "网页",
  other: "其他",
};

const CATEGORY_LABELS_EN: Record<AssocCategory | "all", string> = {
  all: "All",
  documents: "Docs",
  images: "Images",
  video: "Video",
  audio: "Audio",
  archives: "Archives",
  code: "Code",
  web_protocols: "Web",
  other: "Other",
};

export function getCategoryLabel(cat: AssocCategory | "all", locale: ResolvedLocale): string {
  return locale === "en" ? CATEGORY_LABELS_EN[cat] : CATEGORY_LABELS_ZH[cat];
}

interface I18nContextValue {
  localeMode: LocaleMode;
  locale: ResolvedLocale;
  isEn: boolean;
  setLocaleMode: (mode: LocaleMode) => void;
  tr: (zh: string, en: string) => string;
  categoryLabel: (cat: AssocCategory | "all") => string;
}

const I18nContext = createContext<I18nContextValue>({
  localeMode: "system",
  locale: "zh",
  isEn: false,
  setLocaleMode: () => {},
  tr: (zh) => zh,
  categoryLabel: (cat) => CATEGORY_LABELS_ZH[cat],
});

export function I18nProvider({ children }: { children: React.ReactNode }) {
  const [localeMode, setLocaleModeState] = useState<LocaleMode>(readStoredLocaleMode);

  const locale = useMemo(() => resolveLocale(localeMode), [localeMode]);

  const setLocaleMode = useCallback((mode: LocaleMode) => {
    setLocaleModeState(mode);
    try {
      localStorage.setItem(LOCALE_STORAGE_KEY, mode);
    } catch {
      // ignore
    }
  }, []);

  useEffect(() => {
    document.documentElement.lang = locale === "en" ? "en" : "zh-CN";
  }, [locale]);

  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCALE_STORAGE_KEY) {
        setLocaleModeState(readStoredLocaleMode());
      }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  const value = useMemo<I18nContextValue>(
    () => ({
      localeMode,
      locale,
      isEn: locale === "en",
      setLocaleMode,
      tr: (zh: string, en: string) => (locale === "en" ? en : zh),
      categoryLabel: (cat: AssocCategory | "all") => getCategoryLabel(cat, locale),
    }),
    [localeMode, locale, setLocaleMode]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  return useContext(I18nContext);
}
