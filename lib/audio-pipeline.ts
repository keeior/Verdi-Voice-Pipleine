export const DEFAULT_PIPELINE_URL =
  'https://justice-keeper24--shona-unified-voice-pipeline-fastapi-app.us-east.modal.run';

export interface VoiceProfile {
  id: string;
  label: string;
  timbre: string;
  role: string;
}

export const VOICE_PROFILES: VoiceProfile[] = [
  { id: 'visionary', label: 'Visionary', timbre: 'Warm & Authoritative', role: 'Lead Agronomist' },
  { id: 'tatenda', label: 'Tatenda', timbre: 'Grounded & Clear', role: 'Soil & Crop Advisor' },
  { id: 'bella', label: 'Bella', timbre: 'Crisp & Articulate', role: 'Extension Specialist' },
  { id: 'ivvan', label: 'Ivvan', timbre: 'Deep & Steady', role: 'Irrigation Engineer' },
  { id: 'jessica', label: 'Jessica', timbre: 'Natural & Expressive', role: 'Market Intelligence' },
  { id: 'laura', label: 'Laura', timbre: 'Calm & Measured', role: 'Weather Forecaster' },
  { id: 'sarah', label: 'Sarah', timbre: 'Bright & Direct', role: 'Livestock Consultant' },
];

export interface AgriPromptPreset {
  id: string;
  category: string;
  title: string;
  shonaPrompt: string;
  englishMeaning: string;
}

export const AGRI_PROMPT_PRESETS: AgriPromptPreset[] = [
  {
    id: 'maize-planting',
    category: 'Crop Calendar',
    title: 'Maize Planting & Rainfall Readiness',
    shonaPrompt: 'Chibage chinodyarwa rinhi muZimbabwe kana mvura ichinaya, uye ivhu rinogadzirirwa sei?',
    englishMeaning: 'When is maize planted in Zimbabwe during the rainy season, and how should soil be prepared?',
  },
  {
    id: 'soil-moisture',
    category: 'Soil Conservation',
    title: 'Pfumvudza & Moisture Retention',
    shonaPrompt: 'Ndingachengetedza sei hunyoro muvhu remunda wangu pachishandiswa nzira yePfumvudza?',
    englishMeaning: 'How can I conserve soil moisture in my field using Pfumvudza conservation methods?',
  },
  {
    id: 'pest-defense',
    category: 'Crop Protection',
    title: 'Fall Armyworm Field Defense',
    shonaPrompt: 'Ndeapi matanho ekudzivirira makonye echibage pamunda pasina kuparadza ivhu?',
    englishMeaning: 'What are the best steps to protect maize fields against fall armyworm sustainably?',
  },
  {
    id: 'tobacco-curing',
    category: 'Cash Crops',
    title: 'Horticulture & Post-Harvest Quality',
    shonaPrompt: 'Murimi angachengetedza sei goho rake remuriwo nembeu kuti zvisaparare mushureava?',
    englishMeaning: 'How can a farmer preserve vegetable harvest and seed quality after harvesting?',
  },
  {
    id: 'eco-agritourism',
    category: 'Rural Economy',
    title: 'Eastern Highlands Agro-Tourism',
    shonaPrompt: 'Ndedzipi nzvimbo dzekurima tii nekofi kuEastern Highlands dzinoshanyirwa muZimbabwe?',
    englishMeaning: 'Which tea and coffee estates in the Eastern Highlands are key agro-tourism destinations in Zimbabwe?',
  },
];

/**
 * Real-time gapless PCM16 Web Audio API Stream Player.
 * Decodes base64 Int16 little-endian PCM chunks emitted by F5-TTS over SSE
 * and schedules them sequentially on an AudioContext timeline.
 */
export class PCMStreamPlayer {
  private ctx: AudioContext | null = null;
  private analyser: AnalyserNode | null = null;
  private nextStartTime = 0;
  private activeSources: Set<AudioBufferSourceNode> = new Set();
  private recordedChunks: Float32Array[] = [];
  private currentSampleRate = 24000;
  private onStateChange?: (isPlaying: boolean) => void;

