// Writes the bundled sample reading (real AI call). Usage: node scripts/gen-sample-reading.mjs <sample-plan.json> <topic> <out.json>
import { readFileSync, writeFileSync } from 'node:fs';
import { readingPrompt, checkReading } from '../review.mjs';
import { chat, parseJSON, costOf } from '../llm.mjs';

const [planPath, topicId, outPath] = process.argv.slice(2);
const content = JSON.parse(readFileSync(planPath, 'utf8'));
const topic = content.topics.find((t) => t.id === topicId);
const prompt = readingPrompt(content, topic, 'knowledge');
const started = Date.now();
const reply = await chat([{ role: 'system', content: prompt.system }, { role: 'user', content: prompt.user }], { long: true, timeoutMs: 600_000 });
const reading = checkReading(parseJSON(reply.text), topicId);
if (!reading) { console.error('invalid reading'); process.exit(1); }
writeFileSync(outPath, JSON.stringify(reading, null, 1));
console.log(`${reading.minutes} min, ${reading.sections.filter((s) => s.visual).length} visuals, $${costOf(reply.usage, { model: reply.model }).toFixed(3)}, ${Math.round((Date.now() - started) / 1000)}s`);
