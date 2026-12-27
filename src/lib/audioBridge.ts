import type { BridgeStatus, GlossaryTerm } from "./types";
import type { RecordedSessionAudio } from "./audioEncoders";

export interface LatencyMetrics {
  rttMs: number | null;
  jitterMs: number | null;
  dubLatencyMs: number | null;
  rttHistory: number[];
}

export interface BridgeCallbacks {
  onStatus: (status: BridgeStatus, detail?: string) => void;
  onInterimInput: (text: string) => void;
  onInputTranscript: (text: string) => void;
  onOutputTranscript: (text: string) => void;
  onTurnComplete?: () => void;
  onLoopSuppressed?: (phrase: string) => void;
  onMetrics?: (metrics: LatencyMetrics) => void;
  onRecordingTick?: (durationSec: number) => void;
  onRecordingReady?: (recording: RecordedSessionAudio) => void;
  onError: (message: string) => void;
  onDuckingChange: (isDucking: boolean) => void;
  onDemoEnded?: () => void;
}

export interface BridgeStartConfig {
  targetLanguageCode: string;
  voiceName: string;
  echoTargetLanguage: boolean;
  glossary: GlossaryTerm[];
  originalVolume: number; // 0..1
  dubVolume: number; // 0..1
  duckAmount: number; // 0..1
  muteDub: boolean;
  echoShield: boolean; // Prevent translated audio from feeding back into input
  monitorCapturedAudio: boolean; // Play captured window/mic audio locally (off by default to prevent doubling)
  noiseGateDb: number; // -60 (off) to -20 dB
}

const MAX_QUEUE_AHEAD_SEC = 4.0;
const ECHO_TAIL_MS = 320;
const NOISE_HOLD_MS = 220;

function computeRmsDb(input: Float32Array): number {
  let sumSq = 0;
  for (let i = 0; i < input.length; i++) {
    sumSq += input[i] * input[i];
  }
  const rms = Math.sqrt(sumSq / Math.max(1, input.length));
  if (rms < 1e-6) return -100;
  return 20 * Math.log10(rms);
}

function normalizePhrase(text: string): string {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, "")
    .replace(/\s+/g, " ")
    .trim();
}

function hasInternalWordLoop(text: string): boolean {
  const words = normalizePhrase(text).split(" ").filter(Boolean);
  if (words.length < 4) return false;
  // Detect a single word repeated 4+ times consecutively
  let run = 1;
  for (let i = 1; i < words.length; i++) {
    if (words[i] === words[i - 1]) {
      run++;
      if (run >= 4) return true;
    } else {
      run = 1;
    }
  }
  return false;
}

function floatToInt16Resampled(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate = 16000
): Int16Array {
  if (inputSampleRate === targetSampleRate) {
    const out = new Int16Array(input.length);
    for (let i = 0; i < input.length; i++) {
      const s = Math.max(-1, Math.min(1, input[i]));
      out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
    }
    return out;
  }

  const ratio = inputSampleRate / targetSampleRate;
  const newLength = Math.floor(input.length / ratio);
  const out = new Int16Array(newLength);
  for (let i = 0; i < newLength; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(input.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += input[j];
      count++;
    }
    const sample = count > 0 ? sum / count : input[start] || 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

function int16ToBase64(buffer: Int16Array): string {
  const bytes = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  let binary = "";
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary);
}

function createSilenceBase64(sampleCount: number): string {
  return int16ToBase64(new Int16Array(sampleCount));
}

function base64ToFloat32(base64: string): Float32Array {
  const binary = atob(base64);
  const len = binary.length;
  const bytes = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer, 0, Math.floor(len / 2));
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / 0x8000;
  }
  return float32;
}

