import { useEffect } from "react";

export function usePageMeta(title: string, bodyClass?: string, lang = "en"): void {
  useEffect(() => {
    const prevTitle = document.title;
    const prevLang = document.documentElement.lang;
    document.title = title;
    document.documentElement.lang = lang;
    if (bodyClass) document.body.classList.add(bodyClass);
    return () => {
      document.title = prevTitle;
      document.documentElement.lang = prevLang;
      if (bodyClass) document.body.classList.remove(bodyClass);
    };
  }, [title, bodyClass, lang]);
}
