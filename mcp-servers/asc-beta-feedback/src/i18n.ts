/**
 * Language of the human CLI output: German by default, English when MOONPOOL_LANG=en or (MOONPOOL_LANG unset)
 * LC_ALL/LANG starts with "en". MCP tool results and library errors stay English (they are read by agents).
 */
export type Lang = "de" | "en";

export function detectLang(env: NodeJS.ProcessEnv = process.env): Lang {
  const explicit = env.MOONPOOL_LANG?.trim().toLowerCase();
  if (explicit) return explicit.startsWith("en") ? "en" : "de";
  return (env.LC_ALL || env.LANG || "").toLowerCase().startsWith("en") ? "en" : "de";
}

export const lang: Lang = detectLang();

/** t(german, english) → text in the active CLI language. */
export const t = (de: string, en: string): string => (lang === "en" ? en : de);