export class GameAudioBridge {
  private ws: WebSocket | null = null;
  private inputCtx: AudioContext | null = null;
  private outputCtx: AudioContext | null = null;
  private inputAnalyser: AnalyserNode | null = null;
  private outputAnalyser: AnalyserNode | null = null;
  private originalGain: GainNode | null = null;
  private dubGain: GainNode | null = null;
  private recordOriginalGain: GainNode | null = null;
  private recordDubStreamDest: MediaStreamAudioDestinationNode | null = null;
  private recordDubBridgeSource: MediaStreamAudioSourceNode | null = null;
  private recordLimiter: DynamicsCompressorNode | null = null;
  private recordProcessor: ScriptProcessorNode | null = null;
  private recordSilentSink: GainNode | null = null;
  private isRecording = false;
  private recordedChunks: Float32Array[] = [];
  private recordedSamples = 0;
  private lastRecordingTickAt = 0;
  private processorNode: ScriptProcessorNode | null = null;
  private silentSinkNode: GainNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | AudioBufferSourceNode | null = null;
  private mediaStream: MediaStream | null = null;
  private demoSource: AudioBufferSourceNode | null = null;
  private activePlaybackNodes = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private duckReleaseTimer: number | null = null;
  private isDucking = false;
  private isLive = false;
  private isDemoSource = false;
  private sessionSeq = 0;
  private gateOpenUntil = 0;
  private echoBlockUntil = 0;
  private recentOutputPhrases: string[] = [];
  private silenceCache = new Map<number, string>();
  private pingIntervalId: number | null = null;
  private rttHistory: number[] = [];
  private lastRttMs: number | null = null;
  private lastJitterMs: number | null = null;
  private lastDubLatencyMs: number | null = null;
  private awaitingFirstDub = false;
  private lastSpeechSentAt = 0;
  private callbacks: BridgeCallbacks;
  private config: BridgeStartConfig = {
    targetLanguageCode: "es",
    voiceName: "mirror",
    echoTargetLanguage: false,
    glossary: [],
    originalVolume: 0.35,
    dubVolume: 1.0,
    duckAmount: 0.72,
    muteDub: false,
    echoShield: true,
    monitorCapturedAudio: false,
    noiseGateDb: -44,
  };

  constructor(callbacks: BridgeCallbacks) {
    this.callbacks = callbacks;
  }

  public getInputAnalyser(): AnalyserNode | null {
    return this.inputAnalyser;
  }

  public getOutputAnalyser(): AnalyserNode | null {
    return this.outputAnalyser;
  }

  public getMediaStream(): MediaStream | null {
    return this.mediaStream;
  }

  public updateMixer(
    partial: Partial<
      Pick<
        BridgeStartConfig,
        | "originalVolume"
        | "dubVolume"
        | "duckAmount"
        | "muteDub"
        | "echoShield"
        | "monitorCapturedAudio"
        | "noiseGateDb"
      >
    >
  ) {
    const monitorChanged =
      typeof partial.monitorCapturedAudio === "boolean" &&
      partial.monitorCapturedAudio !== this.config.monitorCapturedAudio;

    this.config = { ...this.config, ...partial };
    this.applyGainTargets();

    // Live-toggle monitoring on window/mic capture without reconnecting
    if (monitorChanged && this.sourceNode && this.originalGain && !this.isDemoSource) {
      try {
        this.sourceNode.disconnect(this.originalGain);
      } catch {
        // Not currently connected
      }
      if (this.config.monitorCapturedAudio) {
        this.sourceNode.connect(this.originalGain);
      }
    }
  }

  private getSilenceChunk(sampleCount: number): string {
    let cached = this.silenceCache.get(sampleCount);
    if (!cached) {
      cached = createSilenceBase64(sampleCount);
      this.silenceCache.set(sampleCount, cached);
    }
    return cached;
  }

