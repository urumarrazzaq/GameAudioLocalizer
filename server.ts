import "dotenv/config";
import http from "http";
import path from "path";
import fs from "fs";
import express from "express";
import { WebSocketServer, WebSocket } from "ws";
import { Modality, type LiveServerMessage } from "@google/genai";
import { createServer as createViteServer } from "vite";
import { ai, liveAi, audioAi, formatGeminiError, buildGlossaryInstruction } from "./server/gemini.ts";

const PORT = Number(process.env.PORT) || 3000;
const isProduction = process.env.NODE_ENV === "production";

interface GlossaryEntry {
  source: string;
  target: string;
  note?: string;
}

interface DemoSceneSpec {
  id: string;
  title: string;
  genre: string;
  sourceLanguage: string;
  sourceLanguageLabel: string;
  speaker: string;
  voice: string;
  style: string;
  durationHint: string;
  text: string;
}

const DEMO_SCENES: DemoSceneSpec[] = [
  {
    id: "fantasy-rpg",
    title: "The Sunken Citadel Gate",
    genre: "Action RPG",
    sourceLanguage: "en-US",
    sourceLanguageLabel: "English",
    speaker: "Warden Kael",
    voice: "Charon",
    style: "Weary, urgent medieval knight speaking across a windswept stone bridge",
    durationHint: "0:12",
    text: "Hold there, traveler! The seal on the Sunken Citadel broke before dawn. If you mean to cross the Iron Bridge, draw your blade now. The Ashbound guard never sleeps, and their commander hunts anyone carrying an Ember Relic.",
  },
  {
    id: "tokyo-mech",
    title: "Hangar Alert · Unit 04",
    genre: "Mecha Action",
    sourceLanguage: "ja-JP",
    sourceLanguageLabel: "Japanese",
    speaker: "Operator Sato",
    voice: "Kore",
    style: "Calm yet urgent tactical flight operator over cockpit radio",
    durationHint: "0:10",
    text: "全パイロットに通達します。防衛ライン第三セクターに敵の大型機を確認。四号機は直ちに緊急発進し、市街地から引き離してください。シールド出力は七十パーセントです。",
  },
  {
    id: "tactical-squad",
    title: "Rooftop Breach Callout",
    genre: "Tactical FPS",
    sourceLanguage: "es-ES",
    sourceLanguageLabel: "Spanish",
    speaker: "Sargento Vega",
    voice: "Fenrir",
    style: "Crisp, focused squad leader whispering urgent tactical orders on comms",
    durationHint: "0:09",
    text: "Equipo alfa, atentos. Hay dos francotiradores en la azotea norte y un guardia junto a la puerta trasera. Cuando corte la energía, lanzad humo y entrad por el flanco izquierdo. No disparéis hasta mi señal.",
  },
  {
    id: "seoul-cyber",
    title: "Underground Courier Deal",
    genre: "Narrative Sci-Fi",
    sourceLanguage: "ko-KR",
    sourceLanguageLabel: "Korean",
    speaker: "Broker Min",
    voice: "Aoede",
    style: "Low-voiced, sharp street informant giving a quick warning",
    durationHint: "0:10",
    text: "시간이 없어요. 보안 드론이 삼 분 안에 이 골목을 지나갑니다. 암호키를 챙겼다면 동쪽 지하철 환기구로 빠져나가세요. 뒤도 돌아보지 말고, 연락은 위성 채널로만 합니다.",
  },
];

const demoAudioCache = new Map<string, { audioBase64: string; mimeType: string }>();

const FALLBACK_VOICES = [
  { id: "Puck", display_name: "Puck", gender: "male", description: "Upbeat, energetic mid-range voice" },
  { id: "Charon", display_name: "Charon", gender: "male", description: "Deep, grounded narrative voice" },
  { id: "Kore", display_name: "Kore", gender: "female", description: "Clear, balanced broadcast voice" },
  { id: "Fenrir", display_name: "Fenrir", gender: "male", description: "Crisp, urgent command tone" },
  { id: "Zephyr", display_name: "Zephyr", gender: "female", description: "Warm, natural conversational tone" },
  { id: "Aoede", display_name: "Aoede", gender: "female", description: "Smooth, expressive character voice" },
  { id: "Orus", display_name: "Orus", gender: "male", description: "Calm, composed steady tone" },
  { id: "Leda", display_name: "Leda", gender: "female", description: "Bright, crisp youthful tone" },
];

