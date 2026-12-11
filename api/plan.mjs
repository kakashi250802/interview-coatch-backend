// AI preparation plan: POST /v1/plans starts a build, GET /v1/plans/:id reports progress and the result.
// Pipeline (docs/plan-content.md): ① brief → ② topics → ③ questions (parallel batches of 2 topics) and ④ lessons
// (parallel batches, started together with ③) → ④ cheat sheet → ⑤ roadmap (code). `plans.step` is the
// number of finished steps (0–5) so the app can show progress.
import { prepareLines, planLines } from './speech.mjs';
import { buildPlanDrills, drillStore } from './drills.mjs';
import { buildPlanReadings, buildReading, parseWeak, buildDeepDive } from './review.mjs';
import { config } from './config.mjs';
import { chat, chatMany, parseJSON, aiReady, modelName, costOf, searchChat, WEB_SEARCH_PRICE } from './llm.mjs';
import { parsePoints, buildNotes } from './notes.mjs';
import { briefPrompt, topicsPrompt, questionsPrompt, lessonsPrompt, cheatSheetPrompt } from './plan-prompts.mjs';
import { KINDS, checkBrief, checkTopics, checkQuestions, checkLessons, checkCheatSheet, validatePlanContent, validLanguage, guessLanguage } from './plan-schema.mjs';
import { buildRoadmap, planDays, seedFrom, daysBetween, timeAdvice, roadmapWithAdvice } from './roadmap.mjs';

export const LIMITS = { sourceText: 20_000, profileText: 15_000, assessment: 4_000, body: 160_000 };
const QUESTIONS_PER_TOPIC = 5;
const TOPICS_PER_QUESTION_CALL = 2;
const STALE_MS = 15 * 60_000;

export class PlanError extends Error {
  constructor(message, { fatal = false } = {}) { super(message); this.fatal = fatal; }
}