  private applyGainTargets() {
    const now = this.inputCtx?.currentTime ?? 0;
    const targetOrig = this.isDucking
      ? this.config.originalVolume * (1 - this.config.duckAmount)
      : this.config.originalVolume;
    const safeOrig = Math.max(0, targetOrig);

    if (this.originalGain && this.inputCtx) {
      this.originalGain.gain.setTargetAtTime(
        safeOrig,
        now,
        this.isDucking ? 0.06 : 0.25
      );
    }
    if (this.recordOriginalGain && this.inputCtx) {
      this.recordOriginalGain.gain.setTargetAtTime(
        safeOrig,
        now,
        this.isDucking ? 0.06 : 0.25
      );
    }
    if (this.dubGain && this.outputCtx) {
      const targetDub = this.config.muteDub ? 0 : this.config.dubVolume;
      this.dubGain.gain.setTargetAtTime(
        Math.max(0, targetDub),
        this.outputCtx.currentTime,
        0.04
      );
    }
  }

  private setDucking(active: boolean) {
    if (this.isDucking === active) return;
    this.isDucking = active;
    this.callbacks.onDuckingChange(active);
    this.applyGainTargets();
  }

  private checkRepetitionLoop(chunk: string): boolean {
    const normalized = normalizePhrase(chunk);
    if (!normalized) return false;

    if (hasInternalWordLoop(chunk)) {
      return true;
    }

    // Track last 5 normalized chunks for identical repeats
    this.recentOutputPhrases.push(normalized);
    if (this.recentOutputPhrases.length > 5) {
      this.recentOutputPhrases.shift();
    }

    if (normalized.length >= 2 && this.recentOutputPhrases.length >= 3) {
      const lastThree = this.recentOutputPhrases.slice(-3);
      if (lastThree.every((p) => p === normalized)) {
        return true;
      }
    }
    return false;
  }

  private async setupContexts() {
    if (!this.inputCtx) {
      this.inputCtx = new AudioContext();
    }
    if (this.inputCtx.state === "suspended") {
      await this.inputCtx.resume();
    }

    if (!this.outputCtx) {
      this.outputCtx = new AudioContext({ sampleRate: 24000 });
    }
    if (this.outputCtx.state === "suspended") {
      await this.outputCtx.resume();
    }

    if (!this.inputAnalyser) {
      this.inputAnalyser = this.inputCtx.createAnalyser();
      this.inputAnalyser.fftSize = 512;
      this.inputAnalyser.smoothingTimeConstant = 0.62;
    }

    if (!this.originalGain) {
      this.originalGain = this.inputCtx.createGain();
      this.originalGain.gain.value = this.config.originalVolume;
      this.originalGain.connect(this.inputCtx.destination);
    }

    if (!this.outputAnalyser) {
      this.outputAnalyser = this.outputCtx.createAnalyser();
      this.outputAnalyser.fftSize = 512;
      this.outputAnalyser.smoothingTimeConstant = 0.62;
    }

    if (!this.dubGain) {
      this.dubGain = this.outputCtx.createGain();
      this.dubGain.gain.value = this.config.muteDub ? 0 : this.config.dubVolume;
      this.dubGain.connect(this.outputAnalyser);
      this.outputAnalyser.connect(this.outputCtx.destination);
    }

    // Combined session recording mix graph (original ducked game audio + translated dub)
    if (!this.recordOriginalGain) {
      this.recordOriginalGain = this.inputCtx.createGain();
      this.recordOriginalGain.gain.value = this.config.originalVolume;
    }

    if (!this.recordDubStreamDest) {
      this.recordDubStreamDest = this.outputCtx.createMediaStreamDestination();
      this.dubGain.connect(this.recordDubStreamDest);
    }

    if (!this.recordLimiter) {
      this.recordLimiter = this.inputCtx.createDynamicsCompressor();
      this.recordLimiter.threshold.value = -2;
      this.recordLimiter.knee.value = 6;
      this.recordLimiter.ratio.value = 8;
      this.recordLimiter.attack.value = 0.005;
      this.recordLimiter.release.value = 0.08;
      this.recordOriginalGain.connect(this.recordLimiter);
    }

    if (!this.recordDubBridgeSource) {
      this.recordDubBridgeSource = this.inputCtx.createMediaStreamSource(
        this.recordDubStreamDest.stream
      );
      this.recordDubBridgeSource.connect(this.recordLimiter);
    }

    if (!this.recordProcessor) {
      this.recordProcessor = this.inputCtx.createScriptProcessor(4096, 1, 1);
      this.recordSilentSink = this.inputCtx.createGain();
      this.recordSilentSink.gain.value = 0;
      this.recordLimiter.connect(this.recordProcessor);
      this.recordProcessor.connect(this.recordSilentSink);
      this.recordSilentSink.connect(this.inputCtx.destination);

      this.recordProcessor.onaudioprocess = (event) => {
        if (!this.isRecording || !this.inputCtx) return;
        const chunk = new Float32Array(event.inputBuffer.getChannelData(0));
        this.recordedChunks.push(chunk);
        this.recordedSamples += chunk.length;
        const nowMs = performance.now();
        if (nowMs - this.lastRecordingTickAt >= 200) {
          this.lastRecordingTickAt = nowMs;
          this.callbacks.onRecordingTick?.(
            this.recordedSamples / this.inputCtx.sampleRate
          );
        }
      };
    }
  }

