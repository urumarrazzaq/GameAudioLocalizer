import { Mp3Encoder } from "@breezystack/lamejs";

export type ExportAudioFormat = "wav" | "mp3";

export interface RecordedSessionAudio {
  chunks: Float32Array[];
  sampleRate: number;
  durationSec: number;
  totalSamples: number;
}

function mergeFloat32Chunks(chunks: Float32Array[], totalSamples: number): Float32Array {
  const merged = new Float32Array(totalSamples);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.length;
  }
  return merged;
}

function floatToInt16(samples: Float32Array): Int16Array {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    out[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return out;
}

function writeAscii(view: DataView, offset: number, str: string) {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

export function encodeWav(recording: RecordedSessionAudio): Blob {
  const samples = mergeFloat32Chunks(recording.chunks, recording.totalSamples);
  const pcm16 = floatToInt16(samples);
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (recording.sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = pcm16.byteLength;

  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, "RIFF");
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, "WAVE");
  writeAscii(view, 12, "fmt ");
  view.setUint32(16, 16, true); // PCM chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, recording.sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, "data");
  view.setUint32(40, dataSize, true);

  const pcmBytes = new Uint8Array(pcm16.buffer, pcm16.byteOffset, pcm16.byteLength);
  new Uint8Array(buffer, 44).set(pcmBytes);

  return new Blob([buffer], { type: "audio/wav" });
}

export async function encodeMp3(
  recording: RecordedSessionAudio,
  kbps = 128
): Promise<Blob> {
  const samples = mergeFloat32Chunks(recording.chunks, recording.totalSamples);
  const pcm16 = floatToInt16(samples);
  const encoder = new Mp3Encoder(1, recording.sampleRate, kbps);
  const frameSize = 1152;
  const mp3Parts: Uint8Array<ArrayBuffer>[] = [];

  for (let i = 0; i < pcm16.length; i += frameSize) {
    const slice = pcm16.subarray(i, Math.min(i + frameSize, pcm16.length));
    const encoded = encoder.encodeBuffer(slice);
    if (encoded.length > 0) {
      mp3Parts.push(new Uint8Array(encoded));
    }
    // Yield briefly on long recordings so UI stays responsive
    if (i > 0 && i % (frameSize * 64) === 0) {
      await new Promise((resolve) => window.setTimeout(resolve, 0));
    }
  }

  const flushed = encoder.flush();
  if (flushed.length > 0) {
    mp3Parts.push(new Uint8Array(flushed));
  }

  return new Blob(mp3Parts, { type: "audio/mpeg" });
}

export function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}

export function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
