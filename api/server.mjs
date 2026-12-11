import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { config } from './config.mjs';
import { prompts } from './prompts.mjs';
import { fluency } from './fluency.mjs';
import { planRoutes } from './plan.mjs';
import { extractLink, ExtractError } from './extract.mjs';
import { speechStore, synthesize, normalize } from './speech.mjs';
import { chat, parseJSON, aiReady, modelName, costOf } from './llm.mjs';
import { sttReady, parseTranscribe, transcribe } from './stt.mjs';
import { validLanguage, guessLanguage } from './plan-schema.mjs';
import { languageName } from './plan-prompts.mjs';

const MAX_BODY = 40_000;
const limits = { goal_check: 2_000, jd: 12_000, follow_up: 14_000, probe: 14_000, score: 40_000 };

// Email template Supabase Auth fetches for sign-in codes (GOTRUE_MAILER_TEMPLATES_*). Public, no secrets.
const codeEmail = readFileSync(new URL('./email/code.html', import.meta.url));

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req, max = MAX_BODY) {
  let size = 0; const chunks = [];
  for await (const chunk of req) { size += chunk.length; if (size > max) throw Object.assign(Error('too_large'), { status: 413 }); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'); }
  catch { throw Object.assign(Error('bad_json'), { status: 400 }); }
}

const service = (path, init = {}) => fetch(`${config.supabase}${path}`, {
  ...init,
  headers: { apikey: config.service, authorization: `Bearer ${config.service}`, 'content-type': 'application/json', ...init.headers },
  signal: AbortSignal.timeout(10_000),
});

/** The signed-in user for a Bearer token, or null. */
export async function currentUser(authorization) {
  if (!authorization?.startsWith('Bearer ')) return null;
  const r = await fetch(`${config.supabase}/auth/v1/user`, { headers: { authorization, apikey: config.anon }, signal: AbortSignal.timeout(10_000) });
  return r.ok ? r.json() : null;
}

async function reserve(userId) {
  const r = await service('/rest/v1/rpc/ic_reserve_ai_request', {
    method: 'POST', body: JSON.stringify({ p_user: userId, p_user_cap: config.userDailyCap, p_global_cap: config.globalDailyCap }),
  });
  if (!r.ok) throw Object.assign(Error('quota_unavailable'), { status: 503 });
  return (await r.json()) === true;
}

async function logCall(row) {
  await service('/rest/v1/ai_calls', { method: 'POST', headers: { prefer: 'return=minimal' }, body: JSON.stringify(row) }).catch(() => {});
}

async function ask(kind, input) {
  const reply = await chat([{ role: 'system', content: prompts[kind] }, { role: 'user', content: JSON.stringify(input) }],
    { temperature: kind === 'score' ? 0 : 0.3, maxTokens: kind === 'probe' ? 220 : 900 }).catch((error) => { throw Object.assign(error, { status: 502 }); });
  if (reply.finish !== 'stop') throw Object.assign(Error('provider_error'), { status: 502 });
  return { parsed: parseJSON(reply.text), usage: reply.usage };
}

/** POST /v1/ai/:kind — auth → validate → quota → provider → log. */
async function aiRoute(req, res, kind) {
  if (!prompts[kind]) return json(res, 404, { error: 'not_found' });
  if (!aiReady()) return json(res, 503, { error: 'ai_not_configured' });
  const user = await currentUser(req.headers.authorization);
  if (!user?.id) return json(res, 401, { error: 'unauthorized' });
  const input = await readBody(req);
  if (JSON.stringify(input).length > limits[kind]) return json(res, 413, { error: 'too_large' });
  if (kind === 'score') {
    input.fluency = fluency(input.words);
    const fillers = Math.round(Number(input.fillers));
    if (Number.isFinite(fillers) && fillers > input.fluency.fillers) input.fluency.fillers = Math.min(fillers, 200);
    delete input.words; delete input.fillers;
    // Name both languages so the model can't mix them up (the rewrite must be in the interview language).
    const answer = validLanguage(input.answerLanguage) ? input.answerLanguage : guessLanguage(`${input.question ?? ''} ${input.transcript ?? ''}`);
    const feedback = validLanguage(input.feedbackLanguage) ? input.feedbackLanguage : 'en';
    input.answerLanguage = languageName(answer);
    input.feedbackLanguage = languageName(feedback);
  }
  if (kind === 'follow_up') {
    const feedback = validLanguage(input.feedbackLanguage) ? input.feedbackLanguage : 'en';
    input.feedbackLanguage = languageName(feedback);
  }
  if (!(await reserve(user.id))) return json(res, 429, { error: 'limit_reached' });
  try {
    const { parsed, usage } = await ask(kind, input);
    if (kind === 'probe') {
      // At most two follow-ups per question, except a conduct warning, which a real interviewer always gives.
      if ((Array.isArray(input.asked) ? input.asked.length : 0) >= 2 && parsed.reason !== 'conduct') parsed.followUp = null;
      if (typeof parsed.followUp !== 'string' || !parsed.followUp.trim()) parsed.followUp = null;
      else parsed.followUp = parsed.followUp.trim().slice(0, 400);
    }
    if (kind === 'follow_up') {
      // At most two follow-ups per question, whatever the model says; gaps kept short.
      if ((Array.isArray(input.asked) ? input.asked.length : 0) >= 2) parsed.followUp = null;
      parsed.gaps = (Array.isArray(parsed.gaps) ? parsed.gaps : []).filter((g) => g && typeof g.point === 'string' && typeof g.detail === 'string')
        .slice(0, 4).map((g) => ({ point: g.point.slice(0, 80), detail: g.detail.slice(0, 300) }));
    }
    logCall({ user_id: user.id, kind, model: modelName(), input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens, cost_usd: costOf(usage), ok: true });
    return json(res, 200, kind === 'score' ? { ...parsed, fluency: input.fluency } : parsed);
  } catch (error) {
    logCall({ user_id: user.id, kind, model: modelName(), ok: false });
    return json(res, error.status ?? 502, { error: 'provider_error' });
  }
}

/**
 * POST /v1/ai/speech {text} — Alex's voice for a line (mp3). A stored line is returned at once and is free;
 * a new one is made (one retry), stored, and counts against the AI quota.
 */
async function speechRoute(req, res) {
  if (!config.llmKey || !config.ttsModel) return json(res, 503, { error: 'speech_not_configured' });
  const user = await currentUser(req.headers.authorization);
  if (!user?.id) return json(res, 401, { error: 'unauthorized' });
  const { text } = await readBody(req);
  const input = normalize(text);
  if (!input) return json(res, 400, { error: 'empty' });
  if (input.length > 400) return json(res, 413, { error: 'too_large' });
  const send = (audio, cached) => {
    res.writeHead(200, { 'content-type': 'audio/mpeg', 'cache-control': 'private, max-age=31536000', 'x-speech-cache': cached ? 'hit' : 'miss', 'content-length': audio.length });
    return res.end(audio);
  };
  const stored = await speech.get(input);
  if (stored) return send(stored, true);
  if (!(await reserve(user.id))) return json(res, 429, { error: 'limit_reached' });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const audio = await synthesize(input, { timeout: attempt ? 8_000 : 10_000 });
      logCall({ user_id: user.id, kind: 'speech', model: config.ttsModel, input_tokens: input.length, cost_usd: config.ttsPricePerRequest, ok: true });
      speech.put(input, audio);
      return send(audio, false);
    } catch {
      logCall({ user_id: user.id, kind: 'speech', model: config.ttsModel, ok: false });
    }
  }
  return json(res, 502, { error: 'provider_error' });
}

