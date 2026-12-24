import { useState } from "react";
import { Check, Copy, Monitor, Headphones, Tv, Globe } from "lucide-react";

const PLATFORMS = [
  {
    id: "windows",
    label: "Windows PC",
    icon: Monitor,
    summary: "Steam, Epic Games, Battle.net, or standalone PC games",
    toolName: "VB-Cable (free) or Windows Stereo Mix",
    steps: [
      "Open Windows Sound Settings and set your game's Output Device to CABLE Input (VB-Audio Virtual Cable), or enable Stereo Mix in Recording Devices.",
      "In DubLink's Live Bridge, switch Input Source to Mic / Virtual Cable and select CABLE Output (or Stereo Mix).",
      "Keep your headphones selected as Windows' default Playback Device so you hear only the translated dub and ducked game audio.",
      "Click Start Translating, launch your game, and adjust Original Volume so footsteps and music stay crisp behind the translated voice.",
    ],
  },
  {
    id: "macos",
    label: "macOS",
    icon: Headphones,
    summary: "Native Mac games, Crossover, or Wine wrappers",
    toolName: "BlackHole 2ch (free virtual audio driver)",
    steps: [
      "Install BlackHole 2ch and open Audio MIDI Setup on your Mac.",
      "Create a Multi-Output Device combining BlackHole 2ch and your headphones (turn Drift Correction on for the headphones).",
      "Set your Mac output (or game audio) to the Multi-Output Device, then select BlackHole 2ch inside DubLink under Mic / Virtual Cable.",
      "Lower the Original Volume slider in DubLink if you already hear the raw game audio through your headphones.",
    ],
  },
  {
    id: "browser",
    label: "Cloud & Browser",
    icon: Globe,
    summary: "Xbox Cloud Gaming, GeForce NOW, PlayStation Remote Play, web games",
    toolName: "No extra driver needed — built-in tab/window audio capture",
    steps: [
      "Open your game in a Chrome, Edge, or Brave tab or window.",
      "In DubLink's Live Bridge, select Game Window / Tab as the Input Source.",
      "Click Start Translating, choose your game tab or screen, and make sure the 'Share audio' toggle at the bottom of the browser picker is enabled.",
      "Use Auto-Duck in the mixer so the browser game's volume smoothly dips whenever a translated line plays.",
    ],
  },
  {
    id: "console",
    label: "PS5 / Xbox / Switch",
    icon: Tv,
    summary: "Any console connected through an HDMI capture card",
    toolName: "USB HDMI Capture Card (shows up as a Mic / Audio Input)",
    steps: [
      "Connect your console's HDMI output through a capture card into your computer (or use PS Remote Play / Xbox app on PC).",
      "In DubLink's Live Bridge, choose Mic / Virtual Cable and pick your HDMI capture card's Digital Audio Interface.",
      "Plug your headphones into your computer so you hear the live translated speech while playing on your TV or monitor.",
      "Optionally turn on Subtitle-Only mode if you prefer to keep original Japanese/English voice acting and just read live native captions.",
    ],
  },
];

export function SetupGuideView() {
  const [selectedId, setSelectedId] = useState("windows");
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const platform = PLATFORMS.find((p) => p.id === selectedId) || PLATFORMS[0];

  const handleCopy = async () => {
    const text = `${platform.label} — DubLink Setup\nTool: ${platform.toolName}\n\n${platform.steps
      .map((s, i) => `${i + 1}. ${s}`)
      .join("\n")}`;
    await navigator.clipboard.writeText(text);
    setCopiedId(platform.id);
    window.setTimeout(() => setCopiedId(null), 1800);
  };

  return (
    <div className="max-w-[1160px] mx-auto px-6 py-8 flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-neutral-100">
          Attach to Any Game
        </h1>
        <p className="text-sm text-neutral-400 max-w-2xl">
          DubLink works with any game without installing game mods or touching game files — simply route the game&apos;s audio output into DubLink using one of the setups below.
        </p>
      </div>

      {/* Platform segmented selector */}
      <div className="flex flex-wrap gap-2 border-b border-white/[0.08] pb-4">
        {PLATFORMS.map((p) => {
          const Icon = p.icon;
          const active = p.id === platform.id;
          return (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelectedId(p.id)}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-medium rounded-md border transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                active
                  ? "bg-amber-500/12 border-amber-500/50 text-amber-300"
                  : "bg-[#14161B] border-white/[0.08] text-neutral-300 hover:border-white/[0.18]"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {p.label}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 rounded-lg border border-white/[0.08] bg-[#14161B] p-6 flex flex-col gap-6">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-white/[0.06] pb-4">
            <div className="flex flex-col gap-1">
              <h2 className="font-display text-lg font-medium text-neutral-100">
                {platform.label}
              </h2>
              <p className="text-xs text-neutral-400">
                {platform.summary} · {platform.toolName}
              </p>
            </div>
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-white/[0.12] hover:border-white/[0.24] text-neutral-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              {copiedId === platform.id ? (
                <>
                  <Check className="w-3.5 h-3.5 text-emerald-400" />
                  Copied
                </>
              ) : (
                <>
                  <Copy className="w-3.5 h-3.5" />
                  Copy Steps
                </>
              )}
            </button>
          </div>

          <ol className="flex flex-col gap-4">
            {platform.steps.map((step, idx) => (
              <li key={idx} className="flex items-start gap-4">
                <span className="font-mono text-xs tabular-nums text-amber-400 pt-0.5 shrink-0 w-6">
                  0{idx + 1}.
                </span>
                <p className="text-sm text-neutral-200 leading-relaxed">{step}</p>
              </li>
            ))}
          </ol>
        </div>

        <div className="lg:col-span-4 rounded-lg border border-white/[0.08] bg-[#14161B] p-6 flex flex-col gap-5">
          <h3 className="font-display text-base font-medium text-neutral-100 border-b border-white/[0.06] pb-3">
            Signal Routing Tips
          </h3>
          <div className="flex flex-col gap-4 text-xs text-neutral-400 leading-relaxed">
            <div className="flex flex-col gap-1">
              <span className="font-medium text-neutral-200">Preventing Echo Loops</span>
              <span>
                Use headphones while translating. If the translated voice comes out of open speakers next to a microphone, mute your mic input or switch to a virtual cable.
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-medium text-neutral-200">Keeping SFX & Music Clear</span>
              <span>
                Inside the game settings, keep Dialogue volume high and lower background music slightly. That makes live translation noticeably faster and clearer while Auto-Duck preserves footsteps.
              </span>
            </div>
            <div className="flex flex-col gap-1">
              <span className="font-medium text-neutral-200">Second Monitor Subtitles</span>
              <span>
                Click Pop Out Subtitles in the Live Bridge to float clean, high-contrast captions above your game window using Picture-in-Picture.
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
