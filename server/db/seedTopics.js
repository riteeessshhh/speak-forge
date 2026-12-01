/**
 * db/seedTopics.js — Idempotent Bulk Seeder for the 1,500-Question Bank
 *
 * Ensures PostgreSQL `generated_topics` holds the curated 1,500 questions
 * across Technical, Situational, and Unscripted (200 easy / 200 medium / 100 hard each)
 * without calling any external AI API.
 */

import fs from 'node:fs';

let cachedQuestions = null;

export function loadCuratedQuestions() {
  if (!cachedQuestions) {
    const raw = fs.readFileSync(new URL('../data/questions.json', import.meta.url), 'utf8');
    cachedQuestions = JSON.parse(raw);
  }
  return cachedQuestions;
}

/**
 * Seeds curated questions into PostgreSQL using a single batch UNNEST upsert.
 * Leaves historical user `sessions` completely untouched.
 */
export async function seedCuratedTopics(pool) {
  const questions = loadCuratedQuestions();

  const countRes = await pool.query(
    `SELECT COUNT(*)::int AS cnt
     FROM generated_topics
     WHERE track_name IN ('Technical', 'Situational', 'Unscripted')`
  );

  if ((countRes.rows[0]?.cnt || 0) >= questions.length) {
    return { seeded: false, total: countRes.rows[0].cnt };
  }

  const tracks = questions.map((q) => q.track);
  const difficulties = questions.map((q) => q.difficulty);
  const texts = questions.map((q) => q.text);
  const behaviors = questions.map((q) => Boolean(q.isBehavioral));

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Clear deprecated legacy tracks from question pool (never affects `sessions` history)
    await client.query(
      `DELETE FROM generated_topics
       WHERE track_name NOT IN ('Technical', 'Situational', 'Unscripted')`
    );

    await client.query(
      `INSERT INTO generated_topics (track_name, difficulty, topic_text, is_behavioral, is_used)
       SELECT track_name, difficulty, topic_text, is_behavioral, FALSE
       FROM UNNEST($1::text[], $2::text[], $3::text[], $4::boolean[])
         AS t(track_name, difficulty, topic_text, is_behavioral)
       ON CONFLICT (topic_text) DO UPDATE
         SET track_name = EXCLUDED.track_name,
             difficulty = EXCLUDED.difficulty,
             is_behavioral = EXCLUDED.is_behavioral`,
      [tracks, difficulties, texts, behaviors]
    );

    await client.query('COMMIT');
    return { seeded: true, total: questions.length };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}
