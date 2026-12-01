/**
 * scripts/seedTopics.js — CLI Question Bank Seeder (`npm run seed`)
 *
 * Uses direct PostgreSQL pool by default, and falls back cleanly to Supabase
 * HTTPS service-role client if direct Postgres DNS/IPv4 is unreachable locally.
 */

import '../lib/env.js';
import pool from '../db/pool.js';
import supabase from '../lib/supabase.js';
import { loadCuratedQuestions, seedCuratedTopics } from '../db/seedTopics.js';

async function seedViaSupabaseRest(questions) {
  console.log('Falling back to Supabase HTTPS REST API seeding...');

  const { error: delErr } = await supabase
    .from('generated_topics')
    .delete()
    .not('track_name', 'in', '("Technical","Situational","Unscripted")');

  if (delErr) {
    console.warn('Legacy track cleanup warning:', delErr.message);
  }

  const chunkSize = 250;
  for (let i = 0; i < questions.length; i += chunkSize) {
    const chunk = questions.slice(i, i + chunkSize).map((q) => ({
      track_name: q.track,
      difficulty: q.difficulty,
      topic_text: q.text,
      is_behavioral: Boolean(q.isBehavioral),
      is_used: false,
    }));

    const { error } = await supabase
      .from('generated_topics')
      .upsert(chunk, { onConflict: 'topic_text' });

    if (error) {
      throw new Error(`Supabase chunk ${i}-${i + chunk.length} failed: ${error.message}`);
    }
  }

  const { count, error: countErr } = await supabase
    .from('generated_topics')
    .select('*', { count: 'exact', head: true })
    .in('track_name', ['Technical', 'Situational', 'Unscripted']);

  if (countErr) throw new Error(countErr.message);
  return count;
}

async function run() {
  const questions = loadCuratedQuestions();
  console.log(`Loaded ${questions.length} curated questions.`);

  try {
    const result = await seedCuratedTopics(pool);
    console.log(
      result.seeded
        ? `PostgreSQL seeded successfully (${result.total} questions).`
        : `PostgreSQL already holds ${result.total} curated questions.`
    );
  } catch (pgErr) {
    console.warn('Direct PostgreSQL pool failed:', pgErr.message);
    if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
      throw pgErr;
    }
    const total = await seedViaSupabaseRest(questions);
    console.log(`Supabase REST seeded/verified successfully (${total} curated questions in DB).`);
  } finally {
    await pool.end().catch(() => {});
  }
}

run().catch((err) => {
  console.error('Seed failed:', err.message);
  process.exit(1);
});
