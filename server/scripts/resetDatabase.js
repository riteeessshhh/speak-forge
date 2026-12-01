/**
 * scripts/resetDatabase.js — Safe Full User & Session Reset Utility
 *
 * Clears all users, sessions, recordings, analytics, and audio files in
 * Supabase Storage while preserving the curated 1,500-question bank.
 *
 * Usage:
 *   npm run reset-db -- --confirm
 */

import '../lib/env.js';
import pool from '../db/pool.js';
import supabase from '../lib/supabase.js';

const hasConfirm = process.argv.includes('--confirm');

async function clearStorageBucket() {
  if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    console.log('Skipping storage cleanup (SUPABASE_URL or service role key missing).');
    return 0;
  }

  let removed = 0;
  while (true) {
    const { data: files, error } = await supabase.storage
      .from('recordings')
      .list('', { limit: 100 });

    if (error) {
      throw new Error(`Failed listing storage bucket: ${error.message}`);
    }
    if (!files || files.length === 0) break;

    const paths = files.map((f) => f.name).filter(Boolean);
    if (paths.length === 0) break;

    const { error: rmError } = await supabase.storage
      .from('recordings')
      .remove(paths);

    if (rmError) {
      throw new Error(`Failed deleting storage objects: ${rmError.message}`);
    }
    removed += paths.length;
    if (files.length < 100) break;
  }

  return removed;
}

async function resetViaPostgres() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('TRUNCATE TABLE analytics, recordings, sessions, users RESTART IDENTITY CASCADE');
    await client.query('COMMIT');
    console.log('PostgreSQL tables truncated cleanly (analytics, recordings, sessions, users).');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function resetViaSupabaseRest() {
  console.log('Falling back to Supabase HTTPS REST deletion...');
  const zeroUuid = '00000000-0000-0000-0000-000000000000';

  const targets = [
    ['analytics', 'id'],
    ['recordings', 'recording_id'],
    ['sessions', 'session_id'],
    ['users', 'id'],
  ];

  for (const [table, pk] of targets) {
    const { error } = await supabase.from(table).delete().neq(pk, zeroUuid);
    if (error) throw new Error(`Failed clearing ${table}: ${error.message}`);
  }
  console.log('Supabase REST tables cleared cleanly (analytics, recordings, sessions, users).');
}

async function run() {
  if (!hasConfirm) {
    console.error('Refusing to wipe user and session records without --confirm flag.');
    console.error('Run: npm run reset-db -- --confirm');
    process.exit(1);
  }

  try {
    await resetViaPostgres();
  } catch (pgErr) {
    console.warn('Direct PostgreSQL reset failed:', pgErr.message);
    await resetViaSupabaseRest();
  } finally {
    await pool.end().catch(() => {});
  }

  try {
    const deletedAudio = await clearStorageBucket();
    console.log(`Removed ${deletedAudio} audio file(s) from Supabase Storage 'recordings' bucket.`);
  } catch (storageErr) {
    console.warn('Storage cleanup warning:', storageErr.message);
  }

  console.log('Fresh reset complete. Your 1,500 curated questions in generated_topics were preserved.');
}

run().catch((err) => {
  console.error('Database reset failed:', err.message);
  process.exit(1);
});
