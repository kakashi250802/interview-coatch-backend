// One place for every text-model call, so the provider can be switched with LLM_PROVIDER:
// - "ckey" (default): the CKEY OpenAI-compatible gateway (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL).
// - "anthropic": the Claude API through the official SDK (ANTHROPIC_API_KEY). Two models:
//   short interactive calls (scoring, follow-ups, description reading) use ANTHROPIC_MODEL_FAST (default
//   Claude Haiku 5.5, the low-cost one); plan and drill steps use ANTHROPIC_MODEL (default Claude Opus 5.5).
//   With ANTHROPIC_BATCH=1, background work (drill banks) goes through the Message Batches API at half price.
// chat() returns { text, usage: { prompt_tokens, completion_tokens }, finish: 'stop' | 'length' | 'refusal', model }.
// Text-to-speech (speech.mjs) and speech-to-text (stt.mjs) are separate.
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.mjs';

let claude = null;
const client = () => (claude ??= new Anthropic({ apiKey: config.anthropicKey, maxRetries: 2 }));
const claudeOn = () => config.provider === 'anthropic';

/** Whether the selected provider has what it needs. */
export const aiReady = () => (claudeOn() ? Boolean(config.anthropicKey) : Boolean(config.llmKey));
/** The model a call uses: `long` = plan / drill steps, otherwise short interactive calls. */
export const modelName = (long = false) => (claudeOn() ? (long ? config.anthropicModel : config.anthropicModelFast) : config.model);
/** Whether background work goes through the Batches API. */
export const batching = () => claudeOn() && config.anthropicBatch;

// USD per 1M tokens (input, output), Claude API list prices; Haiku 5.5's rate for prompts up to 100K tokens.
const CLAUDE_PRICES = {
  'claude-haiku-5-5': [0.10, 0.50],
  'claude-sonnet-5-5': [2, 10],
  'claude-opus-5-5': [4, 20],
  'claude-fable-5-2': [8, 40],
};

/** USD cost of a call from its usage. Batch requests cost half. */
export function costOf(usage, { model = modelName(), batch = false } = {}) {
  const [pin, pout] = claudeOn()
    ? (CLAUDE_PRICES[model] ?? [config.anthropicPriceIn, config.anthropicPriceOut])
    : [config.priceIn, config.priceOut];
  const cost = ((usage.prompt_tokens ?? 0) * pin + (usage.completion_tokens ?? 0) * pout) / 1e6;
  return batch ? cost / 2 : cost;
}

/**
 * messages: [{role: 'system'|'user'|'assistant', content: string}] (OpenAI shape; system messages are joined).
 * long: plan / drill steps (bigger model, bigger replies, more thinking, longer timeout).
 */
/** `model` (Claude only) overrides the model `long` picks. */
export async function chat(messages, { maxTokens = 900, temperature = 0.3, timeoutMs = 45_000, long = false, model, fetchImpl = fetch } = {}) {
  return claudeOn()
    ? claudeChat(messages, { long, timeoutMs, model })
    : ckeyChat(messages, { maxTokens, temperature, timeoutMs, fetchImpl });
}