// Request ------------------------------------------------------------------------------------------------
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const validDay = (s) => typeof s === 'string' && DAY.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`));
const text = (v) => (typeof v === 'string' ? v.trim() : '');

/** Checks and normalizes the POST body. Returns { input } or { error, status }. */
export function parsePlanRequest(body, now = new Date()) {
  const bad = (error, status = 400) => ({ error, status });
  if (!body || typeof body !== 'object') return bad('bad_request');
  const kind = body.kind ?? 'job';
  if (!KINDS.includes(kind)) return bad('bad_kind');
  const g = body.goal && typeof body.goal === 'object' ? body.goal : {};
  const title = text(g.title);
  if (!title || title.length > 120) return bad('bad_title');
  const organization = text(g.organization) || null;
  if (organization && organization.length > 120) return bad('bad_organization');
  const round = text(g.round) || null;
  if (round && round.length > 80) return bad('bad_round');
  const level = text(g.level) || null;
  if (level && level.length > 80) return bad('bad_level');
  const minutesPerDay = g.minutesPerDay == null ? 15 : Math.round(Number(g.minutesPerDay));
  if (!Number.isFinite(minutesPerDay) || minutesPerDay < 5 || minutesPerDay > 60) return bad('bad_minutes');
  const utcToday = now.toISOString().slice(0, 10);
  // The phone's local date, when it is within a day of UTC (time zones); otherwise UTC.
  const today = validDay(body.today) && Math.abs(daysBetween(utcToday, body.today)) <= 1 ? body.today : utcToday;
  let date = g.date ?? null;
  if (date !== null && !validDay(date)) return bad('bad_date');
  if (date && daysBetween(today, date) < 0) date = null;          // in the past: plan as if no date
  const sourceText = text(body.sourceText);
  const profileText = text(body.profileText);
  if (sourceText.length > LIMITS.sourceText || profileText.length > LIMITS.profileText) return bad('too_large', 413);
  const assessment = body.assessment && typeof body.assessment === 'object' && !Array.isArray(body.assessment) ? body.assessment : {};
  if (JSON.stringify(assessment).length > LIMITS.assessment) return bad('too_large', 413);
  const language = validLanguage(body.language) ? body.language : 'en';
  // The interview is in the description's language unless the app says otherwise (the person can change it).
  const interviewLanguage = validLanguage(body.interviewLanguage) ? body.interviewLanguage : guessLanguage(sourceText);
  return {
    input: {
      kind, language, interviewLanguage, today, sourceText, profileText, assessment,
      // "expertise": skip self-introduction / motivation / closing and go deep on professional knowledge.
      focus: body.focus === 'expertise' ? 'expertise' : 'balanced',
      goal: { title, organization, date, round, minutesPerDay, level, autoMinutes: g.autoMinutes === true },
    },
  };
}

// Steps ----------------------------------------------------------------------------------------------------
const soft = (e) => /translation is empty/i.test(e);

/**
 * One LLM step: ask → check → on failure one repair attempt with the problems listed → else PlanError.
 * Errors that only concern missing translations are accepted as they are.
 */
export async function runStep(ask, kind, prompt, check) {
  const messages = [{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }];
  let problems = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    let parsed;
    try {
      ({ parsed } = await ask(kind, messages));
    } catch (error) {
      if (error.fatal) throw error;
      problems = [error.message];
      continue;                                                     // provider / JSON error: ask again
    }
    const { value, errors } = check(parsed);
    if (value && errors.every(soft)) return value;
    problems = [...errors.filter((e) => !soft(e)), ...errors.filter(soft)];
    if (attempt === 0) {
      messages.push(
        { role: 'assistant', content: JSON.stringify(parsed).slice(0, 40_000) },
        { role: 'user', content: `Your JSON has these problems:\n- ${problems.slice(0, 20).join('\n- ')}\nReturn the complete corrected JSON object only, in the same format.` },
      );
    }
  }
  const step = { plan_brief: 'analysing the description', plan_topics: 'choosing topics', plan_questions: 'writing questions', plan_lessons: 'writing lessons', plan_cheatsheet: 'writing the cheat sheet' }[kind] ?? kind;
  throw new PlanError(`Something went wrong while ${step} (${problems.slice(0, 2).join('; ').slice(0, 300)}). Please try again.`);
}

/** Splits topics into `count` groups of similar size, spreading the priorities. */
export function groupTopics(topics, count) {
  const groups = Array.from({ length: Math.min(count, topics.length) }, () => []);
  [...topics].sort((a, b) => b.priority - a.priority).forEach((t, i) => groups[i % groups.length].push(t));
  return groups.map((g) => topics.filter((t) => g.includes(t)));       // keep the original order inside a group
}

/**
 * Runs steps ①–⑤ and returns PlanContent. `ask(kind, messages)` → { parsed, usage } is injected (fake in tests).
 * `onStep(n)` is called after each finished step.
 */
export async function buildPlanContent(input, { ask, onStep = async () => {}, now = new Date(), seed = 1 }) {
  const language = { learner: input.language, interview: input.interviewLanguage ?? 'en' };
  const brief = await runStep(ask, 'plan_brief', briefPrompt(input), (x) => checkBrief(x, language));
  if (!brief.organization && input.goal.organization) brief.organization = input.goal.organization;
  await onStep(1);

  const hasAssessment = Object.keys(input.assessment ?? {}).length > 0;
  const topics = await runStep(ask, 'plan_topics', topicsPrompt(input, brief), (x) => {
    const r = checkTopics(x, language, { hasAssessment });
    if (!hasAssessment) r.value.forEach((t) => { t.mastery = 40; });
    return r;
  });
  await onStep(2);
  const topicIds = topics.map((t) => t.id);

  // Two topics (~10 questions, ~4–5k output tokens with translations) per call: a 25-question batch needs ~11k
  // tokens and takes longer than the timeout at the provider's speed, so more, smaller calls run in parallel.
  const questionGroups = groupTopics(topics, Math.ceil(topics.length / TOPICS_PER_QUESTION_CALL));
  // Lessons are long now (6–8 minutes each), so two topics per call keep each reply well under the token limit.
  const lessonGroups = groupTopics(topics, Math.ceil(topics.length / 2));
  const lessonsDone = Promise.all(lessonGroups.map((group) => runStep(ask, 'plan_lessons', lessonsPrompt(input, brief, group),
    (x) => checkLessons(x, language, group.map((t) => t.id)))));
  lessonsDone.catch(() => {});                                       // awaited below; avoid an unhandled rejection
  const batches = await Promise.all(questionGroups.map((group) => {
    const count = group.length * QUESTIONS_PER_TOPIC;
    return runStep(ask, 'plan_questions', questionsPrompt(input, brief, group, count), (x) => {
      const r = checkQuestions(x, language, group.map((t) => t.id), { min: Math.ceil(count * 0.7) });
      return { value: r.value, errors: r.value.length >= Math.ceil(count * 0.7) ? [] : r.errors };
    });
  }));
  // Merge in topic order, drop near-duplicates across batches, number q1…
  const merged = topicIds.flatMap((id) => batches.flat().filter((q) => q.topic === id));
  const questions = checkQuestions(merged, language, topicIds).value.slice(0, 80);
  if (questions.length < 30) throw new PlanError('Not enough good questions were written. Please try again.');
  await onStep(3);

  const [lessonBatches, cheatSheet] = await Promise.all([
    lessonsDone,
    runStep(ask, 'plan_cheatsheet', cheatSheetPrompt(input, brief, topics, questions), (x) => checkCheatSheet(x, language, questions.map((q) => q.id))),
  ]);
  const lessons = topicIds.map((id) => lessonBatches.flat().find((l) => l.topic === id));
  await onStep(4);

  const content = assemblePlan({ input, brief, topics, questions, lessons, cheatSheet, createdAt: now.toISOString(), seed });
  const errors = validatePlanContent(content).filter((e) => !soft(e));
  if (errors.length) throw new PlanError(`The plan did not pass its final check (${errors[0]}). Please try again.`);
  await onStep(5);
  return content;
}

/** PlanContent from the parts plus the roadmap (shared with scripts/build-sample-plan.mjs). */
export function assemblePlan({ input, brief, topics, questions, lessons, cheatSheet, createdAt, seed = 1, sample = false }) {
  const args = { today: input.today, interviewDate: input.goal.date, topics, questions, lessons, seed };
  // "Let Alex decide" (minutesPerDay 0 / null): use the recommended time.
  let minutesPerDay = input.goal.minutesPerDay;
  if (input.goal.autoMinutes || !minutesPerDay) minutesPerDay = timeAdvice(args).recommendedMinutes;
  const roadmap = roadmapWithAdvice({ ...args, minutesPerDay });
  return {
    version: 1, kind: input.kind, language: input.language, interviewLanguage: input.interviewLanguage ?? 'en', focus: input.focus ?? 'balanced', ...(sample ? { sample: true } : {}), createdAt,
    brief, topics, questions, lessons, cheatSheet, roadmap,
  };
}

// LLM ------------------------------------------------------------------------------------------------------
/**
 * The real `ask` for one plan: reserves AI quota per call (the first call may be reserved already), calls the
 * OpenAI-compatible endpoint with the plan token/time limits, logs tokens and cost in ai_calls.
 */
export function makeAsk({ userId, reserve, logCall, reserved = 0, fetchImpl = fetch, stats = { calls: 0, input: 0, output: 0, cost: 0 },
                         maxTokens = config.planMaxTokens, timeoutMs = config.planTimeoutMs, model: base }) {
  let free = reserved;
  const ask = async (kind, messages) => {
    // Lessons are long, structured writing: Sonnet does them as well as Opus at about a third of the price.
    const model = kind === 'plan_lessons' && !base && config.provider === 'anthropic' ? config.anthropicModelDeep : base;
    if (free > 0) free--;
    else if (!(await reserve(userId))) throw new PlanError('You have reached today’s AI limit. Please try again tomorrow.', { fatal: true });
    stats.calls++;
    let usage = {};
    try {
      const reply = await chat(messages, { maxTokens, temperature: 0.4, timeoutMs, long: true, model, fetchImpl });
      usage = reply.usage ?? {};
      const used = reply.model ?? model ?? modelName(true);
      const cost = costOf(usage, { model: used });
      stats.input += usage.prompt_tokens ?? 0; stats.output += usage.completion_tokens ?? 0; stats.cost += cost;
      let parsed = null; let problem = null;
      if (reply.finish === 'length') problem = 'the reply was cut off';
      else if (reply.finish === 'refusal') problem = 'the AI declined this request';
      else {
        try { parsed = parseJSON(reply.text); }
        catch { problem = 'the reply was not valid JSON'; }
      }
      await logCall({ user_id: userId, kind, model: used, input_tokens: usage.prompt_tokens, output_tokens: usage.completion_tokens, cost_usd: cost, ok: !problem });
      if (problem) throw new Error(problem);
      return { parsed, usage };
    } catch (error) {
      if (!usage.prompt_tokens) await logCall({ user_id: userId, kind, model: model ?? modelName(true), ok: false });
      throw error.name === 'TimeoutError' ? new Error('the AI took too long') : error;
    }
  };
  ask.stats = stats;
  return ask;
}

/**
 * Many independent drill prompts ({system, user}) → parsed JSON or null each. Through the Batches API when it is
 * on (half price, minutes to finish), else normal calls a few at a time. Logs every call with its cost.
 */
export function makeAskMany({ userId, logCall, stats = { calls: 0, input: 0, output: 0, cost: 0 } }) {
  const askMany = async (prompts) => {
    const replies = await chatMany(prompts.map((p) => [{ role: 'system', content: p.system }, { role: 'user', content: p.user }]),
      { long: true, log: (m) => console.log('drills', m) });
    return Promise.all(replies.map(async (r) => {
      stats.calls++;
      if (r.error) { await logCall({ user_id: userId, kind: 'drills', model: modelName(true), ok: false }); return null; }
      const cost = costOf(r.usage, { model: r.model, batch: Boolean(r.batch) });
      stats.input += r.usage.prompt_tokens ?? 0; stats.output += r.usage.completion_tokens ?? 0; stats.cost += cost;
      let parsed = null;
      if (r.finish === 'stop') { try { parsed = parseJSON(r.text); } catch { /* counted as failed */ } }
      await logCall({ user_id: userId, kind: r.batch ? 'drills_batch' : 'drills', model: r.model, input_tokens: r.usage.prompt_tokens,
                      output_tokens: r.usage.completion_tokens, cost_usd: cost, ok: Boolean(parsed) });
      return parsed;
    }));
  };
  askMany.stats = stats;
  return askMany;
}

// Routes ---------------------------------------------------------------------------------------------------
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** deps: { json, readBody, currentUser, reserve, logCall, service } from server.mjs. */
export function planRoutes(deps) {
  const { json, readBody, currentUser, reserve, logCall, service, speech } = deps;
  const rest = async (path, init) => {
    const r = await service(path, init);
    if (!r.ok) throw Object.assign(new Error(`${init?.method ?? 'GET'} ${path.split('?')[0]} → ${r.status} ${(await r.text()).slice(0, 200)}`), { status: 502 });
    return r.status === 204 ? null : r.json();
  };
  const patchPlan = (id, body) => rest(`/rest/v1/plans?id=eq.${id}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify(body) })
    .catch((error) => console.error('plan update', id, error.message));

  /** Alex's lines for the new plan, read ahead in the background so the rooms start speaking at once. */
  function readAhead(planId, userId, content) {
    if (!speech || !config.llmKey || !config.ttsBatchModel) return;
    const started = Date.now();
    prepareLines(planLines(content), { store: speech, logCall, userId })
      .then((s) => console.log(`speech ${planId}: ${s.lines} lines, ${s.cached} stored, ${s.batched} batched, ${s.single} single, ${s.failed} failed, ${s.requests} requests, ${((Date.now() - started) / 1000).toFixed(0)} s`))
      .catch((error) => console.error('speech', planId, error.message));
  }

  const drills = drillStore(service);

  /**
   * The deep multiple-choice banks (60–100 per lesson topic), built in the background. Server-initiated and
   * bounded by the plans-per-day limit, so the calls are logged but not taken from the person's AI quota.
   */
  function buildDrills(planId, userId, content) {
    if (!aiReady()) return;
    const started = Date.now();
    const askMany = makeAskMany({ userId, logCall });
    buildPlanDrills(planId, content, { store: drills, askMany, log: (m) => console.log('drills', planId, m) })
      .then((index) => {
        const s = askMany.stats;
        const counts = Object.entries(index.topics).map(([id, t]) => `${id}=${t.count}`).join(' ');
        console.log(`drills ${planId}: ${counts}; ${s.calls} calls, ${s.input}+${s.output} tokens, $${s.cost.toFixed(4)}, ${((Date.now() - started) / 1000).toFixed(0)} s`);
        // Then the 10–15 minute readings, which follow the banks' areas.
        const readMany = makeAskMany({ userId, logCall });
        return buildPlanReadings(planId, content, { store: drills, askMany: readMany, log: (m) => console.log('readings', planId, m) })
          .then((made) => console.log(`readings ${planId}: ${made} made, $${readMany.stats.cost.toFixed(4)}`));
      })
      .catch((error) => console.error('drills', planId, error.message));
  }

  /** GET /v1/plans/:id/drills[/:topic] — the index, or one topic's bank. */
  async function getDrills(req, res, id, topic) {
    const user = await currentUser(req.headers.authorization);
    if (!user?.id) return json(res, 401, { error: 'unauthorized' });
    if (!UUID.test(id) || (topic && !/^[a-z0-9-]{1,60}$/.test(topic))) return json(res, 404, { error: 'not_found' });
    const [row] = await rest(`/rest/v1/plans?select=id&id=eq.${id}&user_id=eq.${user.id}`);
    if (!row) return json(res, 404, { error: 'not_found' });
    const value = await drills.get(id, topic ?? 'index');
    if (!value) return json(res, topic ? 404 : 200, topic ? { error: 'not_ready' } : { status: 'none', topics: {} });
    return json(res, 200, value);
  }

  /** The signed-in person's plan content, or null (answers 401 / 404 itself). */
  async function ownPlan(req, res, id) {
    const user = await currentUser(req.headers.authorization);
    if (!user?.id) { json(res, 401, { error: 'unauthorized' }); return null; }
    if (!UUID.test(id)) { json(res, 404, { error: 'not_found' }); return null; }
    const [row] = await rest(`/rest/v1/plans?select=id,content&id=eq.${id}&user_id=eq.${user.id}&status=eq.ready`);
    if (!row?.content) { json(res, 404, { error: 'not_found' }); return null; }
    return { user, content: row.content };
  }

  const readingsBuilding = new Map();
  /** GET /v1/plans/:id/reading/:topic — the topic's reading; 202 {status:'building'} while it is being written. */
  async function getReading(req, res, id, topic) {
    if (!/^[a-z0-9-]{1,60}$/.test(topic)) return json(res, 404, { error: 'not_found' });
    const own = await ownPlan(req, res, id);
    if (!own) return;
    const stored = await drills.get(id, `reading-${topic}`);
    if (stored) return json(res, 200, stored);
    const key = `${id}/${topic}`;
    if (readingsBuilding.has(key)) return json(res, 202, { status: 'building' });
    if (!aiReady()) return json(res, 503, { error: 'ai_not_configured' });
    const ask = makeAsk({ userId: own.user.id, reserve, logCall, maxTokens: 12_000, timeoutMs: 240_000 });
    const job = buildReading(id, own.content, topic, { store: drills, ask })
      .then((r) => { if (!r) console.error('reading', key, 'no valid reading'); })
      .catch((error) => console.error('reading', key, error.message))
      .finally(() => setTimeout(() => readingsBuilding.delete(key), 30_000));   // failures: retry after a pause
    readingsBuilding.set(key, job);
    return json(res, 202, { status: 'building' });
  }

  /** POST /v1/plans/:id/deepdive {weak:[…], day} — about 30 questions on today's weak points. */
  async function deepDive(req, res, id) {
    if (!aiReady()) return json(res, 503, { error: 'ai_not_configured' });
    const own = await ownPlan(req, res, id);
    if (!own) return;
    const body = await readBody(req, 60_000);
    const weak = parseWeak(body, own.content);
    if (!weak.length) return json(res, 400, { error: 'bad_request' });
    const day = /^\d{4}-\d{2}-\d{2}$/.test(body?.day ?? '') ? body.day : new Date().toISOString().slice(0, 10);
    const ask = makeAsk({ userId: own.user.id, reserve, logCall, timeoutMs: 150_000, model: config.provider === 'anthropic' ? config.anthropicModelDeep : undefined });
    try {
      const result = await buildDeepDive(own.content, weak, { ask, day });
      if (!result) return json(res, 502, { error: 'provider_error' });
      console.log(`deepdive ${id}: ${weak.length} weak -> ${result.items.length} items; $${ask.stats.cost.toFixed(4)}`);
      return json(res, 200, result);
    } catch (error) {
      if (error instanceof PlanError) return json(res, 429, { error: 'limit_reached' });
      throw error;
    }
  }

  /**
   * POST /v1/plans/:id/notes {points:[{topic, point, detail, question}]} — a study sheet with checked citations on
   * what the learner is not sure of. Claude only (web search). Counts as two AI calls.
   */
  async function notes(req, res, id) {
    if (!aiReady() || config.provider !== 'anthropic') return json(res, 503, { error: 'ai_not_configured' });
    const own = await ownPlan(req, res, id);
    if (!own) return;
    const points = parsePoints(await readBody(req, 30_000), own.content);
    if (!points.length) return json(res, 400, { error: 'bad_request' });
    if (!(await reserve(own.user.id)) || !(await reserve(own.user.id))) return json(res, 429, { error: 'limit_reached' });
    try {
      const { notes: sheet, reply } = await buildNotes(own.content, points, { search: searchChat, parse: parseJSON });
      const cost = costOf(reply.usage, { model: reply.model }) + reply.searches * WEB_SEARCH_PRICE;
      await logCall({ user_id: own.user.id, kind: 'notes', model: reply.model, input_tokens: reply.usage.prompt_tokens,
                      output_tokens: reply.usage.completion_tokens, cost_usd: cost, ok: Boolean(sheet) });
      console.log(`notes ${id}: ${points.length} points, ${reply.searches} searches, ${sheet?.sources.length ?? 0} sources; $${cost.toFixed(4)}`);
      return sheet ? json(res, 200, sheet) : json(res, 502, { error: 'provider_error' });
    } catch (error) {
      console.error('notes', id, error.message);
      return json(res, 502, { error: 'provider_error' });
    }
  }

  /** POST /v1/plans */
  async function create(req, res) {
    if (!aiReady()) return json(res, 503, { error: 'ai_not_configured' });
    const user = await currentUser(req.headers.authorization);
    if (!user?.id) return json(res, 401, { error: 'unauthorized' });
    const parsed = parsePlanRequest(await readBody(req, LIMITS.body));
    if (parsed.error) return json(res, parsed.status, { error: parsed.error });
    const { input } = parsed;

    const since = `${new Date().toISOString().slice(0, 10)}T00:00:00Z`;
    const todays = await rest(`/rest/v1/plans?select=id&user_id=eq.${user.id}&created_at=gte.${since}`);
    if (todays.length >= config.maxPlansPerUserDay) return json(res, 429, { error: 'plan_limit_reached' });
    if (!(await reserve(user.id))) return json(res, 429, { error: 'limit_reached' });   // the first LLM call

    await rest(`/rest/v1/goals?user_id=eq.${user.id}&active=eq.true`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ active: false }) });
    const [goal] = await rest('/rest/v1/goals?select=id', {
      method: 'POST', headers: { prefer: 'return=representation' },
      body: JSON.stringify({
        user_id: user.id, role: input.goal.title, company: input.goal.organization, interview_date: input.goal.date,
        round: input.goal.round, minutes_per_day: input.goal.minutesPerDay, kind: input.kind, language: input.language,
        source_text: input.sourceText || null, profile_text: input.profileText || null, active: true,
      }),
    });
    const days = planDays(input.today, input.goal.date);
    const [plan] = await rest('/rest/v1/plans?select=id', {
      method: 'POST', headers: { prefer: 'return=representation' },
      body: JSON.stringify({ user_id: user.id, goal_id: goal.id, start_date: input.today, total_days: days.n, sprint: days.sprint, kind: input.kind, status: 'building', step: 0 }),
    });
    json(res, 202, { id: plan.id });

    const ask = makeAsk({ userId: user.id, reserve, logCall, reserved: 1 });
    const started = Date.now();
    buildPlanContent(input, { ask, seed: seedFrom(plan.id), onStep: (step) => (step < 5 ? patchPlan(plan.id, { step }) : null) })
      .then(async (content) => {
        await patchPlan(plan.id, {
          status: 'ready', step: 5, error: null, content,
          start_date: content.roadmap.start, total_days: content.roadmap.days.length, sprint: days.sprint,
        });
        readAhead(plan.id, user.id, content);
        buildDrills(plan.id, user.id, content);
      })
      .catch((error) => {
        if (!(error instanceof PlanError)) console.error('plan build', plan.id, error.message);
        return patchPlan(plan.id, { status: 'failed', error: error instanceof PlanError ? error.message : 'Something went wrong while building your plan. Please try again.' });
      })
      .finally(() => {
        const s = ask.stats;
        console.log(`plan ${plan.id} ${input.kind}/${input.language}: ${s.calls} calls, ${s.input}+${s.output} tokens, $${s.cost.toFixed(4)}, ${((Date.now() - started) / 1000).toFixed(0)} s`);
      });
  }

  /** GET /v1/plans/:id */
  async function get(req, res, id) {
    const user = await currentUser(req.headers.authorization);
    if (!user?.id) return json(res, 401, { error: 'unauthorized' });
    if (!UUID.test(id)) return json(res, 404, { error: 'not_found' });
    const [row] = await rest(`/rest/v1/plans?select=id,status,step,error,content,updated_at&id=eq.${id}&user_id=eq.${user.id}`);
    if (!row) return json(res, 404, { error: 'not_found' });
    if (row.status === 'building' && Date.now() - Date.parse(row.updated_at) > STALE_MS) {
      row.status = 'failed'; row.error = 'Building your plan was interrupted. Please try again.';
      await patchPlan(id, { status: row.status, error: row.error });
    }
    return json(res, 200, { id: row.id, status: row.status, step: row.step, error: row.error ?? null, content: row.status === 'ready' ? row.content : null });
  }

  /** On start: builds run inside this process, so any plan still "building" was cut off by a restart. */
  async function interrupted() {
    try {
      await rest('/rest/v1/plans?status=eq.building', { method: 'PATCH', headers: { prefer: 'return=minimal' },
        body: JSON.stringify({ status: 'failed', error: 'Building your plan was interrupted. Please try again.' }) });
    } catch (error) { console.error('plan sweep', error.message); }
  }

  /**
   * POST /v1/plans/:id/reschedule {minutesPerDay} — the same plan with a new daily time. Only the roadmap is
   * rebuilt (code, no AI): same start day and interview date, so finished days keep their place.
   */
  async function reschedule(req, res, id) {
    const user = await currentUser(req.headers.authorization);
    if (!user?.id) return json(res, 401, { error: 'unauthorized' });
    if (!UUID.test(id)) return json(res, 404, { error: 'not_found' });
    const { minutesPerDay } = await readBody(req, 1_000);
    const minutes = Number(minutesPerDay);
    if (!Number.isFinite(minutes) || minutes < 5 || minutes > 60) return json(res, 400, { error: 'bad_minutes' });
    const [row] = await rest(`/rest/v1/plans?select=id,status,content,goal_id&id=eq.${id}&user_id=eq.${user.id}`);
    if (!row) return json(res, 404, { error: 'not_found' });
    if (row.status !== 'ready' || !row.content) return json(res, 409, { error: 'not_ready' });
    const c = row.content;
    const roadmap = roadmapWithAdvice({
      today: c.roadmap.start, interviewDate: c.roadmap.interviewDate, minutesPerDay: minutes,
      topics: c.topics, questions: c.questions, lessons: c.lessons, seed: seedFrom(id),
    });
    const content = { ...c, roadmap };
    await rest(`/rest/v1/plans?id=eq.${id}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ content, total_days: roadmap.days.length }) });
    await rest(`/rest/v1/goals?id=eq.${row.goal_id}`, { method: 'PATCH', headers: { prefer: 'return=minimal' }, body: JSON.stringify({ minutes_per_day: roadmap.minutesPerDay }) }).catch(() => {});
    return json(res, 200, { id, status: 'ready', step: 5, error: null, content });
  }

  return { create, get, reschedule, interrupted, getDrills, buildDrills, getReading, deepDive, notes };
}

