import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { loadCuratedQuestions } from '../db/seedTopics.js';
import { getUnseenTopic, getLruTopic } from '../db/queries.js';
import { topicSchema } from '../schemas/index.js';

test('curated question bank has exact 500 per arena (200 easy, 200 medium, 100 hard) and zero duplicates', () => {
  const serverQuestions = loadCuratedQuestions();
  const clientRaw = fs.readFileSync(new URL('../../client/src/data/questions.json', import.meta.url), 'utf8');
  const clientQuestions = JSON.parse(clientRaw);

  assert.equal(serverQuestions.length, 1500);
  assert.deepEqual(serverQuestions, clientQuestions);

  const counts = {};
  const uniqueNormalized = new Set();

  for (const q of serverQuestions) {
    const key = `${q.track}:${q.difficulty}`;
    counts[key] = (counts[key] || 0) + 1;

    const norm = q.text.trim().toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
    assert.ok(!uniqueNormalized.has(norm), `Duplicate question found: ${q.text}`);
    uniqueNormalized.add(norm);
  }

  for (const track of ['Technical', 'Situational', 'Unscripted']) {
    assert.equal(counts[`${track}:easy`], 200, `${track} easy count`);
    assert.equal(counts[`${track}:medium`], 200, `${track} medium count`);
    assert.equal(counts[`${track}:hard`], 100, `${track} hard count`);
  }
  assert.equal(uniqueNormalized.size, 1500);
});

test('topicSchema strictly enforces the 3 new arenas and rejects deprecated arenas', () => {
  for (const track of ['Technical', 'Situational', 'Unscripted']) {
    const parsed = topicSchema.safeParse({ track, difficulty: 'medium' });
    assert.equal(parsed.success, true);
  }

  for (const legacyTrack of ['Tech & CS', 'Interview Prep', 'Hot Takes', 'Creative Pitch', 'True Random']) {
    const parsed = topicSchema.safeParse({ track: legacyTrack, difficulty: 'medium' });
    assert.equal(parsed.success, false);
  }

  const withExclude = topicSchema.safeParse({
    track: 'Technical',
    difficulty: 'easy',
    excludeTopic: 'What is TCP?',
  });
  assert.equal(withExclude.success, true);
});

test('getUnseenTopic checks full lifetime sessions without 12h expiry and getLruTopic orders by MAX(created_at)', async () => {
  const captured = [];
  const spyClient = {
    async query(sql, params) {
      captured.push({ sql, params });
      return { rows: [{ id: '1', topic_text: 'Sample', is_behavioral: false }] };
    },
  };

  await getUnseenTopic(spyClient, 'Technical', 'easy', 'user-1', 'Skipped Prompt');
  await getLruTopic(spyClient, 'Technical', 'easy', 'user-1');

  assert.match(captured[0].sql, /NOT EXISTS/i);
  assert.doesNotMatch(captured[0].sql, /INTERVAL/i);
  assert.deepEqual(captured[0].params, ['Technical', 'easy', 'user-1', 'Skipped Prompt']);

  assert.match(captured[1].sql, /GROUP BY/i);
  assert.match(captured[1].sql, /ORDER BY MAX\(s\.created_at\) ASC/i);
  assert.deepEqual(captured[1].params, ['Technical', 'easy', 'user-1']);
});
