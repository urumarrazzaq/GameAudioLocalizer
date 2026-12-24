import { GoogleGenAI } from "@google/genai";

const apiKey = process.env.GEMINI_API_KEY;

const commonHttpOptions = {
  headers: {
    "User-Agent": "aistudio-build",
  },
};

export const ai = new GoogleGenAI({
  apiKey,
  httpOptions: commonHttpOptions,
});

// Dedicated v1beta client for Live API (gemini-4-live-translate, gemini-3.5-transcribe-live) and /voices.
export const liveAi = new GoogleGenAI({
  apiKey,
  apiVersion: "v1beta",
  httpOptions: commonHttpOptions,
});

// Dedicated v1beta client for audio transcription (gemini-3.5-transcribe) and TTS (gemini-3.8-flash-lite-tts).
export const audioAi = new GoogleGenAI({
  apiKey,
  apiVersion: "v1beta",
  httpOptions: commonHttpOptions,
});

export function formatGeminiError(err: unknown): { status: number; message: string } {
  const rawMessage = err instanceof Error ? err.message : String(err);

  if (
    rawMessage.includes("API_KEY_INVALID") ||
    rawMessage.includes("PERMISSION_DENIED") ||
    rawMessage.includes("403")
  ) {
    return {
      status: 403,
      message:
        "Gemini API key was rejected or missing. Please check your key in Settings > Secrets.",
    };
  }

  if (rawMessage.includes("RESOURCE_EXHAUSTED") || rawMessage.includes("429")) {
    return {
      status: 429,
      message:
        "Rate limit or quota reached for this Gemini API key. Try again shortly or check your quota in Settings > Secrets.",
    };
  }

  if (rawMessage.includes("NOT_FOUND") || rawMessage.includes("404")) {
    return {
      status: 404,
      message: `Requested Gemini model or endpoint was not found: ${rawMessage}`,
    };
  }

  return {
    status: 500,
    message: rawMessage || "Unexpected server error while contacting Gemini.",
  };
}

export function buildGlossaryInstruction(
  glossary: Array<{ source: string; target: string; note?: string }> | undefined
): string | undefined {
  if (!Array.isArray(glossary) || glossary.length === 0) {
    return undefined;
  }

  const lines = glossary
    .filter((entry) => entry && typeof entry.source === "string" && entry.source.trim())
    .slice(0, 60)
    .map((entry) => {
      const target = (entry.target || entry.source).trim();
      const note = entry.note?.trim() ? ` (${entry.note.trim()})` : "";
      return `- "${entry.source.trim()}" -> "${target}"${note}`;
    });

  if (lines.length === 0) {
    return undefined;
  }

  return `Use these exact game terminology translations when translating speech:\n${lines.join("\n")}`;
}
