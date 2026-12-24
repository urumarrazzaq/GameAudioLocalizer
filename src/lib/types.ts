export type AppTab = "live" | "clip" | "glossary" | "setup";

export type CaptureMode = "window" | "mic" | "demo";

export type BridgeStatus = "idle" | "connecting" | "live" | "error";

export interface TargetLanguage {
  code: string;
  bcp47: string;
  name: string;
  nativeName: string;
}

export interface VoiceOption {
  id: string;
  display_name: string;
  gender: string;
  description: string;
}

export interface GlossaryTerm {
  id: string;
  source: string;
  target: string;
  note?: string;
}

export interface GameProfile {
  id: string;
  name: string;
  genre: string;
  defaultLanguageCode: string;
  terms: GlossaryTerm[];
}

export interface TranscriptEntry {
  id: string;
  timestamp: string;
  original: string;
  translated: string;
  sourceLabel?: string;
  isFinal: boolean;
}

export interface DemoSceneSummary {
  id: string;
  title: string;
  genre: string;
  sourceLanguage: string;
  sourceLanguageLabel: string;
  speaker: string;
  durationHint: string;
  text: string;
}
