import { langInfo } from "../i18n";
import { speak } from "../services/audio";

/** Speak in the page language like the lobby TV: the server's Hindi voice for Hindi, the device voice otherwise. */
export function say(text: string, lang: string): Promise<unknown> {
  return speak(text, { browserText: text, lang: langInfo(lang).speech, server: lang === "hi" });
}
