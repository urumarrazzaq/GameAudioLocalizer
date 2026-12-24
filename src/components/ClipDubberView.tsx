import { useRef, useState } from "react";
import { Download, Loader2, Mic, Square, Upload, Volume2, AlertCircle } from "lucide-react";
import type { GlossaryTerm, TargetLanguage, VoiceOption } from "../lib/types";

interface ClipDubberViewProps {
  languages: TargetLanguage[];
  selectedLanguage: TargetLanguage;
  onSelectLanguage: (code: string) => void;
  voices: VoiceOption[];
  selectedVoice: string;
  onSelectVoice: (voiceId: string) => void;
  activeProfileName: string;
  glossary: GlossaryTerm[];
}

interface DubResult {
  sourceTranscript: string;
  translatedText: string;
  audioUrl: string;
  voiceUsed: string;
  mimeType: string;
}

function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

export function ClipDubberView({
  languages,
  selectedLanguage,
  onSelectLanguage,
  voices,
  selectedVoice,
  onSelectVoice,
  activeProfileName,
  glossary,
}: ClipDubberViewProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const chunksRef = useRef<Blob[]>([]);

  const [fileName, setFileName] = useState<string>("");
  const [sourceAudioUrl, setSourceAudioUrl] = useState<string>("");
  const [sourceBase64, setSourceBase64] = useState<string>("");
  const [sourceMimeType, setSourceMimeType] = useState<string>("audio/wav");
  const [stylePrompt, setStylePrompt] = useState<string>(
    "Natural, expressive video game character voice actor delivering in-game dialogue"
  );
  const [isRecording, setIsRecording] = useState(false);
  const [isProcessing, setIsProcessing] = useState(false);
  const [error, setError] = useState<string>("");
  const [result, setResult] = useState<DubResult | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const loadAudioFile = async (file: File) => {
    setError("");
    setResult(null);
    if (file.size > 20 * 1024 * 1024) {
      setError("File exceeds 20 MB. Please trim the dialogue clip to under 20 MB.");
      return;
    }

    if (sourceAudioUrl) URL.revokeObjectURL(sourceAudioUrl);
    const url = URL.createObjectURL(file);
    setSourceAudioUrl(url);
    setFileName(file.name);
    setSourceMimeType(file.type || "audio/wav");

    const buf = await file.arrayBuffer();
    setSourceBase64(arrayBufferToBase64(buf));
  };

  const toggleRecording = async () => {
    setError("");
    if (isRecording && recorderRef.current) {
      recorderRef.current.stop();
      setIsRecording(false);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const mimeType = MediaRecorder.isTypeSupported("audio/webm")
        ? "audio/webm"
        : "audio/ogg";
      const recorder = new MediaRecorder(stream, { mimeType });
      chunksRef.current = [];
      recorderRef.current = recorder;

      recorder.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };

      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        const blob = new Blob(chunksRef.current, { type: mimeType });
        if (sourceAudioUrl) URL.revokeObjectURL(sourceAudioUrl);
        setSourceAudioUrl(URL.createObjectURL(blob));
        setFileName(`recorded-clip.${mimeType.includes("webm") ? "webm" : "ogg"}`);
        setSourceMimeType(mimeType);
        const buf = await blob.arrayBuffer();
        setSourceBase64(arrayBufferToBase64(buf));
        setResult(null);
      };

      recorder.start();
      setIsRecording(true);
    } catch {
      setError("Microphone access denied. Allow microphone permission to record a dialogue clip.");
    }
  };

  const handleDub = async () => {
    if (!sourceBase64) {
      setError("Upload a game audio clip or record a short line first.");
      return;
    }
    setError("");
    setIsProcessing(true);

    try {
      const resp = await fetch("/api/dub-clip", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          audioBase64: sourceBase64,
          mimeType: sourceMimeType,
          targetLanguageCode: selectedLanguage.bcp47,
          targetLanguageName: selectedLanguage.name,
          voiceName: selectedVoice,
          style: stylePrompt,
          glossary: glossary.map((g) => ({
            source: g.source,
            target: g.target,
            note: g.note,
          })),
        }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data?.error || "Failed to dub audio clip.");
      }

      if (result?.audioUrl) URL.revokeObjectURL(result.audioUrl);
      const bin = atob(data.audioBase64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const blob = new Blob([bytes], { type: data.mimeType || "audio/wav" });
      const audioUrl = URL.createObjectURL(blob);

      setResult({
        sourceTranscript: data.sourceTranscript,
        translatedText: data.translatedText,
        audioUrl,
        voiceUsed: data.voiceUsed || selectedVoice,
        mimeType: data.mimeType || "audio/wav",
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not process clip.");
    } finally {
      setIsProcessing(false);
    }
  };

  return (
    <div className="max-w-[1160px] mx-auto px-6 py-8 flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-neutral-100">
          Offline Clip Dubber
        </h1>
        <p className="text-sm text-neutral-400 max-w-2xl">
          Drop any cutscene, voice line, or recorded game snippet to transcribe, translate using your{" "}
          <span className="text-neutral-200">{activeProfileName}</span> glossary, and export a 24 kHz dubbed WAV file.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Input + controls */}
        <div className="lg:col-span-6 flex flex-col gap-5">
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setIsDragging(false);
              const file = e.dataTransfer.files?.[0];
              if (file) void loadAudioFile(file);
            }}
            className={`rounded-lg border p-6 transition-colors ${
              isDragging
                ? "border-amber-500/70 bg-amber-500/5"
                : "border-white/[0.08] bg-[#14161B]"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,video/mp4,video/webm"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void loadAudioFile(file);
              }}
            />

            <div className="flex flex-col items-center text-center gap-3 py-4">
              <div className="w-10 h-10 rounded-lg bg-[#1B1E25] border border-white/[0.08] flex items-center justify-center text-neutral-300">
                <Upload className="w-4 h-4" />
              </div>
              <div className="flex flex-col gap-1">
                <p className="text-sm font-medium text-neutral-100">
                  {fileName || "Drop a game audio or cutscene clip"}
                </p>
                <p className="text-xs text-neutral-500">
                  WAV · MP3 · M4A · OGG · WebM · MP4 (max 20 MB)
                </p>
              </div>
              <div className="flex items-center gap-3 pt-2">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-xs font-medium rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-neutral-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                >
                  Choose File
                </button>
                <button
                  type="button"
                  onClick={toggleRecording}
                  className={`inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    isRecording
                      ? "bg-red-500/15 border-red-500/40 text-red-300"
                      : "bg-transparent border-white/[0.12] hover:border-white/[0.24] text-neutral-200"
                  }`}
                >
                  {isRecording ? (
                    <>
                      <Square className="w-3.5 h-3.5" />
                      Stop Recording
                    </>
                  ) : (
                    <>
                      <Mic className="w-3.5 h-3.5" />
                      Record Snippet
                    </>
                  )}
                </button>
              </div>
            </div>

            {sourceAudioUrl && (
              <div className="pt-4 mt-4 border-t border-white/[0.06] flex flex-col gap-2">
                <span className="text-xs text-neutral-400">Original Audio</span>
                <audio controls src={sourceAudioUrl} className="w-full h-9" />
              </div>
            )}
          </div>

          <div className="rounded-lg border border-white/[0.08] bg-[#14161B] p-5 flex flex-col gap-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <label className="flex flex-col gap-1.5 text-xs">
                <span className="text-neutral-400">Target Language</span>
                <select
                  value={selectedLanguage.code}
                  onChange={(e) => onSelectLanguage(e.target.value)}
                  className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-amber-500/60"
                >
                  {languages.map((lang) => (
                    <option key={lang.code} value={lang.code}>
                      {lang.name} — {lang.nativeName}
                    </option>
                  ))}
                </select>
              </label>

              <label className="flex flex-col gap-1.5 text-xs">
                <span className="text-neutral-400">Dub Voice Actor</span>
                <select
                  value={selectedVoice === "mirror" ? "Kore" : selectedVoice}
                  onChange={(e) => onSelectVoice(e.target.value)}
                  className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-amber-500/60"
                >
                  {voices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.display_name}
                      {v.gender ? ` · ${v.gender}` : ""}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <label className="flex flex-col gap-1.5 text-xs">
              <span className="text-neutral-400">Delivery Style</span>
              <input
                type="text"
                value={stylePrompt}
                onChange={(e) => setStylePrompt(e.target.value)}
                placeholder="e.g., Urgent armored knight shouting over storm wind"
                className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 placeholder:text-neutral-600 focus:outline-none focus:border-amber-500/60"
              />
            </label>

            {error && (
              <div className="flex items-start gap-2 rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2.5 text-xs text-red-200">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{error}</span>
              </div>
            )}

            <button
              type="button"
              onClick={handleDub}
              disabled={!sourceBase64 || isProcessing}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold rounded-md bg-amber-500 hover:bg-amber-400 disabled:bg-neutral-800 disabled:text-neutral-500 text-neutral-950 transition-colors cursor-pointer disabled:cursor-not-allowed"
            >
              {isProcessing ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Transcribing, Translating & Dubbing…
                </>
              ) : (
                <>
                  <Volume2 className="w-4 h-4" />
                  Generate Dubbed Clip
                </>
              )}
            </button>
          </div>
        </div>

        {/* Right: Output */}
        <div className="lg:col-span-6 rounded-lg border border-white/[0.08] bg-[#14161B] p-6 flex flex-col gap-5 min-h-[340px]">
          <div className="flex items-center justify-between border-b border-white/[0.06] pb-3">
            <h2 className="font-display text-base font-medium text-neutral-100">
              Dubbed Output
            </h2>
            <span className="font-mono text-xs tabular-nums text-neutral-500">
              24 kHz WAV
            </span>
          </div>

          {!result && !isProcessing && (
            <div className="flex-1 flex flex-col items-center justify-center text-center py-12 gap-2">
              <p className="text-sm text-neutral-400">
                Your translated script and dubbed voice track will appear here.
              </p>
              <p className="text-xs text-neutral-600">
                Active glossary terms applied: {glossary.length}
              </p>
            </div>
          )}

          {isProcessing && (
            <div className="flex-1 flex flex-col gap-4 py-6">
              <div className="h-4 w-1/3 rounded bg-white/[0.06] animate-pulse" />
              <div className="h-14 w-full rounded bg-white/[0.04] animate-pulse" />
              <div className="h-4 w-1/3 rounded bg-white/[0.06] animate-pulse mt-2" />
              <div className="h-16 w-full rounded bg-white/[0.04] animate-pulse" />
              <div className="h-10 w-full rounded bg-white/[0.06] animate-pulse mt-2" />
            </div>
          )}

          {result && !isProcessing && (
            <div className="flex flex-col gap-5">
              <div className="flex flex-col gap-1.5">
                <span className="text-xs text-neutral-500">Original Transcript</span>
                <p className="text-sm text-neutral-300 leading-relaxed bg-[#0C0D10] border border-white/[0.06] rounded-md p-3.5">
                  {result.sourceTranscript}
                </p>
              </div>

              <div className="flex flex-col gap-1.5">
                <div className="flex items-center justify-between text-xs">
                  <span className="text-amber-400">
                    {selectedLanguage.name} Translation
                  </span>
                  <span className="text-neutral-500">Voice: {result.voiceUsed}</span>
                </div>
                <p className="text-base text-neutral-100 leading-relaxed bg-[#0C0D10] border border-amber-500/25 rounded-md p-4">
                  {result.translatedText}
                </p>
              </div>

              <div className="flex flex-col gap-3 pt-1">
                <audio controls autoPlay src={result.audioUrl} className="w-full h-10" />
                <a
                  href={result.audioUrl}
                  download={`dublink-${selectedLanguage.code}-${(fileName || "clip").replace(/\.[^.]+$/, "")}.wav`}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-xs font-medium rounded-md border border-white/[0.14] hover:border-white/[0.28] text-neutral-100 transition-colors"
                >
                  <Download className="w-3.5 h-3.5" />
                  Download Dubbed WAV
                </a>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
