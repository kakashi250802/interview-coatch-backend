// Scores a few sample answers with the score prompt (real AI calls). Usage: node scripts/try-score.mjs
import { prompts } from '../prompts.mjs';
import { chat, parseJSON } from '../llm.mjs';

const samples = [
  { question: 'Hãy kể về một lần bạn gặp một khách hàng rất tức giận. Bạn đã làm gì?',
    transcript: 'Lúc đó khách hàng chửi tôi nên tôi rất bực, thật ra tôi chỉ muốn đánh cho ông ta một trận, nhưng rồi tôi gác máy.' },
  { question: 'Tell me about a time you improved retention.',
    transcript: 'In Q3 I owned 40 mid-market accounts. Usage data showed 12 had not finished onboarding, so I ran weekly calls with each, built a checklist, and 10 of the 12 renewed. Gross retention went from 84% to 91% that year.' },
];
for (const s of samples) {
  const t = Date.now();
  const reply = await chat([{ role: 'system', content: prompts.score },
    { role: 'user', content: JSON.stringify({ ...s, fluency: { wpm: 120, fillers: 1, longPauses: 0 }, feedbackLanguage: 'Vietnamese ("vi")', answerLanguage: 'same as question' }) }],
    { maxTokens: 900, temperature: 0 });
  console.log(`${Date.now() - t} ms`, JSON.stringify(parseJSON(reply.text)));
}
