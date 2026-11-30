import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { useLocation } from "react-router-dom";

/**
 * Multilingual UI. Keys are the English strings themselves, so English needs no catalog and a missing
 * translation simply shows English. Each language's catalog (src/i18n/locales/<code>.json) is a separate
 * chunk, downloaded only when that language is picked.
 *
 * The language is chosen PER PAGE (kiosk in Tamil while the counter stays in English on the same machine);
 * a page without its own choice uses the last language picked anywhere, then the device language.
 */

export interface LangInfo {
  code: string;
  /** name in its own script, shown in the picker */
  native: string;
  english: string;
  /** BCP-47 tag for speech synthesis / recognition */
  speech: string;
  rtl?: boolean;
}

// Only languages with a complete catalog are offered; add more by adding locales/<code>.json + a row here.
export const LANGS: LangInfo[] = [
  { code: "en", native: "English", english: "English", speech: "en-IN" },
  { code: "hi", native: "हिन्दी", english: "Hindi", speech: "hi-IN" },
  { code: "bn", native: "বাংলা", english: "Bengali", speech: "bn-IN" },
  { code: "mr", native: "मराठी", english: "Marathi", speech: "mr-IN" },
  { code: "ta", native: "தமிழ்", english: "Tamil", speech: "ta-IN" },
  { code: "te", native: "తెలుగు", english: "Telugu", speech: "te-IN" },
  { code: "gu", native: "ગુજરાતી", english: "Gujarati", speech: "gu-IN" },
  { code: "kn", native: "ಕನ್ನಡ", english: "Kannada", speech: "kn-IN" },
  { code: "ml", native: "മലയാളം", english: "Malayalam", speech: "ml-IN" },
  { code: "pa", native: "ਪੰਜਾਬੀ", english: "Punjabi", speech: "pa-IN" },
  { code: "or", native: "ଓଡ଼ିଆ", english: "Odia", speech: "or-IN" },
  { code: "as", native: "অসমীয়া", english: "Assamese", speech: "as-IN" },
  { code: "ur", native: "اردو", english: "Urdu", speech: "ur-IN", rtl: true },
];
const CODES = new Set(LANGS.map((l) => l.code));
export const langInfo = (code: string): LangInfo => LANGS.find((l) => l.code === code) || LANGS[0];

type Catalog = Record<string, string>;
const loaders = import.meta.glob<{ default: Catalog }>("./locales/*.json");
const cache: Record<string, Catalog> = { en: {} };

async function loadCatalog(code: string): Promise<Catalog> {
  if (cache[code]) return cache[code];
  const loader = loaders[`./locales/${code}.json`];
  cache[code] = loader ? (await loader()).default : {};
  return cache[code];
}

const GLOBAL_KEY = "opd.lang";
const pageKey = (page: string) => `opd.lang.${page || "home"}`;

function readLang(page: string, fallback: string): string {
  try {
    for (const k of [pageKey(page), GLOBAL_KEY]) {
      const v = localStorage.getItem(k);
      if (v && CODES.has(v)) return v;
    }
  } catch {
    /* storage blocked */
  }
  const nav = (navigator.language || "").slice(0, 2).toLowerCase();
  return CODES.has(nav) && nav !== "en" ? nav : fallback;
}

export type TFn = (key: string, vars?: Record<string, string | number | null | undefined>) => string;

function format(s: string, vars?: Record<string, string | number | null | undefined>): string {
  if (!vars) return s;
  return s.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] === undefined || vars[k] === null ? m : String(vars[k])));
}

interface I18nValue {
  lang: string;
  info: LangInfo;
  setLang: (code: string) => void;
  t: TFn;
  /** true once the chosen catalog is loaded (English: always) */
  ready: boolean;
}

const I18nContext = createContext<I18nValue>({
  lang: "en",
  info: LANGS[0],
  setLang: () => {},
  t: (k, v) => format(k, v),
  ready: true,
});

/** Patient-facing pages start in Hindi (the hospital's main language) unless someone chose otherwise. */
const PAGE_DEFAULT: Record<string, string> = { kiosk: "hi", call: "hi", display: "hi", track: "hi", web: "hi" };

export function I18nProvider({ children }: { children: ReactNode }) {
  const location = useLocation();
  const page = location.pathname.replace(/^\/+/, "").split(/[/.]/)[0] || "home";
  const [lang, setLangState] = useState(() => readLang(page, PAGE_DEFAULT[page] || "en"));
  const [catalog, setCatalog] = useState<Catalog>(cache[lang] || {});
  const [ready, setReady] = useState(Boolean(cache[lang]));

  // navigating to another page picks up that page's own language
  useEffect(() => {
    setLangState(readLang(page, PAGE_DEFAULT[page] || "en"));
  }, [page]);

  useEffect(() => {
    let alive = true;
    setReady(Boolean(cache[lang]));
    loadCatalog(lang).then((c) => {
      if (!alive) return;
      setCatalog(c);
      setReady(true);
    });
    const info = langInfo(lang);
    document.documentElement.lang = info.speech.split("-")[0];
    document.documentElement.dataset.lang = lang;
    // Urdu reads right-to-left: flip the page direction (numbers, OPD codes and Latin terms stay LTR inside).
    document.documentElement.dir = info.rtl ? "rtl" : "ltr";
    return () => {
      alive = false;
    };
  }, [lang]);

  const setLang = useCallback(
    (code: string) => {
      if (!CODES.has(code)) return;
      try {
        localStorage.setItem(pageKey(page), code);
        localStorage.setItem(GLOBAL_KEY, code);
      } catch {
        /* storage blocked: still switches for this view */
      }
      setLangState(code);
    },
    [page]
  );

  const t = useCallback<TFn>((key, vars) => format(catalog[key] || key, vars), [catalog]);
  const value = useMemo(() => ({ lang, info: langInfo(lang), setLang, t, ready }), [lang, setLang, t, ready]);
  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export const useI18n = () => useContext(I18nContext);
export const useT = (): TFn => useContext(I18nContext).t;

/** For code outside React (e.g. the voice loop): translate with the currently loaded catalog. */
export function translate(lang: string, key: string, vars?: Record<string, string | number | null | undefined>): string {
  return format((cache[lang] || {})[key] || key, vars);
}

/** "नीली लाइन पकड़कर जाएं · Follow the Blue Line" → the part for the page language. */
export function wayfinding(w: string | null | undefined, lang: string, t: TFn): string {
  if (!w) return "";
  const [hi, en] = w.split(" · ");
  return lang === "hi" ? hi : t(en || w);
}

/** OPD name in the page language (the API carries Hindi + English). */
export function opdName(o: { name_hi?: string; name_en?: string; opd_name_hi?: string; opd_name_en?: string },
  lang: string, t: TFn): string {
  const hi = o.opd_name_hi ?? o.name_hi ?? "";
  const en = o.opd_name_en ?? o.name_en ?? "";
  return lang === "hi" && hi ? hi : t(en);
}
