import { useEffect, useRef } from "react";

interface AudioMeterProps {
  analyser: AnalyserNode | null;
  active: boolean;
  accentColor: string;
  label: string;
  sublabel: string;
}

const BAR_COUNT = 48;
const MIN_FREQ_HZ = 60;
const MAX_FREQ_HZ = 10000;
const AXIS_LABELS = ["60 Hz", "250 Hz", "1 kHz", "4 kHz", "10 kHz"];

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const cleaned = hex.replace("#", "").trim();
  if (cleaned.length !== 6) {
    return { r: 245, g: 158, b: 11 };
  }
  const num = parseInt(cleaned, 16);
  if (Number.isNaN(num)) {
    return { r: 245, g: 158, b: 11 };
  }
  return {
    r: (num >> 16) & 255,
    g: (num >> 8) & 255,
    b: num & 255,
  };
}

function buildLogBandRanges(
  binCount: number,
  sampleRate: number,
  barCount: number
): Array<[number, number]> {
  const nyquist = sampleRate / 2;
  const maxFreq = Math.min(MAX_FREQ_HZ, nyquist * 0.95);
  const minFreq = Math.min(MIN_FREQ_HZ, maxFreq * 0.5);
  const hzPerBin = nyquist / binCount;
  const ratio = maxFreq / minFreq;

  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < barCount; i++) {
    const fLow = minFreq * Math.pow(ratio, i / barCount);
    const fHigh = minFreq * Math.pow(ratio, (i + 1) / barCount);
    const startBin = Math.max(0, Math.min(binCount - 1, Math.floor(fLow / hzPerBin)));
    const endBin = Math.max(
      startBin + 1,
      Math.min(binCount, Math.ceil(fHigh / hzPerBin))
    );
    ranges.push([startBin, endBin]);
  }
  return ranges;
}

