import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  Cable,
  Check,
  Copy,
  Download,
  Eye,
  EyeOff,
  Loader2,
  Monitor,
  Play,
  RefreshCw,
  ShieldCheck,
  Square,
  Subtitles,
  Trash2,
  Volume2,
  VolumeX,
} from "lucide-react";
import { GameAudioBridge, type LatencyMetrics } from "./lib/audioBridge";
import type { RecordedSessionAudio } from "./lib/audioEncoders";
import {
  DEFAULT_GAME_PROFILES,
  TARGET_LANGUAGES,
  buildSrtExport,
  formatTimeShort,
} from "./lib/languages";
import type {
  AppTab,
  BridgeStatus,
  CaptureMode,
  DemoSceneSummary,
  GameProfile,
  GlossaryTerm,
  TranscriptEntry,
  VoiceOption,
} from "./lib/types";
import { AudioMeter } from "./components/AudioMeter";
import { LatencyMonitor } from "./components/LatencyMonitor";
import { SessionRecorder } from "./components/SessionRecorder";
import { ClipDubberView } from "./components/ClipDubberView";
import { GlossaryView } from "./components/GlossaryView";
import { SetupGuideView } from "./components/SetupGuideView";
import { SubtitleOverlay } from "./components/SubtitleOverlay";

const STORAGE_PROFILES_KEY = "dublink_profiles_v1";
const STORAGE_PREFS_KEY = "dublink_prefs_v1";

function loadSavedProfiles(): GameProfile[] {
  try {
    const raw = localStorage.getItem(STORAGE_PROFILES_KEY);
    if (!raw) return DEFAULT_GAME_PROFILES;
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length > 0) return parsed;
  } catch {
    // ignore corrupt storage
  }
  return DEFAULT_GAME_PROFILES;
}

function loadSavedPrefs() {
  try {
    const raw = localStorage.getItem(STORAGE_PREFS_KEY);
    if (!raw) return {};
    return JSON.parse(raw) || {};
  } catch {
    return {};
  }
}