async function startServer() {
  const app = express();
  app.use(express.json({ limit: "30mb" }));

  // Health check
  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, hasApiKey: Boolean(process.env.GEMINI_API_KEY) });
  });

  // List demo scenes
  app.get("/api/demo-scenes", (_req, res) => {
    res.json({
      scenes: DEMO_SCENES.map((s) => ({
        id: s.id,
        title: s.title,
        genre: s.genre,
        sourceLanguage: s.sourceLanguage,
        sourceLanguageLabel: s.sourceLanguageLabel,
        speaker: s.speaker,
        durationHint: s.durationHint,
        text: s.text,
      })),
    });
  });

  // Synthesize or return cached audio for a demo scene
  app.post("/api/demo-scene", async (req, res) => {
    try {
      const { sceneId } = req.body ?? {};
      const scene = DEMO_SCENES.find((s) => s.id === sceneId);
      if (!scene) {
        res.status(404).json({ error: "Demo scene not found." });
        return;
      }

      const cached = demoAudioCache.get(scene.id);
      if (cached) {
        res.json({
          sceneId: scene.id,
          title: scene.title,
          sourceLanguage: scene.sourceLanguage,
          sourceLanguageLabel: scene.sourceLanguageLabel,
          speaker: scene.speaker,
          text: scene.text,
          audioBase64: cached.audioBase64,
          mimeType: cached.mimeType,
        });
        return;
      }

      const interaction = await audioAi.interactions.create({
        model: "gemini-3.8-flash-lite-tts",
        input: [
          {
            type: "text",
            text: scene.text,
            annotations: [
              {
                type: "speech_metadata",
                style: scene.style,
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [
            {
              language: scene.sourceLanguage,
              voice: scene.voice,
            },
          ],
        },
        store: false,
      });

      const audio = interaction.output_audio;
      if (!audio?.data) {
        res.status(502).json({ error: "No audio returned by speech synthesizer." });
        return;
      }

      const mimeType = audio.mime_type || "audio/wav";
      demoAudioCache.set(scene.id, { audioBase64: audio.data, mimeType });

      res.json({
        sceneId: scene.id,
        title: scene.title,
        sourceLanguage: scene.sourceLanguage,
        sourceLanguageLabel: scene.sourceLanguageLabel,
        speaker: scene.speaker,
        text: scene.text,
        audioBase64: audio.data,
        mimeType,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // List available preset voices
  app.get("/api/voices", async (_req, res) => {
    try {
      const result = await liveAi.voices.list({
        type: ["prebuilt"],
        page_size: 24,
      });
      const voices = (result.voices ?? []).map((v) => ({
        id: v.id,
        display_name: v.display_name || v.id,
        gender: v.gender || "",
        description: v.description || "",
      }));
      if (voices.length > 0) {
        res.json({ voices });
        return;
      }
      res.json({ voices: FALLBACK_VOICES });
    } catch {
      res.json({ voices: FALLBACK_VOICES });
    }
  });

  // Clip Dubber: Transcribe -> Translate (with glossary) -> TTS WAV Dub
  app.post("/api/dub-clip", async (req, res) => {
    try {
      const {
        audioBase64,
        mimeType,
        targetLanguageCode,
        targetLanguageName,
        voiceName,
        style,
        glossary,
      } = (req.body ?? {}) as {
        audioBase64?: string;
        mimeType?: string;
        targetLanguageCode?: string;
        targetLanguageName?: string;
        voiceName?: string;
        style?: string;
        glossary?: GlossaryEntry[];
      };

      if (!audioBase64 || typeof audioBase64 !== "string") {
        res.status(400).json({ error: "Missing audio data." });
        return;
      }
      if (!targetLanguageCode || !targetLanguageName) {
        res.status(400).json({ error: "Missing target language." });
        return;
      }

      // 1. Transcribe source game audio
      const transcriptionInteraction = await audioAi.interactions.create({
        model: "gemini-3.5-transcribe",
        input: [
          {
            type: "audio",
            data: audioBase64,
            mime_type: mimeType || "audio/wav",
          },
          {
            type: "text",
            text: "Transcribe the spoken game dialogue accurately in its original language. Return only the spoken words without timestamps or labels.",
          },
        ],
        store: false,
      });

      const sourceTranscript = transcriptionInteraction.output_text?.trim() || "";
      if (!sourceTranscript) {
        res.status(422).json({
          error: "Could not detect clear spoken dialogue in this audio clip.",
        });
        return;
      }

      // 2. Translate dialogue into target language respecting game glossary
      const glossaryBlock = buildGlossaryInstruction(glossary);
      const translationInteraction = await ai.interactions.create({
        model: "gemini-helium",
        system_instruction: [
          `You are a game localization director translating spoken in-game dialogue into natural, punchy ${targetLanguageName} (${targetLanguageCode}) suitable for voice dubbing.`,
          "Match the urgency, emotion, and approximate spoken length of the original line so the dub feels natural.",
          "Output only the translated spoken line with no quotes, explanations, or notes.",
          glossaryBlock || "",
        ]
          .filter(Boolean)
          .join("\n\n"),
        input: sourceTranscript,
        generation_config: {
          thinking_level: "low",
        },
        store: false,
      });

      const translatedText = translationInteraction.output_text?.trim() || "";
      if (!translatedText) {
        res.status(502).json({ error: "Translation returned empty output." });
        return;
      }

      // 3. Synthesize dubbed speech (24kHz WAV)
      const selectedVoice =
        voiceName && voiceName !== "mirror" ? voiceName : "Kore";
      const ttsInteraction = await audioAi.interactions.create({
        model: "gemini-3.8-flash-lite-tts",
        input: [
          {
            type: "text",
            text: translatedText,
            annotations: [
              {
                type: "speech_metadata",
                style:
                  style?.trim() ||
                  "Natural, expressive video game character voice actor delivering in-game dialogue",
              },
            ],
          },
        ],
        response_format: { type: "audio" },
        generation_config: {
          speech_config: [
            {
              language: targetLanguageCode,
              voice: selectedVoice,
            },
          ],
        },
        store: false,
      });

      const outputAudio = ttsInteraction.output_audio;
      if (!outputAudio?.data) {
        res.status(502).json({ error: "Voice synthesis returned no audio." });
        return;
      }

      res.json({
        sourceTranscript,
        translatedText,
        audioBase64: outputAudio.data,
        mimeType: outputAudio.mime_type || "audio/wav",
        voiceUsed: selectedVoice,
      });
    } catch (err) {
      const formatted = formatGeminiError(err);
      res.status(formatted.status).json({ error: formatted.message });
    }
  });

  // Create HTTP server so Express and WebSocket share port 3000
  const server = http.createServer(app);

  // Real-time game audio translation WebSocket bridge
  const wss = new WebSocketServer({ server, path: "/ws/translate" });

  wss.on("connection", (clientWs: WebSocket) => {
    let liveSession: Awaited<ReturnType<typeof liveAi.live.connect>> | null = null;
    let isClosing = false;
    let activeSessionId = 0;

    const sendJson = (payload: Record<string, unknown>) => {
      if (clientWs.readyState === WebSocket.OPEN) {
        clientWs.send(JSON.stringify(payload));
      }
    };

    const closeLiveSession = () => {
      activeSessionId += 1;
      if (liveSession) {
        try {
          liveSession.close();
        } catch {
          // Ignore close errors
        }
        liveSession = null;
      }
    };

    clientWs.on("message", async (rawData) => {
      let msg: {
        type?: string;
        ts?: number;
        targetLanguageCode?: string;
        voiceName?: string;
        echoTargetLanguage?: boolean;
        glossary?: GlossaryEntry[];
        data?: string;
      };
      try {
        msg = JSON.parse(rawData.toString());
      } catch {
        return;
      }

      if (msg.type === "ping" && typeof msg.ts === "number") {
        sendJson({ type: "pong", ts: msg.ts });
        return;
      }

      if (msg.type === "stop") {
        closeLiveSession();
        sendJson({ type: "status", status: "stopped" });
        return;
      }

      if (msg.type === "start") {
        closeLiveSession();
        const mySessionId = activeSessionId;
        let sentLiveStatus = false;

        const targetLanguageCode = (msg.targetLanguageCode || "es").trim();
        const voiceName = (msg.voiceName || "mirror").trim();
        const systemInstruction = buildGlossaryInstruction(msg.glossary);

        sendJson({ type: "status", status: "connecting" });

        try {
          const config: Record<string, unknown> = {
            responseModalities: [Modality.AUDIO],
            inputAudioTranscription: {},
            outputAudioTranscription: {},
            translationConfig: {
              targetLanguageCode,
              echoTargetLanguage: Boolean(msg.echoTargetLanguage),
            },
          };

          // Omit speechConfig when mirroring each speaker's voice
          if (voiceName && voiceName !== "mirror") {
            config.speechConfig = {
              voiceConfig: {
                prebuiltVoiceConfig: { voiceName },
              },
            };
          }

          if (systemInstruction) {
            config.systemInstruction = systemInstruction;
          }

          const session = await liveAi.live.connect({
            model: "gemini-4-live-translate",
            config,
            callbacks: {
              onopen: () => {
                if (!isClosing && mySessionId === activeSessionId && !sentLiveStatus) {
                  sentLiveStatus = true;
                  sendJson({ type: "status", status: "live", targetLanguageCode });
                }
              },
              onmessage: (message: LiveServerMessage) => {
                if (isClosing || mySessionId !== activeSessionId) return;
                const content = message.serverContent;

                if (content?.interimInputTranscription?.text) {
                  sendJson({
                    type: "interim_input",
                    text: content.interimInputTranscription.text,
                  });
                }
                if (content?.inputTranscription?.text) {
                  sendJson({
                    type: "input_transcript",
                    text: content.inputTranscription.text,
                  });
                }
                if (content?.outputTranscription?.text) {
                  sendJson({
                    type: "output_transcript",
                    text: content.outputTranscription.text,
                  });
                }
                for (const part of content?.modelTurn?.parts ?? []) {
                  if (part.inlineData?.data) {
                    sendJson({
                      type: "audio",
                      data: part.inlineData.data,
                    });
                  }
                }
                if (content?.interrupted) {
                  sendJson({ type: "interrupted" });
                }
                if (content?.turnComplete) {
                  sendJson({ type: "turn_complete" });
                }
              },
              onerror: (event: ErrorEvent) => {
                if (!isClosing && mySessionId === activeSessionId) {
                  const formatted = formatGeminiError(
                    event?.error || event?.message || "Live translation stream error."
                  );
                  sendJson({ type: "error", message: formatted.message });
                }
              },
              onclose: (event: CloseEvent) => {
                if (!isClosing && mySessionId === activeSessionId) {
                  liveSession = null;
                  sendJson({
                    type: "status",
                    status: "closed",
                    reason: event?.reason || "",
                  });
                }
              },
            },
          });

          if (isClosing || mySessionId !== activeSessionId) {
            try {
              session.close();
            } catch {
              // ignore
            }
            return;
          }
          liveSession = session;
          if (!sentLiveStatus) {
            sentLiveStatus = true;
            sendJson({ type: "status", status: "live", targetLanguageCode });
          }
        } catch (err) {
          if (mySessionId === activeSessionId) {
            const formatted = formatGeminiError(err);
            sendJson({ type: "error", message: formatted.message });
            sendJson({ type: "status", status: "error" });
          }
        }
        return;
      }

      if (msg.type === "audio" && msg.data && liveSession) {
        try {
          liveSession.sendRealtimeInput({
            audio: {
              data: msg.data,
              mimeType: "audio/pcm;rate=16000",
            },
          });
        } catch (err) {
          const formatted = formatGeminiError(err);
          sendJson({ type: "error", message: formatted.message });
        }
      }
    });

    clientWs.on("close", () => {
      isClosing = true;
      closeLiveSession();
    });

    clientWs.on("error", () => {
      isClosing = true;
      closeLiveSession();
    });
  });

  // Mount Vite dev server in development or serve built dist/ in production
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), "dist");
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get("*", (_req, res) => {
        res.sendFile(path.join(distDir, "index.html"));
      });
    }
  }

  server.listen(PORT, "0.0.0.0", () => {
    console.log(`DubLink server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error("Failed to start server:", err);
  process.exit(1);
});