  constructor(onStateChange?: (isPlaying: boolean) => void) {
    this.onStateChange = onStateChange;
  }

  private ensureContext(sampleRate = 24000): AudioContext {
    if (!this.ctx || this.ctx.state === 'closed') {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate });
      this.analyser = this.ctx.createAnalyser();
      this.analyser.fftSize = 128;
      this.analyser.smoothingTimeConstant = 0.78;
      this.analyser.connect(this.ctx.destination);
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume();
    }
    return this.ctx;
  }

  public startNewSession() {
    this.stop();
    this.recordedChunks = [];
  }

  public enqueueBase64PCM(base64Data: string, sampleRate = 24000) {
    if (!base64Data) return;
    this.currentSampleRate = sampleRate;
    const ctx = this.ensureContext(sampleRate);

    const binaryString = window.atob(base64Data);
    const byteLength = binaryString.length;
    const bytes = new Uint8Array(byteLength);
    for (let i = 0; i < byteLength; i++) {
      bytes[i] = binaryString.charCodeAt(i);
    }

    const sampleCount = Math.floor(byteLength / 2);
    if (sampleCount === 0) return;

    const int16 = new Int16Array(bytes.buffer, 0, sampleCount);
    const float32 = new Float32Array(sampleCount);
    for (let i = 0; i < sampleCount; i++) {
      float32[i] = int16[i] / 32768.0;
    }

    this.recordedChunks.push(float32);

    const audioBuffer = ctx.createBuffer(1, sampleCount, sampleRate);
    audioBuffer.getChannelData(0).set(float32);

    const source = ctx.createBufferSource();
    source.buffer = audioBuffer;
    if (this.analyser) {
      source.connect(this.analyser);
    } else {
      source.connect(ctx.destination);
    }

    const now = ctx.currentTime;
    if (this.nextStartTime < now + 0.01) {
      // 90ms initial lookahead buffer prevents sub-chunk underrun / choppiness over network SSE
      this.nextStartTime = now + 0.09;
    }

    const wasEmpty = this.activeSources.size === 0;
    source.start(this.nextStartTime);
    this.nextStartTime += audioBuffer.duration;

    this.activeSources.add(source);
    if (wasEmpty) {
      this.onStateChange?.(true);
    }

    source.onended = () => {
      this.activeSources.delete(source);
      if (this.activeSources.size === 0) {
        this.onStateChange?.(false);
      }
    };
  }

  public stop() {
    this.activeSources.forEach((src) => {
      try {
        src.stop();
        src.disconnect();
      } catch {
        // ignore already stopped
      }
    });
    this.activeSources.clear();
    this.nextStartTime = 0;
    this.onStateChange?.(false);
  }

  public isCurrentlyPlaying(): boolean {
    if (this.activeSources.size > 0) return true;
    if (this.ctx && this.nextStartTime > this.ctx.currentTime + 0.05) return true;
    return false;
  }

  public getFrequencyBars(barCount = 28): number[] {
    if (!this.analyser || this.activeSources.size === 0) {
      return new Array(barCount).fill(6);
    }
    const data = new Uint8Array(this.analyser.frequencyBinCount);
    this.analyser.getByteFrequencyData(data);
    const bars: number[] = [];
    const step = Math.max(1, Math.floor(data.length / barCount));
    for (let i = 0; i < barCount; i++) {
      const val = data[Math.min(i * step, data.length - 1)] || 0;
      bars.push(Math.max(6, Math.round((val / 255) * 100)));
    }
    return bars;
  }

  /**
   * Exports all accumulated PCM chunks from the current utterance as a playable WAV Blob URL
   * so the user can replay or download any response turn.
   */
  public exportAccumulatedWavUrl(): string | null {
    if (this.recordedChunks.length === 0) return null;
    const totalSamples = this.recordedChunks.reduce((acc, c) => acc + c.length, 0);
    if (totalSamples === 0) return null;

    const merged = new Float32Array(totalSamples);
    let offset = 0;
    for (const chunk of this.recordedChunks) {
      merged.set(chunk, offset);
      offset += chunk.length;
    }

    const wavBuffer = encodeFloat32ToWav(merged, this.currentSampleRate);
    const blob = new Blob([wavBuffer], { type: 'audio/wav' });
    return URL.createObjectURL(blob);
  }
}

