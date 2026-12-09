// The VPS has no IPv6 route and the AI provider is far away: Node's default "happy eyeballs" gives each address
// only 250 ms, so connections to it time out now and then. Prefer IPv4 and give each attempt longer.
import net from 'node:net';
import dns from 'node:dns';
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamilyAttemptTimeout(2500);

// All configuration comes from the environment (see .env.example). Nothing secret lives in the repo.
export const config = {
  port: Number(process.env.PORT ?? 8797),
  supabase: process.env.SUPABASE_URL,                 // internal gateway, e.g. http://127.0.0.1:18100
  anon: process.env.SUPABASE_ANON_KEY,
  service: process.env.SUPABASE_SERVICE_ROLE_KEY,
  llmUrl: process.env.LLM_BASE_URL ?? 'https://api.xah.io/v1/chat/completions',
  llmKey: process.env.LLM_API_KEY,                    // CKEY key for this project
  model: process.env.LLM_MODEL ?? 'deepseek-v4.1-flash',
  // Text model provider: "ckey" (default) or "anthropic" (Claude API, for development and testing; see llm.mjs).
  provider: process.env.LLM_PROVIDER === 'anthropic' ? 'anthropic' : 'ckey',
  anthropicKey: process.env.ANTHROPIC_API_KEY,
  anthropicModel: process.env.ANTHROPIC_MODEL || 'claude-opus-5-5',
  // Short interactive calls (scoring, follow-ups, description reading): the low-cost model.
  anthropicModelFast: process.env.ANTHROPIC_MODEL_FAST || 'claude-haiku-5-5',
  // Deep-dive questions (built while the learner waits, once a day): good quality at a lower price than the plan model.
  anthropicModelDeep: process.env.ANTHROPIC_MODEL_DEEP || 'claude-sonnet-5-5',
  // Background work (drill banks) through the Message Batches API at half price: "1" to turn on.
  anthropicBatch: process.env.ANTHROPIC_BATCH === '1',
  // Effort for short interactive calls (description reading, scoring, follow-ups) and for plan / drill steps.
  anthropicEffort: process.env.ANTHROPIC_EFFORT || 'low',
  anthropicEffortLong: process.env.ANTHROPIC_EFFORT_LONG || 'medium',
  // USD per 1M tokens for the cost log (Claude Opus 5.5 list prices).
  anthropicPriceIn: Number(process.env.ANTHROPIC_PRICE_INPUT_PER_M ?? 4),
  anthropicPriceOut: Number(process.env.ANTHROPIC_PRICE_OUTPUT_PER_M ?? 20),
  userDailyCap: Number(process.env.MAX_AI_REQUESTS_PER_USER_DAY ?? 60),
  globalDailyCap: Number(process.env.MAX_AI_REQUESTS_PER_DAY ?? 5000),
  // USD per 1M tokens, for the cost log.
  priceIn: Number(process.env.LLM_PRICE_INPUT_PER_M ?? 0.3),
  priceOut: Number(process.env.LLM_PRICE_OUTPUT_PER_M ?? 1.2),
  // Speech-to-text for answers through OpenRouter (stt.mjs). Empty key: the app uses its on-device transcript.
  openrouterKey: process.env.OPENROUTER_API_KEY,
  sttUrl: process.env.STT_URL ?? 'https://openrouter.ai/api/v1/audio/transcriptions',
  sttModel: process.env.STT_MODEL || 'openai/whisper-large-v3-turbo',
  sttPricePerMinute: Number(process.env.STT_PRICE_PER_MINUTE ?? 0.0002),
  // Text-to-speech for Alex's generated lines (OpenAI-compatible /audio/speech on the CKEY gateway).
  // Empty TTS_MODEL turns the endpoint off; the app then uses an on-device voice.
  ttsUrl: process.env.TTS_URL ?? 'https://api.xah.io/v1/audio/speech',
  ttsModel: process.env.TTS_MODEL ?? '',
  ttsVoice: process.env.TTS_VOICE ?? 'nova',
  // Voices the app may ask for (comma-separated); anything else falls back to TTS_VOICE.
  ttsVoices: (process.env.TTS_VOICES ?? '').split(',').map((v) => v.trim()).filter(Boolean),
  // Plan lines are read ahead in batches with this model (priced per request, slower, steadier); empty = TTS_MODEL.
  ttsBatchModel: process.env.TTS_BATCH_MODEL || process.env.TTS_MODEL || '',
  // USD per TTS request, for the cost log (CKEY charges per request, not per character).
  ttsPricePerRequest: Number(process.env.TTS_PRICE_PER_REQUEST ?? 0.005),
  // AI preparation plan (POST /v1/plans): bigger replies and a longer timeout than the short AI calls.
  planMaxTokens: Number(process.env.PLAN_MAX_TOKENS ?? 8000),
  planTimeoutMs: Number(process.env.PLAN_TIMEOUT_MS ?? 90_000),
  maxPlansPerUserDay: Number(process.env.MAX_PLANS_PER_USER_DAY ?? 3),
  // Answer recordings older than this many days are deleted by cleanup.mjs (privacy policy: 30).
  recordingDays: Number(process.env.RECORDING_DAYS ?? 30),
};