export function AudioMeter({
  analyser,
  active,
  accentColor,
  label,
  sublabel,
}: AudioMeterProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const levelRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const { r, g, b } = hexToRgb(accentColor);
    const reducedMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

    let cssWidth = 480;
    let cssHeight = 64;

    const updateCanvasSize = () => {
      const rect = container.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      cssWidth = Math.max(180, Math.round(rect.width));
      cssHeight = Math.max(48, Math.round(rect.height));
      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };

    updateCanvasSize();
    const resizeObserver = new ResizeObserver(updateCanvasSize);
    resizeObserver.observe(container);

    const dataArray = analyser ? new Uint8Array(analyser.frequencyBinCount) : null;
    const bandRanges =
      analyser && dataArray
        ? buildLogBandRanges(dataArray.length, analyser.context.sampleRate, BAR_COUNT)
        : null;

    const smoothed = new Float32Array(BAR_COUNT);
    const peaks = new Float32Array(BAR_COUNT);
    const peakHoldUntil = new Float64Array(BAR_COUNT);

    let lastTime = performance.now();
    let rafId = 0;

    const draw = (now: number) => {
      const dt = Math.min(0.1, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      const width = cssWidth;
      const height = cssHeight;
      const padX = 6;
      const padTop = 6;
      const padBottom = 5;
      const plotWidth = width - padX * 2;
      const plotHeight = height - padTop - padBottom;
      const baselineY = padTop + plotHeight;

      ctx.clearRect(0, 0, width, height);

      // Subtle horizontal reference gridlines (-6, -18, -36 dB)
      ctx.strokeStyle = "rgba(255, 255, 255, 0.05)";
      ctx.lineWidth = 1;
      for (const ratio of [0.2, 0.5, 0.8]) {
        const y = Math.round(padTop + plotHeight * ratio) + 0.5;
        ctx.beginPath();
        ctx.moveTo(padX, y);
        ctx.lineTo(width - padX, y);
        ctx.stroke();
      }

      if (analyser && dataArray && active) {
        analyser.getByteFrequencyData(dataArray);
      }

      const gap = 2;
      const barWidth = Math.max(2, (plotWidth - gap * (BAR_COUNT - 1)) / BAR_COUNT);
      let framePeak = 0;

      // Vertical bar gradient anchored to the spectrum plot
      const barGradient = ctx.createLinearGradient(0, padTop, 0, baselineY);
      barGradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 0.98)`);
      barGradient.addColorStop(0.55, `rgba(${r}, ${g}, ${b}, 0.72)`);
      barGradient.addColorStop(1, `rgba(${r}, ${g}, ${b}, 0.28)`);

      for (let i = 0; i < BAR_COUNT; i++) {
        let target = 0;
        if (analyser && dataArray && bandRanges && active) {
          const [startBin, endBin] = bandRanges[i];
          let sum = 0;
          let maxBin = 0;
          for (let k = startBin; k < endBin; k++) {
            const v = dataArray[k];
            sum += v;
            if (v > maxBin) maxBin = v;
          }
          const avg = sum / Math.max(1, endBin - startBin);
          // Blend band average with peak so transients (consonants, SFX) stay crisp
          const blended = (avg * 0.55 + maxBin * 0.45) / 255;
          // Gentle perceptual lift in upper bands to balance natural vocal roll-off
          const highBoost = 1 + (i / BAR_COUNT) * 0.22;
          target = Math.min(1, Math.pow(blended * highBoost, 0.92));
          if (target > framePeak) framePeak = target;
        }

        // Fast attack, smooth natural decay
        const attackRate = reducedMotion ? 1 : Math.min(1, dt * 26);
        const decayRate = reducedMotion ? 1 : Math.min(1, dt * 9);
        if (target > smoothed[i]) {
          smoothed[i] += (target - smoothed[i]) * attackRate;
        } else {
          smoothed[i] += (target - smoothed[i]) * decayRate;
        }
        if (smoothed[i] < 0.004) smoothed[i] = 0;

        // Floating peak-hold cap
        if (smoothed[i] >= peaks[i]) {
          peaks[i] = smoothed[i];
          peakHoldUntil[i] = now + 280;
        } else if (now > peakHoldUntil[i]) {
          peaks[i] = Math.max(0, peaks[i] - dt * 0.65);
        }

        const x = padX + i * (barWidth + gap);
        const level = smoothed[i];
        const barH = Math.max(2, level * plotHeight);
        const y = baselineY - barH;

        if (level > 0.025) {
          ctx.fillStyle = barGradient;
          ctx.beginPath();
          const radius = Math.min(1.5, barWidth / 2, barH / 2);
          ctx.roundRect(x, y, barWidth, barH, [radius, radius, 0, 0]);
          ctx.fill();
        } else {
          ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
          ctx.fillRect(x, baselineY - 2, barWidth, 2);
        }

        // Draw peak-hold cap when elevated above idle floor
        if (!reducedMotion && peaks[i] > 0.06 && peaks[i] > level + 0.015) {
          const capY = Math.max(padTop, baselineY - peaks[i] * plotHeight - 1.5);
          ctx.fillStyle = `rgba(${Math.min(255, r + 40)}, ${Math.min(
            255,
            g + 40
          )}, ${Math.min(255, b + 40)}, 0.85)`;
          ctx.fillRect(x, capY, barWidth, 1.5);
        }
      }

      if (levelRef.current) {
        const db =
          framePeak > 0.005 ? Math.max(-60, Math.round(20 * Math.log10(framePeak))) : -60;
        levelRef.current.textContent = active && framePeak > 0.005 ? `${db} dB` : "-inf";
        levelRef.current.style.color =
          active && db >= -2 ? "#FCA5A5" : active && framePeak > 0.005 ? "#E5E7EB" : "#9CA3AF";
      }

      rafId = window.requestAnimationFrame(draw);
    };

    rafId = window.requestAnimationFrame(draw);
    return () => {
      window.cancelAnimationFrame(rafId);
      resizeObserver.disconnect();
    };
  }, [analyser, active, accentColor]);

  return (
    <div className="flex flex-col gap-1.5">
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
      <div
        ref={containerRef}
        className="w-full h-[64px] rounded bg-[#0C0D10] border border-white/[0.06] overflow-hidden"
      >
        <canvas
          ref={canvasRef}
          className="block w-full h-full"
          aria-label={`${label} frequency spectrum analyzer`}
        />
      </div>
      <div
        className="flex items-center justify-between px-1.5 font-mono text-[10px] tabular-nums text-neutral-600 select-none"
        aria-hidden="true"
      >
        {AXIS_LABELS.map((tick) => (
          <span key={tick}>{tick}</span>
        ))}
      </div>
    </div>
  );
}
