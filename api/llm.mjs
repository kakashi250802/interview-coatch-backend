// One place for every text-model call, so the provider can be switched with LLM_PROVIDER:
// - "ckey" (default): the CKEY OpenAI-compatible gateway (LLM_BASE_URL, LLM_API_KEY, LLM_MODEL).
// - "anthropic": the Claude API through the official SDK (ANTHROPIC_API_KEY, ANTHROPIC_MODEL). Meant for
//   development and testing; the key stays in the server's env file like the CKEY key.
// Both return { text, usage: { prompt_tokens, completion_tokens }, finish: 'stop' | 'length' | 'refusal' }.
// Text-to-speech (speech.mjs) is separate and always uses the CKEY gateway.
import Anthropic from '@anthropic-ai/sdk';
import { config } from './config.mjs';

let claude = null;
const client = () => (claude ??= new Anthropic({ apiKey: config.anthropicKey, maxRetries: 2 }));

/** Whether the selected provider has what it needs. */
export const aiReady = () => (config.provider === 'anthropic' ? Boolean(config.anthropicKey) : Boolean(config.llmKey));
/** The model name for logs and cost rows. */
export const modelName = () => (config.provider === 'anthropic' ? config.anthropicModel : config.model);

/** USD cost of a call from its usage, with the selected provider's prices. */
export function costOf(usage) {
  const [pin, pout] = config.provider === 'anthropic' ? [config.anthropicPriceIn, config.anthropicPriceOut] : [config.priceIn, config.priceOut];
  return ((usage.prompt_tokens ?? 0) * pin + (usage.completion_tokens ?? 0) * pout) / 1e6;
}

/**
 * messages: [{role: 'system'|'user'|'assistant', content: string}] (OpenAI shape; system messages are joined).
 * long: plan / drills steps (bigger replies, more thinking, longer timeout) rather than short interactive calls.
 */
export async function chat(messages, { maxTokens = 900, temperature = 0.3, timeoutMs = 45_000, long = false, fetchImpl = fetch } = {}) {
  return config.provider === 'anthropic'
    ? claudeChat(messages, { long, timeoutMs })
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
  };
}

async function claudeChat(messages, { long, timeoutMs }) {
  const system = messages.filter((m) => m.role === 'system').map((m) => m.content).join('\n\n');
  const turns = messages.filter((m) => m.role !== 'system').map((m) => ({ role: m.role, content: m.content }));
  // Thinking is always on for this model family; effort sets how much. Thinking tokens count toward
  // max_tokens, so leave generous room and stream so large replies don't hit HTTP timeouts.
  const stream = client().beta.messages.stream({
    model: config.anthropicModel,
    max_tokens: long ? 64_000 : 16_000,
    system,
    messages: turns,
    output_config: { effort: long ? config.anthropicEffortLong : config.anthropicEffort },
    // If a safety classifier declines, the API re-runs the request on a suitable fallback model.
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
  }, { timeout: long ? Math.max(timeoutMs, 600_000) : Math.max(timeoutMs, 120_000) });
  let message;
  try {
    message = await stream.finalMessage();
  } catch (error) {
    if (error instanceof Anthropic.AuthenticationError) throw Object.assign(new Error('Claude API key was rejected'), { status: 503 });
    if (error instanceof Anthropic.RateLimitError) throw Object.assign(new Error('Claude API rate limit'), { status: 429 });
    if (error instanceof Anthropic.APIError) throw Object.assign(new Error(`Claude API error ${error.status ?? ''}`), { status: 502 });
    throw error;
  }
  const text = message.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
  const finish = message.stop_reason === 'max_tokens' ? 'length' : message.stop_reason === 'refusal' ? 'refusal' : 'stop';
  return {
    text,
    usage: { prompt_tokens: message.usage.input_tokens, completion_tokens: message.usage.output_tokens },
    finish,
  };
}

/** The JSON object in a reply (tolerates a ```json fence or text around it). */
export function parseJSON(text) {
  const clean = String(text).replace(/^\s*```(json)?|```\s*$/g, '').trim();
  try { return JSON.parse(clean); } catch { /* fall through */ }
  const start = clean.indexOf('{'); const end = clean.lastIndexOf('}');
  if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1));
  throw new Error('the reply was not valid JSON');
}
