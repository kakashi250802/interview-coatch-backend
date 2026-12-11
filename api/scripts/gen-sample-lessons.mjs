// Rewrites the sample plan's lessons with the current lessons prompt (real AI calls, on a machine with the AI env).
// Usage (from backend/api): node scripts/gen-sample-lessons.mjs <parts.json in> <lessons.json out>
import { readFileSync, writeFileSync } from 'node:fs';
import { runStep, groupTopics } from '../plan.mjs';
import { lessonsPrompt } from '../plan-prompts.mjs';
import { checkLessons } from '../plan-schema.mjs';
import { chat, parseJSON, costOf } from '../llm.mjs';

const [inPath, outPath] = process.argv.slice(2);
const parts = JSON.parse(readFileSync(inPath, 'utf8'));
const { meta, brief, topics } = parts;
const input = {
  kind: meta.kind, language: meta.language, interviewLanguage: meta.interviewLanguage ?? 'en', today: meta.start,
  goal: { title: brief.title, organization: brief.organization }, profileText: '',
};
const language = { learner: input.language, interview: input.interviewLanguage };
let cost = 0;
const ask = async (kind, messages) => {
  const reply = await chat(messages, { maxTokens: 12_000, temperature: 0.4, timeoutMs: 240_000, long: true });
  cost += costOf(reply.usage ?? {}, { model: reply.model });
  return { parsed: reply.finish === 'length' ? null : parseJSON(reply.text), usage: reply.usage, problem: reply.finish === 'length' ? 'the reply was cut off' : null };
};
const started = Date.now();
const groups = groupTopics(topics, Math.ceil(topics.length / 2));
const done = await Promise.all(groups.map((g) => runStep(ask, 'plan_lessons', lessonsPrompt(input, brief, g), (x) => checkLessons(x, language, g.map((t) => t.id)))));
const lessons = topics.map((t) => done.flat().find((l) => l.topic === t.id)).filter(Boolean).map(({ id, ...l }) => l);
writeFileSync(outPath, JSON.stringify(lessons, null, 1));
console.log(`lessons ${lessons.length}/${topics.length}, $${cost.toFixed(3)}, ${Math.round((Date.now() - started) / 1000)}s`);
