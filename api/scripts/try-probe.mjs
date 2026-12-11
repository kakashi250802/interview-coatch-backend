// Times the probe prompt on a few sample answers (real AI calls). Usage: node scripts/try-probe.mjs
import { prompts } from '../prompts.mjs';
import { chat, parseJSON } from '../llm.mjs';

const samples = [
  { question: 'Hãy kể về một lần bạn gặp một khách hàng rất tức giận. Bạn đã làm gì?',
    transcript: 'Lúc đó khách hàng chửi tôi nên tôi rất bực, thật ra tôi chỉ muốn đánh cho ông ta một trận, nhưng rồi tôi gác máy.' },
  { question: 'Tell me about a time you improved retention.',
    transcript: 'I improved retention a lot at my last company by working with the team on onboarding.' },
  { question: 'Tell me about a time you improved retention.',
    transcript: 'In Q3 I owned 40 mid-market accounts. Usage data showed 12 had not finished onboarding, so I ran weekly calls with each, built a checklist, and 10 of the 12 renewed. Gross retention went from 84% to 91% that year, and I shared the checklist with the team.' },
];
for (const s of samples) {
  const t = Date.now();
  const reply = await chat([{ role: 'system', content: prompts.probe },
    { role: 'user', content: JSON.stringify({ role: 'Customer Success Manager', topic: 'Difficult customers', ...s, asked: [] }) }],
    { maxTokens: 220, temperature: 0.3 });
  console.log(`${Date.now() - t} ms`, JSON.stringify(parseJSON(reply.text)), reply.usage);
}