/**
 * Encodes a mono Float32Array audio buffer into a standard 16-bit PCM RIFF WAVE ArrayBuffer.
 * Essential for compatibility with Python `soundfile.read()` on the Modal Whisper STT endpoint.
 */
export function encodeFloat32ToWav(samples: Float32Array, sampleRate: number): ArrayBuffer {
  const numChannels = 1;
  const bitsPerSample = 16;
  const byteRate = (sampleRate * numChannels * bitsPerSample) / 8;
  const blockAlign = (numChannels * bitsPerSample) / 8;
  const dataSize = samples.length * 2;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // Subchunk1Size (16 for PCM)
  view.setUint16(20, 1, true); // AudioFormat (1 = PCM)
  view.setUint16(22, numChannels, true);
  view.setUint32(24, sampleRate, true);
  view.setUint32(28, byteRate, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, bitsPerSample, true);
  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++, offset += 2) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    view.setInt16(offset, clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff, true);
  }

  return buffer;
}

function writeAscii(view: DataView, offset: number, text: string) {
  for (let i = 0; i < text.length; i++) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

/**
 * Converts any recorded browser audio Blob (e.g. audio/webm or audio/mp4) or uploaded audio file
 * into a 16kHz Mono 16-bit PCM WAV Blob ready for `soundfile.read()` in the Modal Whisper container.
 */
export async function convertAudioBlobTo16kWav(inputBlob: Blob): Promise<Blob> {
  const arrayBuffer = await inputBlob.arrayBuffer();
  const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const decodeCtx = new AudioCtx();
  try {
    const decoded = await decodeCtx.decodeAudioData(arrayBuffer);
    const targetSampleRate = 16000;
    const targetLength = Math.max(1, Math.ceil(decoded.duration * targetSampleRate));
    const offlineCtx = new OfflineAudioContext(1, targetLength, targetSampleRate);

    const source = offlineCtx.createBufferSource();
    source.buffer = decoded;
    source.connect(offlineCtx.destination);
    source.start(0);

    const rendered = await offlineCtx.startRendering();
    const monoData = rendered.getChannelData(0);
    const wavArrayBuffer = encodeFloat32ToWav(monoData, targetSampleRate);
    return new Blob([wavArrayBuffer], { type: 'audio/wav' });
  } finally {
    await decodeCtx.close().catch(() => {});
  }
}

/**
 * Parses an incoming Server-Sent Events (SSE) stream from `fetch` response body
 * and invokes `onEvent` for each parsed JSON payload.
 */
export async function consumeSSEStream(
  response: Response,
  onEvent: (event: Record<string, unknown>) => void,
  signal?: AbortSignal
): Promise<void> {
  if (!response.body) {
    throw new Error('Streaming response body is unavailable.');
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8');
  let buffer = '';

  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel();
        break;
      }
      const { value, done } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';

      for (const rawLine of lines) {
        const line = rawLine.trim();
        if (!line.startsWith('data:')) continue;
        const jsonStr = line.slice(5).trim();
        if (!jsonStr) continue;
        try {
          const parsed = JSON.parse(jsonStr);
          onEvent(parsed);
        } catch {
          // ignore partial or malformed line
        }
      }
    }

    if (buffer.trim().startsWith('data:')) {
      const jsonStr = buffer.trim().slice(5).trim();
      if (jsonStr) {
        try {
          onEvent(JSON.parse(jsonStr));
        } catch {
          // ignore
        }
      }
    }
  } finally {
    reader.releaseLock();
  }
}
