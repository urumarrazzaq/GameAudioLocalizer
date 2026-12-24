import { X } from "lucide-react";

interface SubtitleOverlayProps {
  original: string;
  translated: string;
  languageName: string;
  isLive: boolean;
  onClose: () => void;
}

export function SubtitleOverlay({
  original,
  translated,
  languageName,
  isLive,
  onClose,
}: SubtitleOverlayProps) {
  return (
    <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-[min(92vw,760px)] rounded-lg bg-[#0C0D10]/92 backdrop-blur-md border border-white/[0.16] shadow-2xl px-5 py-4 flex flex-col gap-1.5">
      <div className="flex items-center justify-between text-[11px] text-neutral-400">
        <div className="flex items-center gap-2">
          {isLive && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />}
          <span>{isLive ? "Live Captions" : "Captions Paused"}</span>
          <span aria-hidden="true">·</span>
          <span>{languageName}</span>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close floating subtitle bar"
          className="text-neutral-500 hover:text-neutral-100 transition-colors cursor-pointer"
        >
          <X className="w-3.5 h-3.5" />
        </button>
      </div>
      <p className="text-base sm:text-lg font-medium text-white leading-snug min-h-[1.5rem]">
        {translated || (isLive ? "Listening for in-game dialogue…" : "Start a live session to see translated lines here.")}
      </p>
      {original && (
        <p className="text-xs text-neutral-400 truncate">
          {original}
        </p>
      )}
    </div>
  );
}