  public startRecording(): boolean {
    if (!this.inputCtx || !this.isLive) return false;
    this.recordedChunks = [];
    this.recordedSamples = 0;
    this.lastRecordingTickAt = performance.now();
    this.isRecording = true;
    this.callbacks.onRecordingTick?.(0);
    return true;
  }

  public stopRecording(): RecordedSessionAudio | null {
    if (!this.isRecording) return null;
    this.isRecording = false;
    const sampleRate = this.inputCtx?.sampleRate || 48000;
    if (this.recordedSamples === 0 || this.recordedChunks.length === 0) {
      this.recordedChunks = [];
      this.recordedSamples = 0;
      return null;
    }
    const recording: RecordedSessionAudio = {
      chunks: this.recordedChunks,
      sampleRate,
      totalSamples: this.recordedSamples,
      durationSec: this.recordedSamples / sampleRate,
    };
    this.recordedChunks = [];
    this.recordedSamples = 0;
    this.callbacks.onRecordingReady?.(recording);
    return recording;
  }

  private async connectWebSocket(
    config: BridgeStartConfig,
    mySeq: number
  ): Promise<void> {
    this.config = { ...config };
    this.callbacks.onStatus("connecting");

    const protocol = window.location.protocol === "https:" ? "wss:" : "ws:";
    const wsUrl = `${protocol}//${window.location.host}/ws/translate`;

    await new Promise<void>((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      this.ws = ws;
      let settled = false;

      const timeout = window.setTimeout(() => {
        if (!settled) {
          settled = true;
          reject(new Error("Timed out connecting to live translation server."));
          ws.close();
        }
      }, 15000);

      ws.onopen = () => {
        if (mySeq !== this.sessionSeq) {
          ws.close();
          return;
        }
        ws.send(
          JSON.stringify({
            type: "start",
            targetLanguageCode: config.targetLanguageCode,
            voiceName: config.voiceName,
            echoTargetLanguage: config.echoTargetLanguage,
            glossary: config.glossary.map((g) => ({
              source: g.source,
              target: g.target,
              note: g.note,
            })),
          })
        );
      };

      ws.onmessage = (event) => {
        if (mySeq !== this.sessionSeq) return;
        let msg: {
          type?: string;
          ts?: number;
          status?: string;
          text?: string;
          data?: string;
          message?: string;
          reason?: string;
        };
        try {
          msg = JSON.parse(event.data);
        } catch {
          return;
        }

        if (msg.type === "pong" && typeof msg.ts === "number") {
          const rtt = Math.max(0, Math.round(performance.now() - msg.ts));
          this.recordPingSample(rtt);
          return;
        }

        if (msg.type === "status") {
          if (msg.status === "live") {
            this.isLive = true;
            this.startPingLoop(mySeq);
            this.callbacks.onStatus("live");
            if (!settled) {
              settled = true;
              window.clearTimeout(timeout);
              resolve();
            }
          } else if (msg.status === "connecting") {
            this.callbacks.onStatus("connecting");
          } else if (msg.status === "error") {
            this.isLive = false;
            this.stopPingLoop();
            this.callbacks.onStatus("error");
            if (!settled) {
              settled = true;
              window.clearTimeout(timeout);
              reject(new Error(msg.message || "Could not start translation session."));
            }
          } else if (msg.status === "closed" || msg.status === "stopped") {
            if (this.isLive) {
              this.isLive = false;
              this.stopPingLoop();
              this.callbacks.onStatus("idle", msg.reason);
            }
          }
        } else if (msg.type === "interim_input" && msg.text) {
          this.callbacks.onInterimInput(msg.text);
        } else if (msg.type === "input_transcript" && msg.text) {
          this.callbacks.onInputTranscript(msg.text);
        } else if (msg.type === "output_transcript" && msg.text) {
          if (this.checkRepetitionLoop(msg.text)) {
            this.clearPlaybackQueue();
            this.echoBlockUntil = performance.now() + 700;
            this.recentOutputPhrases = [];
            this.callbacks.onLoopSuppressed?.(msg.text.trim());
            return;
          }
          this.callbacks.onOutputTranscript(msg.text);
        } else if (msg.type === "audio" && msg.data) {
          if (this.awaitingFirstDub && this.lastSpeechSentAt > 0) {
            const elapsed = Math.round(performance.now() - this.lastSpeechSentAt);
            if (elapsed > 0 && elapsed < 15000) {
              this.lastDubLatencyMs = elapsed;
              this.emitMetrics();
            }
            this.awaitingFirstDub = false;
          }
          this.enqueueTranslatedAudio(msg.data);
        } else if (msg.type === "interrupted") {
          this.awaitingFirstDub = false;
          this.clearPlaybackQueue();
        } else if (msg.type === "turn_complete") {
          this.recentOutputPhrases = [];
          this.awaitingFirstDub = false;
          this.callbacks.onTurnComplete?.();
        } else if (msg.type === "error" && msg.message) {
          this.callbacks.onError(msg.message);
          if (!settled) {
            settled = true;
            window.clearTimeout(timeout);
            reject(new Error(msg.message));
          }
        }
      };

      ws.onerror = () => {
        if (mySeq !== this.sessionSeq) return;
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error("WebSocket connection error."));
        }
      };

      ws.onclose = () => {
        if (mySeq !== this.sessionSeq) return;
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error("Translation socket closed before ready."));
        }
        if (this.isLive) {
          this.isLive = false;
          this.stopPingLoop();
          this.callbacks.onStatus("idle");
        }
      };
    });
  }

  private attachCaptureNode(
    source: AudioNode,
    routeOriginalToSpeakers: boolean,
    isIsolatedDemo: boolean,
    mySeq: number
  ) {
    if (!this.inputCtx || !this.inputAnalyser || !this.originalGain) return;

    this.isDemoSource = isIsolatedDemo;
    source.connect(this.inputAnalyser);

    // Always feed source into recordOriginalGain so combined exports include ducked game audio
    if (this.recordOriginalGain) {
      source.connect(this.recordOriginalGain);
    }

    // Only route captured audio to speakers for demo scenes OR when user explicitly enables Monitor
    if (routeOriginalToSpeakers) {
      source.connect(this.originalGain);
    }

    const processor = this.inputCtx.createScriptProcessor(4096, 1, 1);
    this.processorNode = processor;

    const silentGain = this.inputCtx.createGain();
    silentGain.gain.value = 0;
    this.silentSinkNode = silentGain;

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(this.inputCtx.destination);

    const sampleRate = this.inputCtx.sampleRate;
    const expected16kSamples = Math.floor(4096 / (sampleRate / 16000));

    processor.onaudioprocess = (event) => {
      if (
        mySeq !== this.sessionSeq ||
        !this.isLive ||
        !this.ws ||
        this.ws.readyState !== WebSocket.OPEN
      ) {
        return;
      }

      const channelData = event.inputBuffer.getChannelData(0);
      const nowMs = performance.now();

      // Echo Shield: when live capture (window/mic) could hear our own dubbed speakers,
      // send silence frames during active dub playback + brief room-reverb tail.
      const blockForEcho =
        !isIsolatedDemo &&
        this.config.echoShield &&
        !this.config.muteDub &&
        (this.activePlaybackNodes.size > 0 || nowMs < this.echoBlockUntil);

      if (blockForEcho) {
        this.ws.send(
          JSON.stringify({
            type: "audio",
            data: this.getSilenceChunk(expected16kSamples),
          })
        );
        return;
      }

      // Optional Noise Gate: suppress pure ambient hiss/wind so the model doesn't loop on noise
      if (!isIsolatedDemo && this.config.noiseGateDb > -60) {
        const rmsDb = computeRmsDb(channelData);
        if (rmsDb >= this.config.noiseGateDb) {
          this.gateOpenUntil = nowMs + NOISE_HOLD_MS;
        } else if (nowMs > this.gateOpenUntil) {
          this.ws.send(
            JSON.stringify({
              type: "audio",
              data: this.getSilenceChunk(expected16kSamples),
            })
          );
          return;
        }
      }

      // Stamp start of outgoing speech frame to measure real translation turnaround time
      if (!this.awaitingFirstDub) {
        const rmsDb = computeRmsDb(channelData);
        if (rmsDb > -48) {
          this.lastSpeechSentAt = nowMs;
          this.awaitingFirstDub = true;
        }
      }

      const pcm16 = floatToInt16Resampled(channelData, sampleRate, 16000);
      const base64 = int16ToBase64(pcm16);
      this.ws.send(JSON.stringify({ type: "audio", data: base64 }));
    };
  }

  private emitMetrics() {
    this.callbacks.onMetrics?.({
      rttMs: this.lastRttMs,
      jitterMs: this.lastJitterMs,
      dubLatencyMs: this.lastDubLatencyMs,
      rttHistory: [...this.rttHistory],
    });
  }

  private recordPingSample(rtt: number) {
    this.lastRttMs = rtt;
    this.rttHistory.push(rtt);
    if (this.rttHistory.length > 20) {
      this.rttHistory.shift();
    }
    if (this.rttHistory.length >= 2) {
      let diffSum = 0;
      for (let i = 1; i < this.rttHistory.length; i++) {
        diffSum += Math.abs(this.rttHistory[i] - this.rttHistory[i - 1]);
      }
      this.lastJitterMs = Math.round(diffSum / (this.rttHistory.length - 1));
    }
    this.emitMetrics();
  }

  private startPingLoop(mySeq: number) {
    this.stopPingLoop();
    const sendPing = () => {
      if (
        mySeq !== this.sessionSeq ||
        !this.ws ||
        this.ws.readyState !== WebSocket.OPEN
      ) {
        return;
      }
      try {
        this.ws.send(JSON.stringify({ type: "ping", ts: performance.now() }));
      } catch {
        // ignore
      }
    };
    sendPing();
    this.pingIntervalId = window.setInterval(sendPing, 2000);
  }

  private stopPingLoop() {
    if (this.pingIntervalId !== null) {
      window.clearInterval(this.pingIntervalId);
      this.pingIntervalId = null;
    }
  }

  private enqueueTranslatedAudio(base64Pcm: string) {
    if (!this.outputCtx || !this.dubGain) return;
    if (this.outputCtx.state === "suspended") {
      void this.outputCtx.resume();
    }

    const samples = base64ToFloat32(base64Pcm);
    if (samples.length === 0) return;

    const now = this.outputCtx.currentTime;

    // Prevent runaway stacked backlog / delayed echo if chunks ever pile up > 4s ahead
    if (this.nextPlayTime - now > MAX_QUEUE_AHEAD_SEC) {
      this.clearPlaybackQueue();
    }

    const buffer = this.outputCtx.createBuffer(1, samples.length, 24000);
    buffer.getChannelData(0).set(samples);

    const src = this.outputCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.dubGain);

    if (this.nextPlayTime < now + 0.02) {
      this.nextPlayTime = now + 0.04;
    }

    src.start(this.nextPlayTime);
    this.nextPlayTime += buffer.duration;

    this.activePlaybackNodes.add(src);
    if (this.duckReleaseTimer !== null) {
      window.clearTimeout(this.duckReleaseTimer);
      this.duckReleaseTimer = null;
    }
    this.setDucking(true);

    src.onended = () => {
      this.activePlaybackNodes.delete(src);
      if (this.activePlaybackNodes.size === 0) {
        // Hold brief tail so speaker reverb doesn't re-trigger the input capture
        this.echoBlockUntil = Math.max(
          this.echoBlockUntil,
          performance.now() + ECHO_TAIL_MS
        );
        this.duckReleaseTimer = window.setTimeout(() => {
          this.setDucking(false);
          this.duckReleaseTimer = null;
        }, 420);
      }
    };
  }

  public clearPlaybackQueue() {
    for (const node of this.activePlaybackNodes) {
      try {
        node.onended = null;
        node.stop();
      } catch {
        // Ignore already stopped
      }
    }
    this.activePlaybackNodes.clear();
    if (this.outputCtx) {
      this.nextPlayTime = this.outputCtx.currentTime;
    }
    this.setDucking(false);
  }

  public async startWindowCapture(config: BridgeStartConfig): Promise<MediaStream> {
    await this.stop();
    const mySeq = this.sessionSeq;
    await this.setupContexts();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: config.echoShield,
          noiseSuppression: config.echoShield,
          autoGainControl: false,
        },
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Window sharing was cancelled. Select a game window or browser tab and check 'Share audio'."
          : "Could not capture window audio. Try Microphone / Virtual Cable or a Test Scene.";
      this.callbacks.onError(msg);
      throw err;
    }

    if (mySeq !== this.sessionSeq) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("Capture cancelled.");
    }

    const audioTracks = stream.getAudioTracks();
    if (audioTracks.length === 0) {
      stream.getTracks().forEach((t) => t.stop());
      const errMsg =
        "No audio track was shared. When picking a browser tab or window, enable 'Share audio' at the bottom of the picker dialog.";
      this.callbacks.onError(errMsg);
      throw new Error(errMsg);
    }

    this.mediaStream = stream;
    audioTracks[0].addEventListener("ended", () => {
      if (mySeq === this.sessionSeq) {
        void this.stop();
      }
    });

    await this.connectWebSocket(config, mySeq);
    if (mySeq !== this.sessionSeq || !this.inputCtx) {
      throw new Error("Session closed.");
    }

    const audioOnlyStream = new MediaStream([audioTracks[0]]);
    const src = this.inputCtx.createMediaStreamSource(audioOnlyStream);
    this.sourceNode = src;
    // Do NOT monitor captured window/screen audio by default — the user already hears the game,
    // and routing it out doubles the audio and risks feeding DubLink's own dub back in.
    this.attachCaptureNode(src, config.monitorCapturedAudio, false, mySeq);

    return stream;
  }

  public async startMicCapture(
    config: BridgeStartConfig,
    deviceId?: string
  ): Promise<MediaStream> {
    await this.stop();
    const mySeq = this.sessionSeq;
    await this.setupContexts();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: config.echoShield,
          noiseSuppression: config.echoShield,
          autoGainControl: config.echoShield,
        },
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.name === "NotAllowedError"
          ? "Microphone permission was denied. Allow audio input access to attach a virtual cable or mic."
          : "Could not open the selected audio input device.";
      this.callbacks.onError(msg);
      throw err;
    }

    if (mySeq !== this.sessionSeq) {
      stream.getTracks().forEach((t) => t.stop());
      throw new Error("Capture cancelled.");
    }

    this.mediaStream = stream;
    await this.connectWebSocket(config, mySeq);
    if (mySeq !== this.sessionSeq || !this.inputCtx) {
      throw new Error("Session closed.");
    }

    const src = this.inputCtx.createMediaStreamSource(stream);
    this.sourceNode = src;
    this.attachCaptureNode(src, config.monitorCapturedAudio, false, mySeq);

    return stream;
  }

  public async startDemoPlayback(
    config: BridgeStartConfig,
    audioBase64: string
  ): Promise<void> {
    await this.stop();
    const mySeq = this.sessionSeq;
    await this.setupContexts();
    await this.connectWebSocket(config, mySeq);

    if (mySeq !== this.sessionSeq || !this.inputCtx) {
      throw new Error("Session closed.");
    }

    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const decoded = await this.inputCtx.decodeAudioData(bytes.buffer.slice(0));
    if (mySeq !== this.sessionSeq || !this.inputCtx) return;

    const bufferSource = this.inputCtx.createBufferSource();
    bufferSource.buffer = decoded;
    this.demoSource = bufferSource;
    this.sourceNode = bufferSource;

    // Isolated audio buffer: safe to monitor original game audio with ducking and zero echo feedback
    this.attachCaptureNode(bufferSource, true, true, mySeq);
    bufferSource.start(0);

    bufferSource.onended = () => {
      window.setTimeout(() => {
        if (this.demoSource === bufferSource && mySeq === this.sessionSeq) {
          this.callbacks.onDemoEnded?.();
        }
      }, 2800);
    };
  }

  public async stop(): Promise<void> {
    if (this.isRecording) {
      this.stopRecording();
    }
    this.sessionSeq += 1;
    this.isLive = false;
    this.isDemoSource = false;
    this.stopPingLoop();
    this.rttHistory = [];
    this.lastRttMs = null;
    this.lastJitterMs = null;
    this.lastDubLatencyMs = null;
    this.awaitingFirstDub = false;
    this.lastSpeechSentAt = 0;
    this.emitMetrics();
    this.recentOutputPhrases = [];
    this.echoBlockUntil = 0;
    this.gateOpenUntil = 0;
    this.clearPlaybackQueue();

    if (this.duckReleaseTimer !== null) {
      window.clearTimeout(this.duckReleaseTimer);
      this.duckReleaseTimer = null;
    }

    if (this.demoSource) {
      try {
        this.demoSource.onended = null;
        this.demoSource.stop();
      } catch {
        // ignore
      }
      this.demoSource = null;
    }

    if (this.processorNode) {
      this.processorNode.onaudioprocess = null;
      try {
        this.processorNode.disconnect();
      } catch {
        // ignore
      }
      this.processorNode = null;
    }

    if (this.silentSinkNode) {
      try {
        this.silentSinkNode.disconnect();
      } catch {
        // ignore
      }
      this.silentSinkNode = null;
    }

    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }

    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }

    if (this.ws) {
      const ws = this.ws;
      this.ws = null;
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "stop" }));
        } catch {
          // ignore
        }
      }
      ws.close();
    }

    this.callbacks.onStatus("idle");
  }

  public destroy() {
    void this.stop();
    if (this.inputCtx) {
      void this.inputCtx.close();
      this.inputCtx = null;
    }
    if (this.outputCtx) {
      void this.outputCtx.close();
      this.outputCtx = null;
    }
    this.inputAnalyser = null;
    this.outputAnalyser = null;
    this.originalGain = null;
    this.dubGain = null;
    this.recordOriginalGain = null;
    this.recordDubStreamDest = null;
    this.recordDubBridgeSource = null;
    this.recordLimiter = null;
    this.recordProcessor = null;
    this.recordSilentSink = null;
  }
}
