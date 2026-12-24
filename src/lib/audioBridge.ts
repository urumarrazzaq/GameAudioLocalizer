import type { BridgeStatus, GlossaryTerm } from "./types";

export interface BridgeCallbacks {
  onStatus: (status: BridgeStatus, detail?: string) => void;
  onInterimInput: (text: string) => void;
  onInputTranscript: (text: string) => void;
  onOutputTranscript: (text: string) => void;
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
  duckAmount: number; // 0..1 (percentage to reduce original audio while dub speaks)
  muteDub: boolean;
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
  private processorNode: ScriptProcessorNode | null = null;
  private sourceNode: MediaStreamAudioSourceNode | AudioBufferSourceNode | null = null;
  private mediaStream: MediaStream | null = null;
  private demoSource: AudioBufferSourceNode | null = null;
  private activePlaybackNodes = new Set<AudioBufferSourceNode>();
  private nextPlayTime = 0;
  private duckReleaseTimer: number | null = null;
  private isDucking = false;
  private isLive = false;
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

  public updateMixer(partial: Partial<Pick<BridgeStartConfig, "originalVolume" | "dubVolume" | "duckAmount" | "muteDub">>) {
    this.config = { ...this.config, ...partial };
    this.applyGainTargets();
  }

  private applyGainTargets() {
    const now = this.inputCtx?.currentTime ?? 0;
    if (this.originalGain && this.inputCtx) {
      const targetOrig = this.isDucking
        ? this.config.originalVolume * (1 - this.config.duckAmount)
        : this.config.originalVolume;
      this.originalGain.gain.setTargetAtTime(Math.max(0, targetOrig), now, this.isDucking ? 0.06 : 0.25);
    }
    if (this.dubGain && this.outputCtx) {
      const targetDub = this.config.muteDub ? 0 : this.config.dubVolume;
      this.dubGain.gain.setTargetAtTime(Math.max(0, targetDub), this.outputCtx.currentTime, 0.04);
    }
  }

  private setDucking(active: boolean) {
    if (this.isDucking === active) return;
    this.isDucking = active;
    this.callbacks.onDuckingChange(active);
    this.applyGainTargets();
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
      this.inputAnalyser.fftSize = 256;
      this.inputAnalyser.smoothingTimeConstant = 0.72;
    }

    if (!this.originalGain) {
      this.originalGain = this.inputCtx.createGain();
      this.originalGain.gain.value = this.config.originalVolume;
      this.originalGain.connect(this.inputCtx.destination);
    }

    if (!this.outputAnalyser) {
      this.outputAnalyser = this.outputCtx.createAnalyser();
      this.outputAnalyser.fftSize = 256;
      this.outputAnalyser.smoothingTimeConstant = 0.72;
    }