const speech = speechStore(service);
/**
 * POST /v1/ai/transcribe {audio (base64), format, language?, prompt?} → {text, words, duration}.
 * Answers up to ~3 minutes; 60 an hour per person. Not taken from the daily AI quota (cost ~$0.0002 a minute).
 */
const transcribeUse = new Map();
async function transcribeRoute(req, res) {
  if (!sttReady()) return json(res, 503, { error: 'stt_not_configured' });
  const user = await currentUser(req.headers.authorization);
  if (!user?.id) return json(res, 401, { error: 'unauthorized' });
  const hour = Math.floor(Date.now() / 3_600_000);
  const use = transcribeUse.get(user.id);
  const count = use?.hour === hour ? use.count + 1 : 1;
  if (transcribeUse.size > 10_000) transcribeUse.clear();
  transcribeUse.set(user.id, { hour, count });
  if (count > 60) return json(res, 429, { error: 'limit_reached' });
  const parsed = parseTranscribe(await readBody(req, 4_000_000));
  if (parsed.error) return json(res, 400, { error: parsed.error });
  try {
    const result = await transcribe(parsed);
    logCall({ user_id: user.id, kind: 'transcribe', model: config.sttModel, input_tokens: Math.round(result.duration),
              cost_usd: (result.duration / 60) * config.sttPricePerMinute, ok: true });
    return json(res, 200, result);
  } catch (error) {
    console.error('transcribe', error.message);
    logCall({ user_id: user.id, kind: 'transcribe', model: config.sttModel, ok: false });
    return json(res, 502, { error: 'provider_error' });
  }
}

const plans = planRoutes({ json, readBody, currentUser, reserve, logCall, service, speech });

