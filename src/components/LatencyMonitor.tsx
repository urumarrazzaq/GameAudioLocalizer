import type { BridgeStatus } from "../lib/types";
import type { LatencyMetrics } from "../lib/audioBridge";

interface LatencyMonitorProps {
  status: BridgeStatus;
  metrics: LatencyMetrics;
}

function getPingQuality(rttMs: number | null, status: BridgeStatus) {
  if (status !== "live" || rttMs === null) {
    return {
      label: status === "connecting" ? "Probing" : "Idle",
      textClass: "text-neutral-500",
      stroke: "rgba(255,255,255,0.22)",
      dotClass: "bg-neutral-600",
    };
  }
  if (rttMs < 80) {
    return {
      label: "Fast",
      textClass: "text-emerald-400",
      stroke: "#10B981",
      dotClass: "bg-emerald-400",
    };
  }
  if (rttMs < 180) {
    return {
      label: "Fair",
      textClass: "text-amber-400",
      stroke: "#F59E0B",
      dotClass: "bg-amber-400",
    };
  }
  return {
    label: "High",
    textClass: "text-red-400",
    stroke: "#EF4444",
    dotClass: "bg-red-400",
  };
}

export function LatencyMonitor({ status, metrics }: LatencyMonitorProps) {
  const quality = getPingQuality(metrics.rttMs, status);
  const history = metrics.rttHistory;

  // Build crisp SVG sparkline polyline from real RTT samples
  const svgW = 68;
  const svgH = 22;
  const maxVal = Math.max(60, ...history, 1);
  const points =
    history.length >= 2
      ? history
          .map((val, idx) => {
            const x = (idx / Math.max(1, history.length - 1)) * svgW;
            const y = svgH - 2 - (Math.min(val, maxVal) / maxVal) * (svgH - 5);
            return `${x.toFixed(1)},${y.toFixed(1)}`;
          })
          .join(" ")
      : `0,${(svgH - 3).toFixed(1)} ${svgW},${(svgH - 3).toFixed(1)}`;

  return (
    <div
      className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-white/[0.08] bg-[#14161B] px-3.5 py-2 text-xs shrink-0"
      aria-label="Live latency and round-trip ping monitor"
    >
      {/* RTT Ping + Quality */}
      <div className="flex items-center gap-2">
        <span
          className={`w-1.5 h-1.5 rounded-full shrink-0 ${quality.dotClass}`}
          aria-hidden="true"
        />
        <span className="text-neutral-500">Ping</span>
        <span className="font-mono tabular-nums font-medium text-neutral-100">
          {status === "live" && metrics.rttMs !== null ? `${metrics.rttMs} ms` : "—"}
        </span>
        <span className={`font-medium ${quality.textClass}`}>{quality.label}</span>
      </div>

      <span aria-hidden="true" className="hidden sm:inline text-white/[0.12]">
        |
      </span>

      {/* Mini RTT Sparkline */}
      <svg
        width={svgW}
        height={svgH}
        viewBox={`0 0 ${svgW} ${svgH}`}
        className="hidden sm:block overflow-visible shrink-0"
        aria-hidden="true"
      >
        <line
          x1="0"
          y1={svgH - 2}
          x2={svgW}
          y2={svgH - 2}
          stroke="rgba(255,255,255,0.06)"
          strokeWidth="1"
        />
        <polyline
          fill="none"
          stroke={quality.stroke}
          strokeWidth="1.5"
          strokeLinejoin="round"
          strokeLinecap="round"
          points={points}
        />
      </svg>

      <span aria-hidden="true" className="hidden sm:inline text-white/[0.12]">
        |
      </span>

      {/* Jitter */}
      <div className="flex items-center gap-1.5">
        <span className="text-neutral-500">Jitter</span>
        <span className="font-mono tabular-nums text-neutral-300">
          {status === "live" && metrics.jitterMs !== null ? `±${metrics.jitterMs} ms` : "—"}
        </span>
      </div>

      <span aria-hidden="true" className="text-white/[0.12]">
        |
      </span>

      {/* End-to-End Speech-to-Dub Turnaround Latency */}
      <div className="flex items-center gap-1.5">
        <span className="text-neutral-500">Dub Delay</span>
        <span className="font-mono tabular-nums text-neutral-200">
          {status === "live" && metrics.dubLatencyMs !== null
            ? metrics.dubLatencyMs >= 1000
              ? `${(metrics.dubLatencyMs / 1000).toFixed(2)} s`
              : `${metrics.dubLatencyMs} ms`
            : "—"}
        </span>
      </div>
    </div>
  );
}
