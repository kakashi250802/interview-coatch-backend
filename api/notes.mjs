// Study notes: what a learner is not sure of (quiz weak points, gaps Alex heard in the interview) turned into a
// short, easy-to-remember study sheet with real, checked citations. One Claude call with web search; every cited
// URL must be one the searches actually returned, so a citation is never invented.
import { header, guard, languageName } from './plan-prompts.mjs';

export const NOTES = { maxPoints: 8, maxUses: 6 };

const str = (v, max = 3000) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const arr = (v) => (Array.isArray(v) ? v : []);

/** The app's list of points: [{topic, point, detail, question}] → checked. */
export function parsePoints(body, content) {
  const names = Object.fromEntries(arr(content?.topics).map((t) => [t.id, t.name]));
  const seen = new Set();
  return arr(body?.points).map((p) => ({
    topic: names[str(p?.topic, 60)] ?? '', point: str(p?.point, 200), detail: str(p?.detail, 400), question: str(p?.question, 400),
  })).filter((p) => {
    const key = p.point.toLowerCase();
    if (!p.point || seen.has(key)) return false;
    seen.add(key); return true;
  }).slice(0, NOTES.maxPoints);
}

export function notesPrompt(content, points) {
  const c = { kind: content.kind, language: content.language, interviewLanguage: content.interviewLanguage };
  const learner = languageName(c.language);
  const b = content.brief ?? {};
  return {
    system: `${header(c)}
Task: the learner is not sure about the points below (from their quiz and from a mock interview). Write a study sheet that
makes each point clear and easy to remember, backed by real sources.
- First use web_search to find reliable sources for each point: official documentation, standards bodies, laws and regulators,
  textbooks, universities, and well-known professional publications. Avoid forums, content farms and AI-written pages.
- Then write the sheet in ${learner}, for someone preparing for this interview. Keep professional terms as the interviewer says them.
- For each point: name (2-6 words); core (the key idea in ONE plain sentence); explain (2-3 short paragraphs: what it is, why it
  works this way, how to use it; put citation markers like [1] or [2][3] right after the claims they support); keyPoints (3-5
  bullets to remember); example (a worked example, mini case, or a model sentence the learner could say in the interview,
  in ${languageName(c.interviewLanguage)} when it is a sentence to say); remember (one memory hook: an analogy, a short rule or an
  acronym); mistakes (1-3 common mistakes); sources (the numbers of the sources this point uses).
- Every factual claim needs a source number. Only cite pages you actually found with web_search, with their exact URL.
  Do not invent sources, titles or URLs. If no reliable source supports something, leave it out.
Return only {"title":string,"intro":string,"points":[{"name":string,"core":string,"explain":string,"keyPoints":[string],
"example":string,"remember":string,"mistakes":[string],"sources":[int]}],"recap":[string],
"sources":[{"n":int,"title":string,"publisher":string,"url":string}]}.
intro: 1-2 sentences. recap: one line per point, the thing to remember. ${guard}`,
    user: JSON.stringify({ role: b.title, organization: b.organization, points }),
  };
}

const norm = (u) => { try { const x = new URL(u); return `${x.host.replace(/^www\./, '')}${x.pathname.replace(/\/$/, '')}`; } catch { return ''; } };

/**
 * Keeps only sources whose URL the searches returned, renumbers them 1…n, rewrites the [n] markers and drops
 * markers of removed sources. Null when nothing usable is left.
 */
export function checkNotes(raw, foundUrls) {
  if (!raw || typeof raw !== 'object') return null;
  const found = new Set(arr(foundUrls).map(norm));
  const kept = arr(raw.sources).filter((s) => Number.isInteger(Number(s?.n)) && found.has(norm(str(s?.url, 600))) && /^https:\/\//.test(str(s?.url, 600)));
  const map = new Map(kept.map((s, i) => [Number(s.n), i + 1]));
  const remark = (text) => text.replace(/\[(\d+)\]/g, (_, n) => (map.has(Number(n)) ? `[${map.get(Number(n))}]` : '')).replace(/[ \t]+([.,;:])/g, '$1');
  const points = arr(raw.points).map((p) => ({
    name: str(p?.name, 100), core: remark(str(p?.core, 400)), explain: remark(str(p?.explain, 3000)),
    keyPoints: arr(p?.keyPoints).map((k) => remark(str(k, 300))).filter(Boolean).slice(0, 6),
    example: remark(str(p?.example, 1200)), remember: remark(str(p?.remember, 400)),
    mistakes: arr(p?.mistakes).map((m) => remark(str(m, 300))).filter(Boolean).slice(0, 4),
    sources: [...new Set(arr(p?.sources).map(Number).filter((n) => map.has(n)).map((n) => map.get(n)))],
  })).filter((p) => p.name && p.core && p.explain);
  if (!points.length || !kept.length) return null;
  return {
    title: str(raw.title, 160) || points[0].name, intro: remark(str(raw.intro, 600)), points,
    recap: arr(raw.recap).map((r) => remark(str(r, 300))).filter(Boolean).slice(0, 10),
    sources: kept.map((s, i) => ({ n: i + 1, title: str(s.title, 200) || norm(s.url), publisher: str(s.publisher, 100), url: str(s.url, 600) })),
  };
}

/** Builds the sheet. `search(messages)` is llm.mjs `searchChat` (injected for tests). */
export async function buildNotes(content, points, { search, parse }) {
  const p = notesPrompt(content, points);
  const reply = await search([{ role: 'system', content: p.system }, { role: 'user', content: p.user }], { maxUses: NOTES.maxUses });
  let raw = null;
  if (reply.finish === 'stop') { try { raw = parse(reply.text); } catch { raw = null; } }
  return { notes: checkNotes(raw, reply.urls), reply };
}
