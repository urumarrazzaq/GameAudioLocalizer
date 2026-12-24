import { useEffect, useRef } from "react";

interface AudioMeterProps {
  analyser: AnalyserNode | null;
  active: boolean;
  accentColor: string;
  label: string;
  sublabel: string;
}

export function AudioMeter({
  analyser,
  active,
  accentColor,
  label,
  sublabel,
}: AudioMeterProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const bars = 40;
    let rafId = 0;
    const dataArray = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;

    const draw = () => {
      const width = canvas.width;
      const height = canvas.height;
      ctx.clearRect(0, 0, width, height);

      const gap = 3;
      const barWidth = (width - gap * (bars - 1)) / bars;
      let peak = 0;

      if (analyser && dataArray && active) {
        analyser.getByteFrequencyData(dataArray);
      }

      for (let i = 0; i < bars; i++) {
        let magnitude = 0;
        if (analyser && dataArray && active) {
          const binIndex = Math.min(
            dataArray.length - 1,
            Math.floor((i / bars) * (dataArray.length * 0.72))
          );
          magnitude = dataArray[binIndex] / 255;
          if (magnitude > peak) peak = magnitude;
        }

        const minH = 2;
        const h = Math.max(minH, magnitude * (height - 4));
        const x = i * (barWidth + gap);
        const y = (height - h) / 2;

        ctx.fillStyle = magnitude > 0.04 ? accentColor : "rgba(255,255,255,0.09)";
        ctx.fillRect(x, y, barWidth, h);
      }

      if (levelRef.current) {
        const db = peak > 0.005 ? Math.max(-60, Math.round(20 * Math.log10(peak))) : -60;
        levelRef.current.textContent = active && peak > 0.005 ? `${db} dB` : "-inf";
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => window.cancelAnimationFrame(rafId);
  }, [analyser, active, accentColor]);

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-center justify-between text-xs">
        <div className="flex items-center gap-2">
          <span className="font-medium text-neutral-200">{label}</span>
          <span aria-hidden="true" className="text-neutral-600">
            ·
          </span>
          <span className="text-neutral-500">{sublabel}</span>
        </div>
        <span
          ref={levelRef}
          className="font-mono text-[11px] tabular-nums text-neutral-400"
        >
          -inf
        </span>
      </div>
      <canvas
        ref={canvasRef}
        width={480}
        height={38}
        className="w-full h-[38px] rounded bg-[#0C0D10] border border-white/[0.06]"
        aria-label={`${label} audio level meter`}
      />
    </div>
  );
}
