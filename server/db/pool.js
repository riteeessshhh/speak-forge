/**
 * pool.js — PostgreSQL Connection Pool (Production Hardened)
 */

import pg from 'pg';
import { seedCuratedTopics } from './seedTopics.js';

const { Pool } = pg;

// URL encode the password part of the connection string if it has special characters like '@'
const rawConnectionString = process.env.DATABASE_URL || '';
let connectionString = rawConnectionString;

if (rawConnectionString.includes('@') && rawConnectionString.indexOf('@') !== rawConnectionString.lastIndexOf('@')) {
  // If there are multiple @ symbols, we need to encode the password section
  try {
    const parts = rawConnectionString.split('@');
    const hostPart = parts.pop();
    const authAndPrefix = parts.join('@');
    const prefix = 'postgresql://';
    const authPart = authAndPrefix.startsWith(prefix) ? authAndPrefix.slice(prefix.length) : authAndPrefix;
    
    const [user, ...passwordParts] = authPart.split(':');
    const password = passwordParts.join(':');
    
    connectionString = `postgresql://${user}:${encodeURIComponent(password)}@${hostPart}`;
  } catch (e) {
    console.error('Failed to pre-parse DATABASE_URL, using raw string');
  }
}

const pool = new Pool({
  connectionString,
  ssl: connectionString.includes('localhost') ? false : { rejectUnauthorized: false },
  connectionTimeoutMillis: 20000,
  // Force IPv4 only in production (Render) while allowing dual-stack/IPv6 on local Windows
  ...(process.env.NODE_ENV === 'production' ? { family: 4 } : {}),
});

pool.on('error', (err) => {
  console.error('Unexpected error on idle database client:', err.message);
});

let schemaUpgraded = false;
let upgradeInFlight = null;

/**
 * Idempotently ensures acoustic & pacing analytics columns exist on live DBs
 * without breaking backwards compatibility with earlier MVP rows.
 */
export async function ensureSchemaUpgrades() {
  if (schemaUpgraded) return;
  if (upgradeInFlight) return upgradeInFlight;

  upgradeInFlight = (async () => {
    try {
      await pool.query(`
        ALTER TABLE analytics
          ADD COLUMN IF NOT EXISTS depth_score NUMERIC(3,1),
          ADD COLUMN IF NOT EXISTS delivery_score NUMERIC(3,1),
          ADD COLUMN IF NOT EXISTS overall_score NUMERIC(3,1),
          ADD COLUMN IF NOT EXISTS wpm INTEGER,
          ADD COLUMN IF NOT EXISTS filler_density NUMERIC(4,1),
          ADD COLUMN IF NOT EXISTS pause_count INTEGER NOT NULL DEFAULT 0;
        CREATE INDEX IF NOT EXISTS idx_sessions_user_topic ON sessions(user_id, topic_text);
      `);
      await seedCuratedTopics(pool);
      schemaUpgraded = true;
    } catch (err) {
      console.warn('Non-fatal schema upgrade check failed:', err.message);
    } finally {
      upgradeInFlight = null;
    }
  })();

  return upgradeInFlight;
}

export default pool;
