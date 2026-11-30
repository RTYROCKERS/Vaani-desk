// Every literal t("…") key in src/ must exist in all 12 catalogs, with the same {placeholders}.
// Usage: npm run check:i18n   (no dependencies)
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "src");
const LANGS = ["hi", "bn", "mr", "ta", "te", "gu", "kn", "ml", "pa", "or", "as", "ur"];
const IGNORE = new Set([".env", "FRONTEND_BASE_URL"]); // config names shown verbatim, never translated

const keys = new Set();
const walk = (dir) => {
  for (const f of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, f.name);
    if (f.isDirectory()) walk(p);
    else if (/\.tsx?$/.test(f.name)) {
      const s = fs.readFileSync(p, "utf8");
      for (const m of s.matchAll(/\bt\(\s*"((?:[^"\\]|\\.)*)"/g)) keys.add(JSON.parse(`"${m[1]}"`));
    }
  }
};
walk(root);
const ph = (s) => (s.match(/\{\w+\}/g) || []).sort().join(",");
let bad = 0;
for (const lang of LANGS) {
  const cat = JSON.parse(fs.readFileSync(path.join(root, "i18n", "locales", `${lang}.json`), "utf8"));
  for (const k of keys) {
    if (IGNORE.has(k)) continue;
    if (!(k in cat)) {
      console.error(`${lang}: missing "${k}"`);
      bad++;
    } else if (ph(cat[k]) !== ph(k)) {
      console.error(`${lang}: placeholders differ for "${k}"`);
      bad++;
    }
  }
}
console.log(`${keys.size} keys × ${LANGS.length} languages checked, ${bad} problems`);
process.exit(bad ? 1 : 0);
