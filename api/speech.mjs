// Alex's voice: text-to-speech through the CKEY gateway, stored once per line and voice.
//
// - Every line Alex says is kept in the private Storage bucket `speech` (speech/<voice>/<hash>.mp3), so a line is
//   paid for once: replays, reopened rooms and other people with the same line get the stored file for free.
// - Live lines (a follow-up written during the call) use TTS_MODEL, the fast provider, with one retry.
// - When a plan is ready its questions and follow-ups are read ahead in batches (TTS_BATCH_MODEL, priced per
//   request and slower but steadier): up to 8 lines joined by a `[long pause]` tag in one request, then cut back into lines
//   at the longest silences. A batch that doesn't cut cleanly falls back to one request per line.
// Cutting needs ffmpeg on the server.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { config } from './config.mjs';

export const BUCKET = 'speech';
// An ElevenLabs audio tag: about 1.5–2 s of silence, far longer than pauses inside a sentence (~0.3–0.6 s).
const SEPARATOR = '\n\n[long pause]\n\n';
const FRAME = 0.02;            // seconds per loudness frame
const SILENCE = 200;           // RMS (16-bit) under this counts as silence
const MIN_GAP = 0.3;           // a separator pause is at least this long (usually 1.5 s or more)
const PAD = 0.12;              // silence kept at each end of a cut line

/** Text as it is spoken and stored: trimmed, inner whitespace collapsed. */
export const normalize = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();

/** Storage path of a line in a voice. */
export function pathFor(text, voice) {
  const hash = createHash('sha256').update(`${voice}\n${normalize(text)}`).digest('hex').slice(0, 40);
  return `${voice.replace(/[^\w-]/g, '_')}/${hash}.mp3`;
}

/** Lines → batches of at most `maxChars` (with separators) and `maxLines`; a line longer than that goes alone. */
export function groupBatches(lines, { maxChars = 900, maxLines = 8 } = {}) {
  const batches = [];
  let current = [];
  let size = 0;
  for (const line of lines) {
    const add = line.length + (current.length ? SEPARATOR.length : 0);
    if (current.length && (size + add > maxChars || current.length >= maxLines)) { batches.push(current); current = []; size = 0; }
    current.push(line);
    size += line.length + (current.length > 1 ? SEPARATOR.length : 0);
  }
  if (current.length) batches.push(current);
  return batches;
}

/** Loudness per FRAME from 16 kHz mono 16-bit PCM. */
export function loudness(pcm, rate = 16_000) {
  const samples = new Int16Array(pcm.buffer, pcm.byteOffset, Math.floor(pcm.byteLength / 2));
  const n = Math.round(FRAME * rate);
  const out = [];
  for (let i = 0; i + n <= samples.length; i += n) {
    let sum = 0;
    for (let j = i; j < i + n; j++) sum += samples[j] * samples[j];
    out.push(Math.sqrt(sum / n));
  }
  return out;
}

/**
 * Where to cut a batch of `lines` read with long pauses between them. Takes the `lines.length - 1` longest silent
 * runs and checks every piece is about as long as its text suggests. Returns [{start, end}] in seconds, or null.
 */
export function findCuts(frames, lines) {
  const total = frames.length * FRAME;
  if (lines.length === 1) return [{ start: 0, end: total }];
  const gaps = [];
  let from = -1;
  frames.forEach((v, i) => {
    if (v < SILENCE) { if (from < 0) from = i; }
    else if (from >= 0) { gaps.push({ start: from * FRAME, end: i * FRAME }); from = -1; }
  });
  // Silence at the very start or end is not a separator.
  const inner = gaps.filter((g) => g.start > 0.2 && g.end < total - 0.2 && g.end - g.start >= MIN_GAP);
  if (inner.length < lines.length - 1) return null;
  const chosen = [...inner].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, lines.length - 1)
    .sort((a, b) => a.start - b.start);
  // The weakest chosen gap must clearly stand out from the gaps left over (pauses inside a sentence).
  const shortest = Math.min(...chosen.map((g) => g.end - g.start));
  const rest = inner.filter((g) => !chosen.includes(g)).map((g) => g.end - g.start);
  if (rest.length && Math.max(...rest) > shortest * 0.85) return null;
  const pieces = [];
  let start = 0;
  for (const g of chosen) { pieces.push({ start, end: g.start }); start = g.end; }
  pieces.push({ start, end: total });
  // Each piece's length should roughly follow its share of the text (speech pace varies, so be generous).
  const spoken = pieces.reduce((s, p) => s + (p.end - p.start), 0);
  const chars = lines.reduce((s, l) => s + l.length, 0);
  const ok = pieces.every((p, i) => {
    const expected = spoken * (lines[i].length / chars);
    const actual = p.end - p.start;
    return actual > 0.3 && actual > expected * 0.4 && actual < expected * 2.5 + 0.6;
  });
  if (!ok) return null;
  return pieces.map((p, i) => ({
    start: Math.max(0, p.start - (i ? PAD : 0)),
    end: Math.min(total, p.end + (i < pieces.length - 1 ? PAD : 0)),
  }));
}