    if (!this.dubGain) {
      this.dubGain = this.outputCtx.createGain();
      this.dubGain.gain.value = this.config.muteDub ? 0 : this.config.dubVolume;
      this.dubGain.connect(this.outputAnalyser);
      this.outputAnalyser.connect(this.outputCtx.destination);
    }
  }

  private async connectWebSocket(config: BridgeStartConfig): Promise<void> {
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
        let msg: {
          type?: string;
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

        if (msg.type === "status") {
          if (msg.status === "live") {
            this.isLive = true;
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
            this.callbacks.onStatus("error");
            if (!settled) {
              settled = true;
              window.clearTimeout(timeout);
              reject(new Error(msg.message || "Could not start translation session."));
            }
          } else if (msg.status === "closed" || msg.status === "stopped") {
            if (this.isLive) {
              this.isLive = false;
              this.callbacks.onStatus("idle", msg.reason);
            }
          }
        } else if (msg.type === "interim_input" && msg.text) {
          this.callbacks.onInterimInput(msg.text);
        } else if (msg.type === "input_transcript" && msg.text) {
          this.callbacks.onInputTranscript(msg.text);
        } else if (msg.type === "output_transcript" && msg.text) {
          this.callbacks.onOutputTranscript(msg.text);
        } else if (msg.type === "audio" && msg.data) {
          this.enqueueTranslatedAudio(msg.data);
        } else if (msg.type === "interrupted") {
          this.clearPlaybackQueue();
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
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error("WebSocket connection error."));
        }
      };

      ws.onclose = () => {
        if (!settled) {
          settled = true;
          window.clearTimeout(timeout);
          reject(new Error("Translation socket closed before ready."));
        }
        if (this.isLive) {
          this.isLive = false;
          this.callbacks.onStatus("idle");
        }
      };
    });
  }

  private attachCaptureNode(source: AudioNode, routeOriginalToSpeakers: boolean) {
    if (!this.inputCtx || !this.inputAnalyser || !this.originalGain) return;

    // Connect source to visual analyser
    source.connect(this.inputAnalyser);

    // Optionally play original game audio through gain node (for demo scenes or virtual cable monitoring)
    if (routeOriginalToSpeakers) {
      source.connect(this.originalGain);
    }

    // Stream 16kHz mono PCM to WebSocket bridge
    const processor = this.inputCtx.createScriptProcessor(4096, 1, 1);
    this.processorNode = processor;

    // Use a silent sink so ScriptProcessorNode fires without duplicating audio
    const silentGain = this.inputCtx.createGain();
    silentGain.gain.value = 0;

    source.connect(processor);
    processor.connect(silentGain);
    silentGain.connect(this.inputCtx.destination);

    const sampleRate = this.inputCtx.sampleRate;
    processor.onaudioprocess = (event) => {
      if (!this.isLive || !this.ws || this.ws.readyState !== WebSocket.OPEN) return;
      const channelData = event.inputBuffer.getChannelData(0);
      const pcm16 = floatToInt16Resampled(channelData, sampleRate, 16000);
      const base64 = int16ToBase64(pcm16);
      this.ws.send(JSON.stringify({ type: "audio", data: base64 }));
    };
  }

  private enqueueTranslatedAudio(base64Pcm: string) {
    if (!this.outputCtx || !this.dubGain) return;
    if (this.outputCtx.state === "suspended") {
      void this.outputCtx.resume();
    }

    const samples = base64ToFloat32(base64Pcm);
    if (samples.length === 0) return;

    const buffer = this.outputCtx.createBuffer(1, samples.length, 24000);
    buffer.getChannelData(0).set(samples);

    const src = this.outputCtx.createBufferSource();
    src.buffer = buffer;
    src.connect(this.dubGain);

    const now = this.outputCtx.currentTime;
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
        this.duckReleaseTimer = window.setTimeout(() => {
          this.setDucking(false);
          this.duckReleaseTimer = null;
        }, 420);
      }
    };
  }

  private clearPlaybackQueue() {
    for (const node of this.activePlaybackNodes) {
      try {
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
    await this.setupContexts();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: {
          echoCancellation: false,
          noiseSuppression: false,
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
      void this.stop();
    });

    await this.connectWebSocket(config);

    if (!this.inputCtx) throw new Error("Audio context closed.");
    const audioOnlyStream = new MediaStream([audioTracks[0]]);
    const src = this.inputCtx.createMediaStreamSource(audioOnlyStream);
    this.sourceNode = src;
    // Play captured tab/game audio through our duckable original gain (note: on desktop system capture user may lower Original slider if echoing)
    this.attachCaptureNode(src, true);

    return stream;
  }

  public async startMicCapture(config: BridgeStartConfig, deviceId?: string): Promise<MediaStream> {
    await this.stop();
    await this.setupContexts();

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          deviceId: deviceId ? { exact: deviceId } : undefined,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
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

    this.mediaStream = stream;
    await this.connectWebSocket(config);

    if (!this.inputCtx) throw new Error("Audio context closed.");
    const src = this.inputCtx.createMediaStreamSource(stream);
    this.sourceNode = src;
    // Mic/virtual cable audio is routed to translator only by default (prevents feedback loop unless user routes through original slider)
    this.attachCaptureNode(src, false);

    return stream;
  }

  public async startDemoPlayback(config: BridgeStartConfig, audioBase64: string): Promise<void> {
    await this.stop();
    await this.setupContexts();
    await this.connectWebSocket(config);

    if (!this.inputCtx) throw new Error("Audio context closed.");

    const binary = atob(audioBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }

    const decoded = await this.inputCtx.decodeAudioData(bytes.buffer.slice(0));
    const bufferSource = this.inputCtx.createBufferSource();
    bufferSource.buffer = decoded;
    this.demoSource = bufferSource;
    this.sourceNode = bufferSource;

    this.attachCaptureNode(bufferSource, true);
    bufferSource.start(0);

    // Append 1.5s of quiet trailing time so live translator flushes the final words cleanly
    bufferSource.onended = () => {
      window.setTimeout(() => {
        if (this.demoSource === bufferSource) {
          this.callbacks.onDemoEnded?.();
        }
      }, 2800);
    };
  }

  public async stop(): Promise<void> {
    this.isLive = false;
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
      this.processorNode.disconnect();
      this.processorNode = null;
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
  }
}
