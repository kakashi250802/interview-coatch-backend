// Speech-to-text for answers: OpenRouter's /audio/transcriptions (default model Whisper Large V3 Turbo, about
// $0.0002 per minute, 99+ languages, word timestamps). The phone also transcribes on device; this text is the
// accurate one used for scoring, the phone's keeps filler words and gives per-word confidence.
import { config } from './config.mjs';

export const sttReady = () => Boolean(config.openrouterKey);

const FORMATS = new Set(['m4a', 'mp3', 'wav', 'aac', 'mp4', 'ogg', 'webm', 'flac']);

/** Checks the request body; returns { audio, format, language, prompt } or { error }. */
export function parseTranscribe(body) {
  const audio = typeof body?.audio === 'string' ? body.audio.replace(/\s+/g, '') : '';
  if (!audio || !/^[A-Za-z0-9+/]+={0,2}$/.test(audio)) return { error: 'bad_audio' };
  const format = FORMATS.has(body.format) ? body.format : 'm4a';
  // ISO-639-1 for the provider: "zh-Hans" → "zh", "pt-BR" → "pt".
  const language = typeof body.language === 'string' && /^[a-z]{2,3}(-[A-Za-z0-9]+)*$/.test(body.language) ? body.language.split('-')[0] : undefined;
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim().slice(0, 400) : undefined;
  return { audio, format, language, prompt: prompt || undefined };
}

/** Provider response → { text, words: [{w, start, end}], duration }. */
export function mapTranscript(data) {
  const words = (Array.isArray(data?.words) ? data.words : [])
    .map((w) => ({ w: String(w.word ?? w.text ?? '').trim(), start: Number(w.start), end: Number(w.end) }))
    .filter((w) => w.w && Number.isFinite(w.start) && Number.isFinite(w.end));
  const duration = Number.isFinite(Number(data?.duration)) ? Number(data.duration) : (words.at(-1)?.end ?? 0);
  return { text: String(data?.text ?? '').trim(), words, duration };
}

export async function transcribe({ audio, format, language, prompt }, { fetchImpl = fetch } = {}) {
  const r = await fetchImpl(config.sttUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.openrouterKey}` },
    signal: AbortSignal.timeout(60_000),
    body: JSON.stringify({
      model: config.sttModel,
      input_audio: { data: audio, format },
      response_format: 'verbose_json',
      timestamp_granularities: ['word'],
      ...(language ? { language } : {}),
      ...(prompt ? { prompt } : {}),
      // Answers are personal: never route to providers that keep data for training.
      provider: { data_collection: 'deny' },
    }),
  });
  if (!r.ok) throw Object.assign(new Error(`stt ${r.status}: ${(await r.text()).slice(0, 200)}`), { status: 502 });
  return mapTranscript(await r.json());
}
