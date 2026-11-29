import { useEffect } from "react";
import { useT } from "../i18n";

/** Page <title> (translated) + optional body class. The page language itself comes from the language picker. */
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function usePageMeta(title: string, bodyClass?: string, _lang?: string): void {
  const t = useT();
  const shown = t(title);
  useEffect(() => {
    const prevTitle = document.title;
    document.title = shown;
    if (bodyClass) document.body.classList.add(bodyClass);
    return () => {
      document.title = prevTitle;
      if (bodyClass) document.body.classList.remove(bodyClass);
    };
  }, [shown, bodyClass]);
}