export default function App() {
  const savedPrefs = useMemo(() => loadSavedPrefs(), []);

  const [activeTab, setActiveTab] = useState<AppTab>("live");
  const [captureMode, setCaptureMode] = useState<CaptureMode>(
    savedPrefs.captureMode || "demo"
  );
  const [targetLangCode, setTargetLangCode] = useState<string>(
    savedPrefs.targetLangCode || "es"
  );
  const [selectedVoice, setSelectedVoice] = useState<string>(
    savedPrefs.selectedVoice || "mirror"
  );
  const [echoTargetLanguage, setEchoTargetLanguage] = useState<boolean>(
    Boolean(savedPrefs.echoTargetLanguage)
  );
  const [profiles, setProfiles] = useState<GameProfile[]>(loadSavedProfiles);
  const [activeProfileId, setActiveProfileId] = useState<string>(
    savedPrefs.activeProfileId || DEFAULT_GAME_PROFILES[0].id
  );

  // Mixer levels
  const [originalVolume, setOriginalVolume] = useState<number>(
    typeof savedPrefs.originalVolume === "number" ? savedPrefs.originalVolume : 0.35
  );
  const [dubVolume, setDubVolume] = useState<number>(
    typeof savedPrefs.dubVolume === "number" ? savedPrefs.dubVolume : 1.0
  );
  const [duckAmount, setDuckAmount] = useState<number>(
    typeof savedPrefs.duckAmount === "number" ? savedPrefs.duckAmount : 0.72
  );
  const [muteDub, setMuteDub] = useState<boolean>(false);
  const [echoShield, setEchoShield] = useState<boolean>(
    typeof savedPrefs.echoShield === "boolean" ? savedPrefs.echoShield : true
  );
  const [monitorCapturedAudio, setMonitorCapturedAudio] = useState<boolean>(
    typeof savedPrefs.monitorCapturedAudio === "boolean"
      ? savedPrefs.monitorCapturedAudio
      : false
  );
  const [noiseGateDb, setNoiseGateDb] = useState<number>(
    typeof savedPrefs.noiseGateDb === "number" ? savedPrefs.noiseGateDb : -44
  );

  // Runtime state
  const [status, setStatus] = useState<BridgeStatus>("idle");
  const [isDucking, setIsDucking] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string>("");
  const [loopNotice, setLoopNotice] = useState<string>("");
  const [latencyMetrics, setLatencyMetrics] = useState<LatencyMetrics>({
    rttMs: null,
    jitterMs: null,
    dubLatencyMs: null,
    rttHistory: [],
  });
  const [isRecording, setIsRecording] = useState<boolean>(false);
  const [recordingDurationSec, setRecordingDurationSec] = useState<number>(0);
  const [recordedAudio, setRecordedAudio] = useState<RecordedSessionAudio | null>(null);
  const [transcript, setTranscript] = useState<TranscriptEntry[]>([]);
  const [currentOriginal, setCurrentOriginal] = useState<string>("");
  const [currentTranslated, setCurrentTranslated] = useState<string>("");
  const [showOverlay, setShowOverlay] = useState<boolean>(false);
  const [copiedTranscript, setCopiedTranscript] = useState<boolean>(false);
  const [showPreview, setShowPreview] = useState<boolean>(true);
  const [hasVideoTrack, setHasVideoTrack] = useState<boolean>(false);

  // Devices, voices & demo scenes
  const [audioDevices, setAudioDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDeviceId, setSelectedDeviceId] = useState<string>("");
  const [voices, setVoices] = useState<VoiceOption[]>([
    { id: "Puck", display_name: "Puck", gender: "male", description: "Energetic mid-range" },
    { id: "Charon", display_name: "Charon", gender: "male", description: "Deep narrative" },
    { id: "Kore", display_name: "Kore", gender: "female", description: "Clear broadcast" },
    { id: "Fenrir", display_name: "Fenrir", gender: "male", description: "Urgent tactical" },
    { id: "Zephyr", display_name: "Zephyr", gender: "female", description: "Warm natural" },
    { id: "Aoede", display_name: "Aoede", gender: "female", description: "Expressive character" },
  ]);
  const [demoScenes, setDemoScenes] = useState<DemoSceneSummary[]>([]);
  const [selectedSceneId, setSelectedSceneId] = useState<string>("fantasy-rpg");
  const [loadingSceneId, setLoadingSceneId] = useState<string | null>(null);

  const bridgeRef = useRef<GameAudioBridge | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const logEndRef = useRef<HTMLDivElement | null>(null);

  // Buffers for assembling streamed transcript chunks without stale closures
  const activeOriginalRef = useRef<string>("");
  const activeTranslatedRef = useRef<string>("");
  const activeEntryIdRef = useRef<string | null>(null);

  const selectedLanguage = useMemo(
    () => TARGET_LANGUAGES.find((l) => l.code === targetLangCode) || TARGET_LANGUAGES[1],
    [targetLangCode]
  );

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || profiles[0],
    [profiles, activeProfileId]
  );

  // Persist profiles & prefs
  useEffect(() => {
    try {
      localStorage.setItem(STORAGE_PROFILES_KEY, JSON.stringify(profiles));
    } catch {
      // ignore storage errors
    }
  }, [profiles]);

  useEffect(() => {
    try {
      localStorage.setItem(
        STORAGE_PREFS_KEY,
        JSON.stringify({
          captureMode,
          targetLangCode,
          selectedVoice,
          echoTargetLanguage,
          activeProfileId,
          originalVolume,
          dubVolume,
          duckAmount,
          echoShield,
          monitorCapturedAudio,
          noiseGateDb,
        })
      );
    } catch {
      // ignore storage errors
    }
  }, [
    captureMode,
    targetLangCode,
    selectedVoice,
    echoTargetLanguage,
    activeProfileId,
    originalVolume,
    dubVolume,
    duckAmount,
    echoShield,
    monitorCapturedAudio,
    noiseGateDb,
  ]);

  // Fetch voices and demo scenes
  useEffect(() => {
    fetch("/api/voices")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.voices && Array.isArray(data.voices) && data.voices.length > 0) {
          setVoices(data.voices);
        }
      })
      .catch(() => {});

    fetch("/api/demo-scenes")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.scenes && Array.isArray(data.scenes) && data.scenes.length > 0) {
          setDemoScenes(data.scenes);
          setSelectedSceneId(data.scenes[0].id);
        }
      })
      .catch(() => {});
  }, []);

  const refreshAudioDevices = useCallback(async () => {
    try {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      const devices = await navigator.mediaDevices.enumerateDevices();
      const inputs = devices.filter((d) => d.kind === "audioinput");
      setAudioDevices(inputs);
      if (inputs.length > 0 && !selectedDeviceId) {
        setSelectedDeviceId(inputs[0].deviceId);
      }
    } catch {
      // ignore
    }
  }, [selectedDeviceId]);

  useEffect(() => {
    void refreshAudioDevices();
  }, [refreshAudioDevices]);

  // Helper to commit or update live transcript entry
  const upsertActiveEntry = useCallback((orig: string, trans: string) => {
    const now = formatTimeShort();
    if (!activeEntryIdRef.current) {
      activeEntryIdRef.current = `entry-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    }
    const id = activeEntryIdRef.current;

    setTranscript((prev) => {
      const idx = prev.findIndex((e) => e.id === id);
      const nextItem: TranscriptEntry = {
        id,
        timestamp: idx >= 0 ? prev[idx].timestamp : now,
        original: orig.trim(),
        translated: trans.trim(),
        isFinal: true,
      };
      if (idx >= 0) {
        const copy = [...prev];
        copy[idx] = nextItem;
        return copy;
      }
      return [...prev, nextItem];
    });
  }, []);

  // Initialize GameAudioBridge once
  useEffect(() => {
    const bridge = new GameAudioBridge({
      onStatus: (nextStatus) => {
        setStatus(nextStatus);
        if (nextStatus === "idle" || nextStatus === "error") {
          setIsDucking(false);
          setHasVideoTrack(false);
          if (videoRef.current) {
            videoRef.current.srcObject = null;
          }
        }
      },
      onInterimInput: (text) => {
        setCurrentOriginal(text);
      },
      onInputTranscript: (chunk) => {
        const trimmed = chunk.trim();
        if (!trimmed) return;
        const normNew = trimmed.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, "").trim();
        const normPrev = activeOriginalRef.current
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]+/gu, "")
          .trim();
        if (normNew && normPrev && (normPrev === normNew || normPrev.endsWith(normNew))) {
          return;
        }
        activeOriginalRef.current = activeOriginalRef.current
          ? `${activeOriginalRef.current} ${trimmed}`
          : trimmed;
        setCurrentOriginal(activeOriginalRef.current);
        upsertActiveEntry(activeOriginalRef.current, activeTranslatedRef.current);
      },
      onOutputTranscript: (chunk) => {
        const trimmed = chunk.trim();
        if (!trimmed) return;
        const normNew = trimmed.toLowerCase().replace(/[^\p{L}\p{N}\s]+/gu, "").trim();
        const normPrev = activeTranslatedRef.current
          .toLowerCase()
          .replace(/[^\p{L}\p{N}\s]+/gu, "")
          .trim();
        if (normNew && normPrev && (normPrev === normNew || normPrev.endsWith(normNew))) {
          return;
        }
        activeTranslatedRef.current = activeTranslatedRef.current
          ? `${activeTranslatedRef.current} ${trimmed}`
          : trimmed;
        setCurrentTranslated(activeTranslatedRef.current);
        upsertActiveEntry(activeOriginalRef.current, activeTranslatedRef.current);
      },
      onTurnComplete: () => {
        // Seal completed dialogue turn so the next spoken line starts a fresh block cleanly
        if (activeOriginalRef.current || activeTranslatedRef.current) {
          activeEntryIdRef.current = null;
          activeOriginalRef.current = "";
          activeTranslatedRef.current = "";
        }
      },
      onLoopSuppressed: () => {
        setLoopNotice("Feedback loop detected and cleared automatically.");
        window.setTimeout(() => setLoopNotice(""), 4500);
      },
      onMetrics: (metrics) => {
        setLatencyMetrics(metrics);
      },
      onRecordingTick: (durationSec) => {
        setRecordingDurationSec(durationSec);
      },
      onRecordingReady: (recording) => {
        setIsRecording(false);
        setRecordedAudio(recording);
        setRecordingDurationSec(recording.durationSec);
      },
      onError: (message) => {
        setErrorMessage(message);
        setStatus("error");
      },
      onDuckingChange: (ducking) => {
        setIsDucking(ducking);
      },
      onDemoEnded: () => {
        void bridge.stop();
      },
    });
    bridgeRef.current = bridge;

    return () => {
      bridge.destroy();
      bridgeRef.current = null;
    };
  }, [upsertActiveEntry]);

  // Keep mixer synchronized live
  useEffect(() => {
    bridgeRef.current?.updateMixer({
      originalVolume,
      dubVolume,
      duckAmount,
      muteDub,
      echoShield,
      monitorCapturedAudio,
      noiseGateDb,
    });
  }, [
    originalVolume,
    dubVolume,
    duckAmount,
    muteDub,
    echoShield,
    monitorCapturedAudio,
    noiseGateDb,
  ]);

  // Auto-scroll transcript log
  useEffect(() => {
    logEndRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [transcript.length]);

  const buildStartConfig = () => ({
    targetLanguageCode: selectedLanguage.code,
    voiceName: selectedVoice,
    echoTargetLanguage,
    glossary: activeProfile?.terms || [],
    originalVolume,
    dubVolume,
    duckAmount,
    muteDub,
    echoShield,
    monitorCapturedAudio,
    noiseGateDb,
  });

  const resetActiveLine = () => {
    activeEntryIdRef.current = null;
    activeOriginalRef.current = "";
    activeTranslatedRef.current = "";
    setCurrentOriginal("");
    setCurrentTranslated("");
  };

  const handleStopSession = async () => {
    await bridgeRef.current?.stop();
    setLoadingSceneId(null);
    setHasVideoTrack(false);
    if (videoRef.current) videoRef.current.srcObject = null;
  };

  const handleStartLive = async () => {
    if (!bridgeRef.current) return;
    setErrorMessage("");
    resetActiveLine();

    try {
      if (captureMode === "window") {
        const stream = await bridgeRef.current.startWindowCapture(buildStartConfig());
        if (stream.getVideoTracks().length > 0 && videoRef.current) {
          videoRef.current.srcObject = stream;
          setHasVideoTrack(true);
        }
      } else if (captureMode === "mic") {
        await bridgeRef.current.startMicCapture(buildStartConfig(), selectedDeviceId || undefined);
        void refreshAudioDevices();
      } else {
        await handlePlayDemoScene(selectedSceneId);
      }
    } catch {
      // Error message already reported through callback
    }
  };

  const handlePlayDemoScene = async (sceneId: string) => {
    if (!bridgeRef.current) return;
    setErrorMessage("");
    setSelectedSceneId(sceneId);
    setLoadingSceneId(sceneId);
    resetActiveLine();

    try {
      const resp = await fetch("/api/demo-scene", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ sceneId }),
      });
      const data = await resp.json();
      if (!resp.ok) {
        throw new Error(data?.error || "Could not load test scene audio.");
      }

      await bridgeRef.current.startDemoPlayback(buildStartConfig(), data.audioBase64);
    } catch (err) {
      setErrorMessage(
        err instanceof Error ? err.message : "Failed to play test scene."
      );
      setStatus("error");
    } finally {
      setLoadingSceneId(null);
    }
  };

  const handlePrimaryToggle = () => {
    if (status === "live" || status === "connecting") {
      void handleStopSession();
    } else {
      if (activeTab !== "live") setActiveTab("live");
      void handleStartLive();
    }
  };

  // Glossary CRUD handlers
  const handleCreateProfile = (name: string, genre: string) => {
    const newProfile: GameProfile = {
      id: `profile-${Date.now()}`,
      name,
      genre,
      defaultLanguageCode: targetLangCode,
      terms: [],
    };
    setProfiles((prev) => [...prev, newProfile]);
    setActiveProfileId(newProfile.id);
  };

  const handleDeleteProfile = (id: string) => {
    setProfiles((prev) => {
      const next = prev.filter((p) => p.id !== id);
      if (activeProfileId === id && next.length > 0) {
        setActiveProfileId(next[0].id);
      }
      return next;
    });
  };

  const handleAddTerm = (profileId: string, term: Omit<GlossaryTerm, "id">) => {
    setProfiles((prev) =>
      prev.map((p) =>
        p.id === profileId
          ? {
              ...p,
              terms: [...p.terms, { ...term, id: `term-${Date.now()}` }],
            }
          : p
      )
    );
  };

  const handleDeleteTerm = (profileId: string, termId: string) => {
    setProfiles((prev) =>
      prev.map((p) =>
        p.id === profileId
          ? { ...p, terms: p.terms.filter((t) => t.id !== termId) }
          : p
      )
    );
  };

  const handleCopyTranscript = async () => {
    if (transcript.length === 0) return;
    const text = transcript
      .map(
        (t) =>
          `[${t.timestamp}] ${t.original ? `${t.original} → ` : ""}${t.translated}`
      )
      .join("\n");
    await navigator.clipboard.writeText(text);
    setCopiedTranscript(true);
    window.setTimeout(() => setCopiedTranscript(false), 1600);
  };

  const handleExportSrt = () => {
    if (transcript.length === 0) return;
    const srt = buildSrtExport(transcript);
    const blob = new Blob([srt], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `dublink-${selectedLanguage.code}-subtitles.srt`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const isRunning = status === "live" || status === "connecting";

  const latestEntry = transcript[transcript.length - 1];
  const displayTranslated = currentTranslated || latestEntry?.translated || "";
  const displayOriginal = currentOriginal || latestEntry?.original || "";

  return (
    <div className="min-h-screen bg-[#0C0D10] text-[#F3F4F6] flex flex-col">
      {/* Top Bar Contract: 3 clean zones separated by gap-8 */}
      <header className="sticky top-0 z-40 h-16 border-b border-white/[0.08] bg-[#0C0D10]/95 backdrop-blur-md">
        <div className="max-w-[1360px] h-full mx-auto px-6 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveTab("live")}
            className="font-display text-lg font-bold tracking-tight text-white whitespace-nowrap shrink-0 cursor-pointer"
          >
            DubLink
          </button>

          {/* Zone 2: 4 clean single-line navigation links */}
          <nav
            aria-label="Primary"
            className="hidden md:flex items-center gap-7 text-sm font-medium"
          >
            {(
              [
                { id: "live", label: "Live Bridge" },
                { id: "clip", label: "Clip Dubber" },
                { id: "glossary", label: "Glossary" },
                { id: "setup", label: "Setup Guide" },
              ] as const
            ).map((item) => {
              const active = activeTab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveTab(item.id)}
                  className={`py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    active
                      ? "border-amber-500 text-white"
                      : "border-transparent text-neutral-400 hover:text-neutral-100"
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={handlePrimaryToggle}
              className={`inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                isRunning
                  ? "bg-red-500/15 border border-red-500/40 text-red-200 hover:bg-red-500/25"
                  : "bg-amber-500 hover:bg-amber-400 text-neutral-950"
              }`}
            >
              {status === "connecting" ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Connecting…
                </>
              ) : status === "live" ? (
                <>
                  <Square className="w-3 h-3 fill-current" />
                  Stop Session
                </>
              ) : (
                <>
                  <Play className="w-3 h-3 fill-current" />
                  Start Translating
                </>
              )}
            </button>
          </div>
        </div>
      </header>

      {/* Mobile navigation strip */}
      <nav
        aria-label="Mobile navigation"
        className="md:hidden flex items-center gap-5 px-6 py-2.5 border-b border-white/[0.08] overflow-x-auto bg-[#0C0D10]"
      >
        {(
          [
            { id: "live", label: "Live Bridge" },
            { id: "clip", label: "Clip Dubber" },
            { id: "glossary", label: "Glossary" },
            { id: "setup", label: "Setup Guide" },
          ] as const
        ).map((item) => {
          const active = activeTab === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => setActiveTab(item.id)}
              className={`text-xs font-medium whitespace-nowrap shrink-0 pb-1 border-b-2 transition-colors cursor-pointer ${
                active
                  ? "border-amber-500 text-white"
                  : "border-transparent text-neutral-400"
              }`}
            >
              {item.label}
            </button>
          );
        })}
      </nav>

      {/* Main Content */}
      <main className="flex-1">
        {activeTab === "live" && (
          <div className="max-w-[1360px] mx-auto px-6 py-7 flex flex-col gap-6">
            {/* Compact Hero / Context Row */}
            <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
              <div className="flex flex-col gap-1">
                <h1 className="font-display text-2xl sm:text-3xl font-semibold tracking-tight text-white">
                  Live Game Audio Bridge
                </h1>
                <p className="text-sm text-neutral-400">
                  Attach any game window, tab, or virtual cable and listen to dialogue translated live into{" "}
                  <span className="text-neutral-200">{selectedLanguage.name}</span>.
                </p>
              </div>
              <div className="flex flex-col items-start lg:items-end gap-2 shrink-0">
                <LatencyMonitor status={status} metrics={latencyMetrics} />
                <div className="flex items-center gap-2 text-xs text-neutral-400">
                  {status === "live" && (
                    <span
                      className="w-2 h-2 rounded-full bg-emerald-400"
                      aria-hidden="true"
                    />
                  )}
                  <span>
                    {status === "live"
                      ? `Streaming live to ${selectedLanguage.name}`
                      : status === "connecting"
                      ? "Opening live translation stream…"
                      : status === "error"
                      ? "Connection error"
                      : "Ready to attach"}
                  </span>
                  {isDucking && status === "live" && (
                    <>
                      <span aria-hidden="true" className="text-neutral-600">
                        ·
                      </span>
                      <span className="text-amber-400">Ducking active</span>
                    </>
                  )}
                  {loopNotice && (
                    <>
                      <span aria-hidden="true" className="text-neutral-600">
                        ·
                      </span>
                      <span className="text-emerald-400">{loopNotice}</span>
                    </>
                  )}
                </div>
              </div>
            </div>

            {errorMessage && (
              <div className="flex items-start justify-between gap-3 rounded-lg border border-red-500/35 bg-red-500/10 px-4 py-3 text-sm text-red-200">
                <div className="flex items-start gap-2.5">
                  <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>{errorMessage}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setErrorMessage("")}
                  className="text-xs text-red-300 hover:text-white underline shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}

            {/* Main 2-column Studio Console */}
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
              {/* Left Column: Audio Source + Language + Mixer */}
              <div className="lg:col-span-5 flex flex-col gap-5">
                {/* Source Selection Card */}
                <section className="rounded-lg border border-white/[0.08] bg-[#14161B] p-5 flex flex-col gap-4">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm font-semibold text-neutral-100">
                      Audio Source
                    </h2>
                    <span className="text-xs text-neutral-500">
                      {captureMode === "window"
                        ? "Browser / window audio"
                        : captureMode === "mic"
                        ? "Direct input / cable"
                        : "Built-in demo dialogue"}
                    </span>
                  </div>

                  {/* Segmented Source Selector */}
                  <div className="grid grid-cols-3 gap-1 p-1 rounded-md bg-[#0C0D10] border border-white/[0.06]">
                    {(
                      [
                        { id: "window", label: "Game Window", icon: Monitor },
                        { id: "mic", label: "Virtual Cable", icon: Cable },
                        { id: "demo", label: "Test Scene", icon: Play },
                      ] as const
                    ).map((mode) => {
                      const Icon = mode.icon;
                      const active = captureMode === mode.id;
                      return (
                        <button
                          key={mode.id}
                          type="button"
                          onClick={() => setCaptureMode(mode.id)}
                          className={`inline-flex items-center justify-center gap-1.5 px-2 py-2 text-xs font-medium rounded transition-colors whitespace-nowrap cursor-pointer ${
                            active
                              ? "bg-[#1B1E25] text-white border border-white/[0.1]"
                              : "text-neutral-400 hover:text-neutral-200 border border-transparent"
                          }`}
                        >
                          <Icon className="w-3.5 h-3.5 shrink-0" />
                          <span>{mode.label}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Mode-specific controls */}
                  {captureMode === "window" && (
                    <div className="flex flex-col gap-3">
                      <p className="text-xs text-neutral-400 leading-relaxed">
                        Click <span className="text-neutral-200">Start Translating</span>, pick your game window, browser tab, or monitor, and check{" "}
                        <span className="text-amber-300">Share audio</span> at the bottom of the dialog.
                      </p>

                      {hasVideoTrack && (
                        <div className="flex flex-col gap-2">
                          <div className="flex items-center justify-between text-xs text-neutral-400">
                            <span>Attached preview</span>
                            <button
                              type="button"
                              onClick={() => setShowPreview((v) => !v)}
                              className="inline-flex items-center gap-1 text-neutral-300 hover:text-white cursor-pointer"
                            >
                              {showPreview ? (
                                <>
                                  <EyeOff className="w-3 h-3" />
                                  Hide
                                </>
                              ) : (
                                <>
                                  <Eye className="w-3 h-3" />
                                  Show
                                </>
                              )}
                            </button>
                          </div>
                          <video
                            ref={videoRef}
                            autoPlay
                            muted
                            playsInline
                            className={`w-full rounded border border-white/[0.08] bg-black object-cover aspect-video ${
                              showPreview ? "block" : "hidden"
                            }`}
                          />
                        </div>
                      )}
                      {!hasVideoTrack && (
                        <video ref={videoRef} autoPlay muted playsInline className="hidden" />
                      )}
                    </div>
                  )}

                  {captureMode === "mic" && (
                    <div className="flex flex-col gap-3">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-neutral-400">Input Device</span>
                        <button
                          type="button"
                          onClick={refreshAudioDevices}
                          className="inline-flex items-center gap-1 text-neutral-400 hover:text-white cursor-pointer"
                        >
                          <RefreshCw className="w-3 h-3" />
                          Refresh
                        </button>
                      </div>
                      <select
                        value={selectedDeviceId}
                        onChange={(e) => setSelectedDeviceId(e.target.value)}
                        className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-amber-500/60"
                      >
                        {audioDevices.length === 0 ? (
                          <option value="">Default system audio input</option>
                        ) : (
                          audioDevices.map((d, i) => (
                            <option key={d.deviceId || i} value={d.deviceId}>
                              {d.label || `Audio Input ${i + 1}`}
                            </option>
                          ))
                        )}
                      </select>
                      <p className="text-xs text-neutral-500 leading-relaxed">
                        Works with VB-Cable, BlackHole, Windows Stereo Mix, or HDMI capture cards for PC and console games.{" "}
                        <button
                          type="button"
                          onClick={() => setActiveTab("setup")}
                          className="text-amber-400 hover:underline cursor-pointer"
                        >
                          View setup guide
                        </button>
                      </p>
                    </div>
                  )}

                  {captureMode === "demo" && (
                    <div className="flex flex-col divide-y divide-white/[0.06] -my-1">
                      {demoScenes.map((scene) => {
                        const isSelected = scene.id === selectedSceneId;
                        const isLoading = loadingSceneId === scene.id;
                        return (
                          <div
                            key={scene.id}
                            className="py-2.5 flex items-center justify-between gap-3"
                          >
                            <button
                              type="button"
                              onClick={() => setSelectedSceneId(scene.id)}
                              className="flex-1 min-w-0 text-left flex flex-col gap-0.5 cursor-pointer group"
                            >
                              <span
                                className={`text-sm font-medium truncate transition-colors ${
                                  isSelected
                                    ? "text-amber-400"
                                    : "text-neutral-200 group-hover:text-white"
                                }`}
                              >
                                {scene.title}
                              </span>
                              <span className="text-xs text-neutral-500 truncate">
                                {scene.sourceLanguageLabel} · {scene.genre} · {scene.durationHint}
                              </span>
                            </button>
                            <button
                              type="button"
                              onClick={() => void handlePlayDemoScene(scene.id)}
                              disabled={isLoading}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-white/[0.12] hover:border-amber-500/60 hover:text-amber-300 text-neutral-200 transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
                            >
                              {isLoading ? (
                                <Loader2 className="w-3 h-3 animate-spin" />
                              ) : (
                                <Play className="w-3 h-3 fill-current" />
                              )}
                              Test
                            </button>
                          </div>
                        );
                      })}
                      {demoScenes.length === 0 && (
                        <p className="py-4 text-xs text-neutral-500">
                          Loading sample game scenes…
                        </p>
                      )}
                    </div>
                  )}
                </section>

                {/* Translation Output Settings */}
                <section className="rounded-lg border border-white/[0.08] bg-[#14161B] p-5 flex flex-col gap-4">
                  <h2 className="font-display text-sm font-semibold text-neutral-100">
                    Language & Voice
                  </h2>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3.5">
                    <label className="flex flex-col gap-1.5 text-xs">
                      <span className="text-neutral-400">Listen In (Native Language)</span>
                      <select
                        value={targetLangCode}
                        onChange={(e) => setTargetLangCode(e.target.value)}
                        className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-amber-500/60"
                      >
                        {TARGET_LANGUAGES.map((lang) => (
                          <option key={lang.code} value={lang.code}>
                            {lang.name} ({lang.nativeName})
                          </option>
                        ))}
                      </select>
                    </label>

                    <label className="flex flex-col gap-1.5 text-xs">
                      <span className="text-neutral-400">Dub Voice</span>
                      <select
                        value={selectedVoice}
                        onChange={(e) => setSelectedVoice(e.target.value)}
                        className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-amber-500/60"
                      >
                        <option value="mirror">Mirror Original Speaker</option>
                        {voices.map((v) => (
                          <option key={v.id} value={v.id}>
                            {v.display_name}
                            {v.gender ? ` · ${v.gender}` : ""}
                          </option>
                        ))}
                      </select>
                    </label>
                  </div>

                  <div className="flex items-center justify-between gap-3 pt-1">
                    <label className="flex-1 flex flex-col gap-1.5 text-xs">
                      <span className="text-neutral-400">Game Glossary Profile</span>
                      <select
                        value={activeProfileId}
                        onChange={(e) => setActiveProfileId(e.target.value)}
                        className="bg-[#0C0D10] border border-white/[0.1] rounded-md px-3 py-2 text-sm text-neutral-100 focus:outline-none focus:border-amber-500/60"
                      >
                        {profiles.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name} ({p.terms.length} terms)
                          </option>
                        ))}
                      </select>
                    </label>
                    <button
                      type="button"
                      onClick={() => setActiveTab("glossary")}
                      className="mt-5 px-3 py-2 text-xs font-medium rounded-md border border-white/[0.1] hover:border-white/[0.22] text-neutral-300 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
                    >
                      Edit Terms
                    </button>
                  </div>

                  <label className="flex items-center gap-2.5 text-xs text-neutral-400 pt-1 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={echoTargetLanguage}
                      onChange={(e) => setEchoTargetLanguage(e.target.checked)}
                      className="accent-amber-500 rounded cursor-pointer"
                    />
                    <span>Echo lines already spoken in {selectedLanguage.name}</span>
                  </label>
                </section>

                {/* Real-time Audio Mixer & Auto-Ducking */}
                <section className="rounded-lg border border-white/[0.08] bg-[#14161B] p-5 flex flex-col gap-5">
                  <div className="flex items-center justify-between">
                    <h2 className="font-display text-sm font-semibold text-neutral-100">
                      Audio Mixer & Ducking
                    </h2>
                    <button
                      type="button"
                      onClick={() => setMuteDub((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                        muteDub
                          ? "border-amber-500/40 bg-amber-500/12 text-amber-300"
                          : "border-white/[0.1] text-neutral-300 hover:border-white/[0.2]"
                      }`}
                    >
                      {muteDub ? (
                        <>
                          <VolumeX className="w-3.5 h-3.5" />
                          Subtitles Only
                        </>
                      ) : (
                        <>
                          <Volume2 className="w-3.5 h-3.5" />
                          Dub Voice On
                        </>
                      )}
                    </button>
                  </div>

                  <div className="flex flex-col gap-4">
                    <AudioMeter
                      analyser={bridgeRef.current?.getInputAnalyser() ?? null}
                      active={status === "live"}
                      accentColor="#F59E0B"
                      label="Game Audio Input"
                      sublabel="16 kHz PCM"
                    />
                    <AudioMeter
                      analyser={bridgeRef.current?.getOutputAnalyser() ?? null}
                      active={status === "live" && !muteDub}
                      accentColor="#10B981"
                      label="Translated Dub Output"
                      sublabel="24 kHz PCM"
                    />
                  </div>

                  <div className="flex flex-col gap-4 pt-2 border-t border-white/[0.06]">
                    <label className="flex flex-col gap-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-neutral-300">Original Game Volume</span>
                        <span className="font-mono tabular-nums text-neutral-400">
                          {Math.round(originalVolume * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1}
                        step={0.01}
                        value={originalVolume}
                        onChange={(e) => setOriginalVolume(Number(e.target.value))}
                        className="studio-slider studio-slider-slate w-full"
                      />
                    </label>

                    <label className="flex flex-col gap-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-neutral-300">Translated Dub Volume</span>
                        <span className="font-mono tabular-nums text-neutral-400">
                          {muteDub ? "Muted" : `${Math.round(dubVolume * 100)}%`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={1.25}
                        step={0.01}
                        value={dubVolume}
                        onChange={(e) => setDubVolume(Number(e.target.value))}
                        className="studio-slider w-full"
                      />
                    </label>

                    <label className="flex flex-col gap-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-neutral-300">Auto-Duck Depth (when dub speaks)</span>
                        <span className="font-mono tabular-nums text-neutral-400">
                          {Math.round(duckAmount * 100)}%
                        </span>
                      </div>
                      <input
                        type="range"
                        min={0}
                        max={0.95}
                        step={0.01}
                        value={duckAmount}
                        onChange={(e) => setDuckAmount(Number(e.target.value))}
                        className="studio-slider w-full"
                      />
                    </label>

                    <label className="flex flex-col gap-2">
                      <div className="flex items-center justify-between text-xs">
                        <span className="text-neutral-300">Input Noise Gate</span>
                        <span className="font-mono tabular-nums text-neutral-400">
                          {noiseGateDb <= -60 ? "Off" : `${noiseGateDb} dB`}
                        </span>
                      </div>
                      <input
                        type="range"
                        min={-60}
                        max={-20}
                        step={1}
                        value={noiseGateDb}
                        onChange={(e) => setNoiseGateDb(Number(e.target.value))}
                        className="studio-slider studio-slider-slate w-full"
                      />
                    </label>

                    <div className="pt-2 border-t border-white/[0.06] flex flex-col gap-2.5">
                      <label className="flex items-start gap-2.5 text-xs text-neutral-300 cursor-pointer select-none">
                        <input
                          type="checkbox"
                          checked={echoShield}
                          onChange={(e) => setEchoShield(e.target.checked)}
                          className="accent-amber-500 rounded mt-0.5 cursor-pointer"
                        />
                        <span className="flex flex-col gap-0.5">
                          <span className="inline-flex items-center gap-1.5 font-medium text-neutral-200">
                            <ShieldCheck className="w-3.5 h-3.5 text-emerald-400" />
                            Echo Shield (stop repeating loops)
                          </span>
                          <span className="text-neutral-500 leading-relaxed">
                            Mutes input while the dub speaks and enables echo cancellation to stop self-feedback.
                          </span>
                        </span>
                      </label>

                      {captureMode !== "demo" && (
                        <label className="flex items-start gap-2.5 text-xs text-neutral-300 cursor-pointer select-none">
                          <input
                            type="checkbox"
                            checked={monitorCapturedAudio}
                            onChange={(e) => setMonitorCapturedAudio(e.target.checked)}
                            className="accent-amber-500 rounded mt-0.5 cursor-pointer"
                          />
                          <span className="flex flex-col gap-0.5">
                            <span className="font-medium text-neutral-200">
                              Monitor captured game audio
                            </span>
                            <span className="text-neutral-500 leading-relaxed">
                              Leave off if you already hear the game directly, otherwise audio doubles and echoes.
                            </span>
                          </span>
                        </label>
                      )}
                    </div>

                    <SessionRecorder
                      isLive={status === "live"}
                      isRecording={isRecording}
                      recordingDurationSec={recordingDurationSec}
                      recordedAudio={recordedAudio}
                      languageCode={selectedLanguage.code}
                      onStartRecording={() => {
                        if (bridgeRef.current?.startRecording()) {
                          setRecordedAudio(null);
                          setRecordingDurationSec(0);
                          setIsRecording(true);
                        }
                      }}
                      onStopRecording={() => {
                        bridgeRef.current?.stopRecording();
                        setIsRecording(false);
                      }}
                      onDiscardRecording={() => {
                        setRecordedAudio(null);
                        setRecordingDurationSec(0);
                      }}
                    />
                  </div>
                </section>
              </div>

              {/* Right Column: Live Subtitles Stage & Dialogue Transcript */}
              <section className="lg:col-span-7 rounded-lg border border-white/[0.08] bg-[#14161B] flex flex-col min-h-[640px] lg:sticky lg:top-[84px]">
                {/* Header */}
                <div className="px-5 py-4 border-b border-white/[0.06] flex flex-wrap items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <h2 className="font-display text-sm font-semibold text-neutral-100">
                      Live Dialogue & Subtitles
                    </h2>
                    <span aria-hidden="true" className="text-neutral-600">
                      ·
                    </span>
                    <span className="font-mono text-xs tabular-nums text-neutral-500">
                      {transcript.length} lines
                    </span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setShowOverlay((v) => !v)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border transition-colors whitespace-nowrap cursor-pointer ${
                        showOverlay
                          ? "border-amber-500/40 bg-amber-500/12 text-amber-300"
                          : "border-white/[0.1] text-neutral-300 hover:border-white/[0.2]"
                      }`}
                    >
                      <Subtitles className="w-3.5 h-3.5" />
                      {showOverlay ? "Hide Overlay" : "Floating Bar"}
                    </button>
                    <button
                      type="button"
                      onClick={handleCopyTranscript}
                      disabled={transcript.length === 0}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-white/[0.1] text-neutral-300 hover:border-white/[0.2] disabled:opacity-35 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {copiedTranscript ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                      {copiedTranscript ? "Copied" : "Copy"}
                    </button>
                    <button
                      type="button"
                      onClick={handleExportSrt}
                      disabled={transcript.length === 0}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium rounded border border-white/[0.1] text-neutral-300 hover:border-white/[0.2] disabled:opacity-35 transition-colors whitespace-nowrap cursor-pointer"
                    >
                      <Download className="w-3.5 h-3.5" />
                      SRT
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setTranscript([]);
                        resetActiveLine();
                      }}
                      disabled={transcript.length === 0 && !currentOriginal && !currentTranslated}
                      aria-label="Clear dialogue log"
                      className="p-1.5 rounded border border-white/[0.1] text-neutral-400 hover:text-red-400 hover:border-red-500/30 disabled:opacity-35 transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {/* Large Active Subtitle Monitor */}
                <div className="px-6 py-6 bg-[#0C0D10] border-b border-white/[0.06] flex flex-col gap-2 min-h-[140px] justify-center">
                  <div className="flex items-center justify-between text-xs text-neutral-500">
                    <span>Current Line · {selectedLanguage.name}</span>
                    {selectedVoice === "mirror" ? (
                      <span>Voice Mirroring</span>
                    ) : (
                      <span>Voice: {selectedVoice}</span>
                    )}
                  </div>
                  <p className="font-display text-xl sm:text-2xl font-medium text-white leading-snug text-balance">
                    {displayTranslated || (
                      <span className="text-neutral-600">
                        {status === "live"
                          ? "Listening for in-game speech…"
                          : "Translated speech will stream here in real time."}
                      </span>
                    )}
                  </p>
                  {displayOriginal && (
                    <p className="text-sm text-neutral-400 leading-relaxed pt-1">
                      {displayOriginal}
                    </p>
                  )}
                </div>

                {/* Transcript History List */}
                <div className="flex-1 overflow-y-auto px-5 py-3 divide-y divide-white/[0.06] max-h-[460px]">
                  {transcript.length === 0 ? (
                    <div className="h-full min-h-[280px] flex flex-col items-center justify-center text-center gap-4 px-6 py-10">
                      <div className="flex flex-col gap-1.5 max-w-md">
                        <p className="text-sm font-medium text-neutral-200">
                          No dialogue captured yet
                        </p>
                        <p className="text-xs text-neutral-500 leading-relaxed">
                          Pick a <span className="text-neutral-300">Test Scene</span> on the left to hear live speech-to-speech translation right away, or attach a <span className="text-neutral-300">Game Window</span> or <span className="text-neutral-300">Virtual Cable</span>.
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setCaptureMode("demo");
                          void handlePlayDemoScene(selectedSceneId);
                        }}
                        className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-white/[0.08] hover:bg-white/[0.14] text-neutral-100 transition-colors cursor-pointer"
                      >
                        <Play className="w-3.5 h-3.5 fill-current" />
                        Run Quick Audio Test
                      </button>
                    </div>
                  ) : (
                    transcript.map((entry) => (
                      <div key={entry.id} className="py-4 flex flex-col gap-1.5">
                        <div className="flex items-center gap-2 text-[11px] font-mono tabular-nums text-neutral-500">
                          <span>{entry.timestamp}</span>
                          {entry.sourceLabel && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>{entry.sourceLabel}</span>
                            </>
                          )}
                        </div>
                        {entry.original && (
                          <p className="text-xs text-neutral-400 leading-relaxed">
                            {entry.original}
                          </p>
                        )}
                        <p className="text-sm sm:text-base text-neutral-100 leading-relaxed">
                          {entry.translated || "Translating…"}
                        </p>
                      </div>
                    ))
                  )}
                  <div ref={logEndRef} />
                </div>
              </section>
            </div>
          </div>
        )}

        {activeTab === "clip" && (
          <ClipDubberView
            languages={TARGET_LANGUAGES}
            selectedLanguage={selectedLanguage}
            onSelectLanguage={setTargetLangCode}
            voices={voices}
            selectedVoice={selectedVoice}
            onSelectVoice={setSelectedVoice}
            activeProfileName={activeProfile?.name || "Default"}
            glossary={activeProfile?.terms || []}
          />
        )}

        {activeTab === "glossary" && (
          <GlossaryView
            profiles={profiles}
            activeProfileId={activeProfileId}
            onSelectProfile={setActiveProfileId}
            onCreateProfile={handleCreateProfile}
            onDeleteProfile={handleDeleteProfile}
            onAddTerm={handleAddTerm}
            onDeleteTerm={handleDeleteTerm}
          />
        )}

        {activeTab === "setup" && <SetupGuideView />}
      </main>

      {/* Optional compact floating subtitle overlay */}
      {showOverlay && (
        <SubtitleOverlay
          original={displayOriginal}
          translated={displayTranslated}
          languageName={selectedLanguage.name}
          isLive={status === "live"}
          onClose={() => setShowOverlay(false)}
        />
      )}
    </div>
  );
}
