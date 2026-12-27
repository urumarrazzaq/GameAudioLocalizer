import { useEffect, useState } from "react";
import { Circle, Download, Loader2, Square, Trash2 } from "lucide-react";
import {
  encodeMp3,
  encodeWav,
  formatDuration,
  triggerBlobDownload,
  type RecordedSessionAudio,
} from "../lib/audioEncoders";

interface SessionRecorderProps {
  isLive: boolean;
  isRecording: boolean;
  recordingDurationSec: number;
  recordedAudio: RecordedSessionAudio | null;
  languageCode: string;
  onStartRecording: () => void;
  onStopRecording: () => void;
  onDiscardRecording: () => void;
}

export function SessionRecorder({
  isLive,
  isRecording,
  recordingDurationSec,
  recordedAudio,
  languageCode,
  onStartRecording,
  onStopRecording,
  onDiscardRecording,
}: SessionRecorderProps) {
  const [previewUrl, setPreviewUrl] = useState<string>("");
  const [exportingFormat, setExportingFormat] = useState<"wav" | "mp3" | null>(null);
  const [exportError, setExportError] = useState<string>("");

  // Build lightweight WAV preview URL whenever a recording completes
  useEffect(() => {
    if (!recordedAudio) {
      setPreviewUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return "";
      });
      return;
    }

    const wavBlob = encodeWav(recordedAudio);
    const url = URL.createObjectURL(wavBlob);
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev);
      return url;
    });

    return () => {
      URL.revokeObjectURL(url);
    };
  }, [recordedAudio]);

  const handleDownload = async (format: "wav" | "mp3") => {
    if (!recordedAudio) return;
    setExportError("");
    setExportingFormat(format);

    try {
      const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
      const filename = `dublink-mix-${languageCode}-${stamp}.${format}`;
      const blob =
        format === "wav"
          ? encodeWav(recordedAudio)
          : await encodeMp3(recordedAudio, 128);
      triggerBlobDownload(blob, filename);
    } catch (err) {
      setExportError(
        err instanceof Error
          ? err.message
          : `Could not encode ${format.toUpperCase()} file.`
      );
    } finally {
      setExportingFormat(null);
    }
  };

  const estimatedWavMb = recordedAudio
    ? ((recordedAudio.totalSamples * 2) / (1024 * 1024)).toFixed(1)
    : null;

  return (
    <div className="pt-4 mt-1 border-t border-white/[0.06] flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs font-medium text-neutral-200">
            Session Recording
          </span>
          <span className="text-[11px] text-neutral-500">
            Mixes ducked game audio + translated dub
          </span>
        </div>

        <button
          type="button"
          onClick={isRecording ? onStopRecording : onStartRecording}
          disabled={!isLive && !isRecording}
          className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed ${
            isRecording
              ? "bg-red-500/15 border-red-500/45 text-red-200 hover:bg-red-500/25"
              : "bg-[#0C0D10] border-white/[0.12] hover:border-amber-500/50 text-neutral-100"
          }`}
        >
          {isRecording ? (
            <>
              <Square className="w-3 h-3 fill-current" />
              Stop ·{" "}
              <span className="font-mono tabular-nums">
                {formatDuration(recordingDurationSec)}
              </span>
            </>
          ) : (
            <>
              <Circle className="w-3 h-3 text-red-400 fill-red-400" />
              Record Mix
            </>
          )}
        </button>
      </div>

      {isRecording && (
        <div className="flex items-center gap-2 text-[11px] text-red-300">
          <span className="w-1.5 h-1.5 rounded-full bg-red-400" aria-hidden="true" />
          <span>Recording live combined mix</span>
          <span aria-hidden="true" className="text-neutral-600">
            ·
          </span>
          <span className="font-mono tabular-nums text-neutral-400">
            {formatDuration(recordingDurationSec)}
          </span>
        </div>
      )}

      {!isRecording && recordedAudio && (
        <div className="rounded-md bg-[#0C0D10] border border-white/[0.08] p-3 flex flex-col gap-3">
          <div className="flex items-center justify-between text-[11px] text-neutral-400">
            <span>
              Last mix ·{" "}
              <span className="font-mono tabular-nums text-neutral-200">
                {formatDuration(recordedAudio.durationSec)}
              </span>{" "}
              ·{" "}
              <span className="font-mono tabular-nums">
                {(recordedAudio.sampleRate / 1000).toFixed(1)} kHz
              </span>
              {estimatedWavMb ? ` · ${estimatedWavMb} MB WAV` : ""}
            </span>
            <button
              type="button"
              onClick={onDiscardRecording}
              aria-label="Discard recorded mix"
              className="text-neutral-500 hover:text-red-400 transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
          </div>

          {previewUrl && (
            <audio controls src={previewUrl} className="w-full h-8" />
          )}

          <div className="grid grid-cols-2 gap-2">
            <button
              type="button"
              onClick={() => void handleDownload("mp3")}
              disabled={exportingFormat !== null}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-semibold rounded-md bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-neutral-950 transition-colors whitespace-nowrap cursor-pointer"
            >
              {exportingFormat === "mp3" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {exportingFormat === "mp3" ? "Encoding…" : "Download MP3"}
            </button>
            <button
              type="button"
              onClick={() => void handleDownload("wav")}
              disabled={exportingFormat !== null}
              className="inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-white/[0.14] hover:border-white/[0.28] disabled:opacity-50 text-neutral-100 transition-colors whitespace-nowrap cursor-pointer"
            >
              {exportingFormat === "wav" ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {exportingFormat === "wav" ? "Preparing…" : "Download WAV"}
            </button>
          </div>

          {exportError && (
            <p className="text-[11px] text-red-300">{exportError}</p>
          )}
        </div>
      )}
    </div>
  );
}