async function ckeyChat(messages, { maxTokens, temperature, timeoutMs, fetchImpl }) {
  const r = await fetchImpl(config.llmUrl, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${config.llmKey}` },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({ model: config.model, temperature, max_tokens: maxTokens, response_format: { type: 'json_object' }, messages }),
  });
  if (!r.ok) throw Object.assign(new Error(`AI provider answered ${r.status}`), { status: 502 });
  const data = await r.json();
  const choice = data.choices?.[0];
  return {
    text: String(choice?.message?.content ?? ''),
    usage: data.usage ?? {},
    finish: choice?.finish_reason === 'length' ? 'length' : 'stop',
    model: config.model,
  };
}

/** Messages API parameters for one call (shared by streaming calls and batch requests). */
function claudeParams(messages, long, model) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
  // Thinking is always on for these models; effort sets how much. Thinking tokens count toward max_tokens.
  return {
    model: model ?? modelName(long),
    max_tokens: long ? 64_000 : 16_000,
    system,
    messages: turns,
    output_config: { effort: long ? config.anthropicEffortLong : config.anthropicEffort },
  };
}

/** Server-side refusal fallback exists for these models (not Claude Haiku 5.5). */
const hasFallback = (model) => /^claude-(opus|sonnet|fable)-/.test(model);

function fromMessage(message, model) {
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const finish = message.stop_reason === 'max_tokens' ? 'length' : message.stop_reason === 'refusal' ? 'refusal' : 'stop';
  return { text, usage: { prompt_tokens: message.usage.input_tokens, completion_tokens: message.usage.output_tokens }, finish, model };
}

function apiError(error) {
  if (error instanceof Anthropic.AuthenticationError) return Object.assign(new Error('Claude API key was rejected'), { status: 503 });
  if (error instanceof Anthropic.RateLimitError) return Object.assign(new Error('Claude API rate limit'), { status: 429 });
  if (error instanceof Anthropic.APIError) return Object.assign(new Error(`Claude API error ${error.status ?? ''}`), { status: 502 });
  return error;
}

async function claudeChat(messages, { long, timeoutMs, model }) {
  const params = claudeParams(messages, long, model);
  // Stream so large replies don't hit HTTP timeouts. On a safety decline the API re-runs on a fallback model.
  const request = hasFallback(params.model)
    ? client().beta.messages.stream({ ...params, betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' },
      { timeout: long ? Math.max(timeoutMs, 600_000) : Math.max(timeoutMs, 120_000) })
    : client().messages.stream(params, { timeout: long ? Math.max(timeoutMs, 600_000) : Math.max(timeoutMs, 120_000) });
  try {
    return fromMessage(await request.finalMessage(), params.model);
  } catch (error) {
    throw apiError(error);
  }
}

/**
 * Many independent calls at once. With batching (Claude + ANTHROPIC_BATCH=1): one Message Batches request,
 * polled until it ends (usually minutes, at most 24 h), at half price. Otherwise: normal calls, a few at a time.
 * Returns one entry per item, in order: { text, usage, finish, model, batch } or { error }.
 */
export async function chatMany(items, { long = true, parallel = 4, pollMs = 20_000, maxWaitMs = 24 * 3_600_000, log = () => {} } = {}) {
  if (!items.length) return [];
  if (!batching()) {
    const out = new Array(items.length);
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(parallel, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        try { out[i] = await chat(items[i], { long, maxTokens: config.planMaxTokens, temperature: 0.4, timeoutMs: config.planTimeoutMs }); }
        catch (error) { out[i] = { error: error.message }; }
      }
    }));
    return out;
  }
  let batch;
  try {
    batch = await client().messages.batches.create({
      requests: items.map((messages, i) => ({ custom_id: `r${i}`, params: claudeParams(messages, long) })),
    });
  } catch (error) {
    throw apiError(error);
  }
  log(`batch ${batch.id}: ${items.length} requests`);
  const started = Date.now();
  while (batch.processing_status !== 'ended') {
    if (Date.now() - started > maxWaitMs) {
      await client().messages.batches.cancel(batch.id).catch(() => {});
      break;
    }
    await new Promise((resolve) => setTimeout(resolve, pollMs));
    try { batch = await client().messages.batches.retrieve(batch.id); } catch { /* try again next poll */ }
  }
  const out = items.map(() => ({ error: 'no result' }));
  const model = modelName(long);
  for await (const result of await client().messages.batches.results(batch.id)) {
    const i = Number(String(result.custom_id).slice(1));
    if (!Number.isInteger(i) || i < 0 || i >= out.length) continue;
    out[i] = result.result.type === 'succeeded'
      ? { ...fromMessage(result.result.message, model), batch: true }
      : { error: result.result.type === 'errored' ? (result.result.error?.error?.type ?? 'errored') : result.result.type };
  }
  log(`batch ${batch.id}: ended in ${Math.round((Date.now() - started) / 1000)} s`);
  return out;
}

/** The JSON object in a reply (tolerates a ```json fence or text around it). */
export function parseJSON(text) {
  const clean = String(text).replace(/^\s*```(json)?|```\s*$/g, '').trim();
  try { return JSON.parse(clean); } catch { /* fall through */ }
  const start = clean.indexOf('{'); const end = clean.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1));
  throw new Error('the reply was not valid JSON');
}

// Web search ---------------------------------------------------------------------------------------------------
/** USD per web search on the Claude API ($10 per 1,000). */
export const WEB_SEARCH_PRICE = 0.01;

/**
 * One Claude call that may search the web (server-side `web_search`), for answers that cite real sources.
 * Resumes `pause_turn` a few times. Returns the final text, every URL the searches returned (so citations can
 * be checked against what was really found), the summed usage and the number of searches. Claude only.
 */
export async function searchChat(messages, { model = config.anthropicModelDeep, maxUses = 6, maxTokens = 24_000, timeoutMs = 300_000 } = {}) {
  if (!claudeOn()) throw new Error('web search needs the Claude API');
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
  const usage = { prompt_tokens: 0, completion_tokens: 0 };
  const urls = new Set();
  let searches = 0; let container; let message;
  const collect = (node) => {
    if (Array.isArray(node)) { node.forEach(collect); return; }
    if (!node || typeof node !== 'object') return;
    if (typeof node.url === 'string' && /^https?:\/\//.test(node.url)) urls.add(node.url);
    for (const v of Object.values(node)) if (v && typeof v === 'object') collect(v);
  };
  for (let round = 0; round < 5; round++) {
    const params = { model, max_tokens: maxTokens, system, messages: turns, output_config: { effort: config.anthropicEffort },
      tools: [{ type: 'web_search_20260318', name: 'web_search', max_uses: maxUses }], ...(container ? { container } : {}) };
    try {
      message = await client().messages.stream(params, { timeout: timeoutMs }).finalMessage();
    } catch (error) { throw apiError(error); }
    usage.prompt_tokens += message.usage.input_tokens; usage.completion_tokens += message.usage.output_tokens;
    searches += message.usage.server_tool_use?.web_search_requests ?? 0;
    if (message.container?.id) container = message.container.id;
    collect(message.content);
    if (message.stop_reason !== 'pause_turn') break;
    turns.push({ role: 'assistant', content: message.content });
  }
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const finish = message.stop_reason === 'max_tokens' ? 'length' : message.stop_reason === 'refusal' ? 'refusal' : 'stop';
  return { text, urls: [...urls], usage, searches, finish, model: message.model ?? model };
}
