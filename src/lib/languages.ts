import type { GameProfile, TargetLanguage } from "./types";

export const TARGET_LANGUAGES: TargetLanguage[] = [
  { code: "en", bcp47: "en-US", name: "English", nativeName: "English" },
  { code: "es", bcp47: "es-ES", name: "Spanish", nativeName: "Español" },
  { code: "ur", bcp47: "ur-PK", name: "Urdu", nativeName: "اردو" },
  { code: "hi", bcp47: "hi-IN", name: "Hindi", nativeName: "हिन्दी" },
  { code: "ar", bcp47: "ar-SA", name: "Arabic", nativeName: "العربية" },
  { code: "ja", bcp47: "ja-JP", name: "Japanese", nativeName: "日本語" },
  { code: "ko", bcp47: "ko-KR", name: "Korean", nativeName: "한국어" },
  { code: "zh", bcp47: "cmn-CN", name: "Mandarin Chinese", nativeName: "中文" },
  { code: "fr", bcp47: "fr-FR", name: "French", nativeName: "Français" },
  { code: "de", bcp47: "de-DE", name: "German", nativeName: "Deutsch" },
  { code: "pt", bcp47: "pt-BR", name: "Portuguese", nativeName: "Português" },
  { code: "ru", bcp47: "ru-RU", name: "Russian", nativeName: "Русский" },
  { code: "tr", bcp47: "tr-TR", name: "Turkish", nativeName: "Türkçe" },
  { code: "it", bcp47: "it-IT", name: "Italian", nativeName: "Italiano" },
  { code: "id", bcp47: "id-ID", name: "Indonesian", nativeName: "Bahasa Indonesia" },
  { code: "vi", bcp47: "vi-VN", name: "Vietnamese", nativeName: "Tiếng Việt" },
  { code: "th", bcp47: "th-TH", name: "Thai", nativeName: "ไทย" },
  { code: "bn", bcp47: "bn-BD", name: "Bengali", nativeName: "বাংলা" },
  { code: "pl", bcp47: "pl-PL", name: "Polish", nativeName: "Polski" },
  { code: "nl", bcp47: "nl-NL", name: "Dutch", nativeName: "Nederlands" },
];

export const DEFAULT_GAME_PROFILES: GameProfile[] = [
  {
    id: "general",
    name: "Any Game (Default)",
    genre: "Universal",
    defaultLanguageCode: "es",
    terms: [
      { id: "t-1", source: "Sunken Citadel", target: "Sunken Citadel", note: "Keep location name consistent" },
      { id: "t-2", source: "Ember Relic", target: "Ember Relic", note: "Key quest item" },
      { id: "t-3", source: "Ashbound", target: "Ashbound", note: "Enemy faction name" },
    ],
  },
  {
    id: "tactical-fps",
    name: "Competitive FPS",
    genre: "Tactical Shooter",
    defaultLanguageCode: "en",
    terms: [
      { id: "f-1", source: "A-site", target: "A-site", note: "Map callout" },
      { id: "f-2", source: "eco round", target: "eco round", note: "Preserve gaming term" },
      { id: "f-3", source: "flank", target: "flank", note: "Keep callout short" },
    ],
  },
  {
    id: "mecha-jp",
    name: "Japanese Mecha / JRPG",
    genre: "Action JRPG",
    defaultLanguageCode: "en",
    terms: [
      { id: "m-1", source: "四号機", target: "Unit 04", note: "Mech designation" },
      { id: "m-2", source: "防衛ライン第三セクター", target: "Sector 3 defense line", note: "Map zone" },
    ],
  },
];

export function formatTimeShort(date: Date = new Date()): string {
  return date.toLocaleTimeString([], {
    hour12: false,
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

export function buildSrtExport(
  entries: Array<{ timestamp: string; original: string; translated: string }>
): string {
  return entries
    .map((entry, idx) => {
      const startSec = idx * 4;
      const endSec = startSec + 3.5;
      const fmt = (sec: number) => {
        const hrs = Math.floor(sec / 3600);
        const mins = Math.floor((sec % 3600) / 60);
        const secs = Math.floor(sec % 60);
        const ms = Math.round((sec - Math.floor(sec)) * 1000);
        return `${String(hrs).padStart(2, "0")}:${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
      };
      const text = entry.translated || entry.original;
      return `${idx + 1}\n${fmt(startSec)} --> ${fmt(endSec)}\n${text}\n`;
    })
    .join("\n");
}