/** POST /v1/extract-link {url} → {text, title}. Signed-in users only, 30 links an hour each. */
const extractUse = new Map();
async function extractRoute(req, res) {
  const user = await currentUser(req.headers.authorization);
  if (!user?.id) return json(res, 401, { error: 'unauthorized' });
  const { url } = await readBody(req, 4_000);
  const hour = Math.floor(Date.now() / 3_600_000);
  const use = extractUse.get(user.id);
  const count = use?.hour === hour ? use.count + 1 : 1;
  if (extractUse.size > 10_000) extractUse.clear();
  extractUse.set(user.id, { hour, count });
  if (count > 30) return json(res, 429, { error: 'limit_reached' });
  try {
    const { text, title } = await extractLink(url);
    return json(res, 200, { text, title });
  } catch (error) {
    if (error instanceof ExtractError) return json(res, error.status, { error: error.code });
    throw error;
  }
}

/** POST /v1/account/delete — removes the user and (by cascade) all their rows and recordings. */
async function deleteAccount(req, res) {
  const user = await currentUser(req.headers.authorization);
  if (!user?.id) return json(res, 401, { error: 'unauthorized' });
  const list = await service(`/storage/v1/object/list/recordings`, { method: 'POST', body: JSON.stringify({ prefix: `${user.id}/`, limit: 1000 }) });
  const files = list.ok ? (await list.json()).map((f) => `${user.id}/${f.name}`) : [];
  if (files.length) await service('/storage/v1/object/recordings', { method: 'DELETE', body: JSON.stringify({ prefixes: files }) });
  const r = await service(`/auth/v1/admin/users/${user.id}`, { method: 'DELETE' });
  return json(res, r.ok ? 200 : 502, r.ok ? { deleted: true } : { error: 'delete_failed' });
}

export async function handler(req, res) {
  const url = new URL(req.url, 'http://local');
  try {
    if (req.method === 'GET' && url.pathname === '/health') return json(res, 200, { ok: true, ai: aiReady(), provider: config.provider, stt: sttReady(), speech: Boolean(config.llmKey && config.ttsModel) });
    if (req.method === 'GET' && url.pathname === '/email/code.html') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'public, max-age=300' });
      return res.end(codeEmail);
    }
    if (req.method === 'POST' && url.pathname === '/v1/ai/speech') return await speechRoute(req, res);
    if (req.method === 'POST' && url.pathname === '/v1/ai/transcribe') return await transcribeRoute(req, res);
    const ai = url.pathname.match(/^\/v1\/ai\/([a-z_]+)$/);
    if (req.method === 'POST' && ai) return await aiRoute(req, res, ai[1]);
    if (req.method === 'POST' && url.pathname === '/v1/account/delete') return await deleteAccount(req, res);
    if (req.method === 'POST' && url.pathname === '/v1/plans') return await plans.create(req, res);
    const plan = url.pathname.match(/^\/v1\/plans\/([^/]+)$/);
    if (req.method === 'GET' && plan) return await plans.get(req, res, plan[1]);
    const drill = url.pathname.match(/^\/v1\/plans\/([^/]+)\/drills(?:\/([^/]+))?$/);
    if (req.method === 'GET' && drill) return await plans.getDrills(req, res, drill[1], drill[2]);
    const reading = url.pathname.match(/^\/v1\/plans\/([^/]+)\/reading\/([^/]+)$/);
    if (req.method === 'GET' && reading) return await plans.getReading(req, res, reading[1], reading[2]);
    const deep = url.pathname.match(/^\/v1\/plans\/([^/]+)\/deepdive$/);
    if (req.method === 'POST' && deep) return await plans.deepDive(req, res, deep[1]);
    const notes = url.pathname.match(/^\/v1\/plans\/([^/]+)\/notes$/);
    if (req.method === 'POST' && notes) return await plans.notes(req, res, notes[1]);
    const resched = url.pathname.match(/^\/v1\/plans\/([^/]+)\/reschedule$/);
    if (req.method === 'POST' && resched) return await plans.reschedule(req, res, resched[1]);
    if (req.method === 'POST' && url.pathname === '/v1/extract-link') return await extractRoute(req, res);
    return json(res, 404, { error: 'not_found' });
  } catch (error) {
    if (!error.status) console.error(req.method, url.pathname, error.message);
    return json(res, error.status ?? 500, { error: error.message === 'too_large' || error.message === 'bad_json' ? error.message : 'server_error' });
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  for (const key of ['supabase', 'anon', 'service']) if (!config[key]) { console.error(`missing config: ${key}`); process.exit(1); }
  createServer(handler).listen(config.port, '127.0.0.1', () => console.log(`interview-coach-api on 127.0.0.1:${config.port}`));
  plans.interrupted();      // plans still "building" were cut off by this restart

}