function ffmpeg(args, input) {
  return new Promise((resolve, reject) => {
    const child = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
    const out = []; let err = '';
    child.stdout.on('data', (d) => out.push(d));
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', reject);
    child.stdin.on('error', () => {});   // ffmpeg stops reading once it has the part it needs
    child.on('close', (code) => (code === 0 ? resolve(Buffer.concat(out)) : reject(new Error(`ffmpeg ${code}: ${err.slice(0, 200)}`))));
    child.stdin.end(input);
  });
}

const decode = (mp3) => ffmpeg(['-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], mp3);
const cut = (mp3, { start, end }) => ffmpeg(['-i', 'pipe:0', '-ss', start.toFixed(3), '-to', end.toFixed(3),
  '-ac', '1', '-ar', '44100', '-c:a', 'libmp3lame', '-b:a', '96k', '-f', 'mp3', 'pipe:1'], mp3);

/** Splits one batch recording into its lines; null when it can't be cut cleanly. */
export async function splitBatch(mp3, lines) {
  const cuts = findCuts(loudness(await decode(mp3)), lines);
  if (!cuts) return null;
  return Promise.all(cuts.map((c) => cut(mp3, c)));
}

/** One TTS request. Throws on failure. */
export async function synthesize(input, { model = config.ttsModel, voice = config.ttsVoice, timeout = 25_000, fetchImpl = fetch } = {}) {
  const r = await fetchImpl(config.ttsUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llmKey}` },
    signal: AbortSignal.timeout(timeout),
    body: JSON.stringify({ model, voice, input, response_format: 'mp3' }),
  });
  if (!r.ok) throw Object.assign(new Error(`tts ${r.status}`), { status: 502 });
  const audio = Buffer.from(await r.arrayBuffer());
  if (audio.length < 1_000) throw Object.assign(new Error('tts empty'), { status: 502 });
  return audio;
}

/** Storage for spoken lines. `service` is server.mjs's Supabase service-role fetch. */
export function speechStore(service) {
  let ready = null;
  const ensureBucket = () => (ready ??= service('/storage/v1/bucket', {
    method: 'POST',
    body: JSON.stringify({ id: BUCKET, name: BUCKET, public: false, file_size_limit: 2_000_000, allowed_mime_types: ['audio/mpeg'] }),
  }).then(() => true, () => { ready = null; return false; }));

  return {
    async get(text, voice = config.ttsVoice) {
      const r = await service(`/storage/v1/object/${BUCKET}/${pathFor(text, voice)}`, { headers: { 'content-type': '' } }).catch(() => null);
      return r?.ok ? Buffer.from(await r.arrayBuffer()) : null;
    },
    async put(text, audio, voice = config.ttsVoice) {
      await ensureBucket();
      const r = await service(`/storage/v1/object/${BUCKET}/${pathFor(text, voice)}`, {
        method: 'POST', headers: { 'content-type': 'audio/mpeg', 'x-upsert': 'true' }, body: audio,
      }).catch(() => null);
      return Boolean(r?.ok);
    },
    async has(text, voice = config.ttsVoice) {
      const r = await service(`/storage/v1/object/info/${BUCKET}/${pathFor(text, voice)}`).catch(() => null);
      return Boolean(r?.ok);
    },
  };
}

/** The lines Alex says in a plan: each question and the follow-up the app asks (the first one). */
export function planLines(content) {
  const lines = [];
  for (const q of content?.questions ?? []) {
    if (q?.text) lines.push(normalize(q.text));
    if (q?.followUps?.[0]) lines.push(normalize(q.followUps[0]));
  }
  return [...new Set(lines)].filter((l) => l && l.length <= 400);
}

/**
 * Reads ahead every line not stored yet. Batches run a few at a time. Returns counts for the log.
 * deps: { store, logCall, userId, synth = synthesize, split = splitBatch }.
 */
export async function prepareLines(lines, { store, logCall, userId, synth = synthesize, split = splitBatch, parallel = 3 }) {
  const stats = { lines: lines.length, cached: 0, batched: 0, single: 0, failed: 0, requests: 0 };
  const missing = [];
  for (const line of lines) (await store.has(line)) ? stats.cached++ : missing.push(line);
  const log = (ok, n) => logCall({ user_id: userId, kind: 'speech_batch', model: config.ttsBatchModel, input_tokens: n, cost_usd: config.ttsPricePerRequest, ok });

  const one = async (line) => {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        stats.requests++;
        const audio = await synth(line, { model: config.ttsModel });
        await store.put(line, audio);
        log(true, line.length);
        stats.single++;
        return;
      } catch { log(false, line.length); }
    }
    stats.failed++;
  };

  const run = async (batch) => {
    if (batch.length === 1) return one(batch[0]);
    try {
      stats.requests++;
      const audio = await synth(batch.join(SEPARATOR), { model: config.ttsBatchModel, timeout: 90_000 });
      log(true, batch.reduce((s, l) => s + l.length, 0));
      const pieces = await split(audio, batch);
      if (pieces) {
        await Promise.all(pieces.map((p, i) => store.put(batch[i], p)));
        stats.batched += batch.length;
        return;
      }
    } catch { /* fall through to one line at a time */ }
    for (const line of batch) await one(line);
  };

  const queue = groupBatches(missing);
  await Promise.all(Array.from({ length: Math.min(parallel, queue.length) }, async () => {
    while (queue.length) await run(queue.shift());
  }));
  return stats;
}
