import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseTranscribe, mapTranscript, transcribe } from './stt.mjs';

test('parseTranscribe checks the audio and shortens the language to ISO-639-1', () => {
  assert.equal(parseTranscribe({}).error, 'bad_audio');
  assert.equal(parseTranscribe({ audio: 'not base64!' }).error, 'bad_audio');
  const ok = parseTranscribe({ audio: 'AAAA\nBBBB', format: 'm4a', language: 'zh-Hans', prompt: '  Tell me  ' });
  assert.deepEqual(ok, { audio: 'AAAABBBB', format: 'm4a', language: 'zh', prompt: 'Tell me' });
  assert.equal(parseTranscribe({ audio: 'AAAA', format: 'exe' }).format, 'm4a');
});

test('mapTranscript keeps words with timings', () => {
  const out = mapTranscript({ text: ' Hello there ', duration: 3.2, words: [{ word: 'Hello', start: 0.1, end: 0.5 }, { word: '', start: 1, end: 2 }, { word: 'there', start: 0.6, end: 1 }] });
  assert.deepEqual(out, { text: 'Hello there', duration: 3.2, words: [{ w: 'Hello', start: 0.1, end: 0.5 }, { w: 'there', start: 0.6, end: 1 }] });
});

test('transcribe asks for word timestamps and no data collection', async () => {
  let sent;
  const fetchImpl = async (_url, init) => { sent = JSON.parse(init.body); return { ok: true, json: async () => ({ text: 'hi', words: [] }) }; };
  const out = await transcribe({ audio: 'AAAA', format: 'm4a', language: 'ja' }, { fetchImpl });
  assert.equal(out.text, 'hi');
  assert.equal(sent.response_format, 'verbose_json');
  assert.deepEqual(sent.timestamp_granularities, ['word']);
  assert.equal(sent.provider.data_collection, 'deny');
  assert.equal(sent.language, 'ja');
});
