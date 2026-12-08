// All configuration comes from the environment (see .env.example). Nothing secret lives in the repo.
export const config = {
  port: Number(process.env.PORT ?? 8797),
  supabase: process.env.SUPABASE_URL,                 // internal gateway, e.g. http://127.0.0.1:18100
  anon: process.env.SUPABASE_ANON_KEY,
  service: process.env.SUPABASE_SERVICE_ROLE_KEY,
  llmUrl: process.env.LLM_BASE_URL ?? 'https://api.xah.io/v1/chat/completions',
  llmKey: process.env.LLM_API_KEY,                    // CKEY key for this project
  model: process.env.LLM_MODEL ?? 'deepseek-v4.1-flash',
  userDailyCap: Number(process.env.MAX_AI_REQUESTS_PER_USER_DAY ?? 60),
  globalDailyCap: Number(process.env.MAX_AI_REQUESTS_PER_DAY ?? 5000),
  // USD per 1M tokens, for the cost log.
  priceIn: Number(process.env.LLM_PRICE_INPUT_PER_M ?? 0.3),
  priceOut: Number(process.env.LLM_PRICE_OUTPUT_PER_M ?? 1.2),
  // Answer recordings older than this many days are deleted by cleanup.mjs (privacy policy: 30).
  recordingDays: Number(process.env.RECORDING_DAYS ?? 30),
};
