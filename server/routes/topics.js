/**
 * routes/topics.js — Zero-Token Database Question Selector
 *
 * POST /        (mounted at /api/generate-topic) — serves curated DB topics with zero LLM calls
 * GET  /stats   (mounted at /api/generate-topic/stats) — verifies arena/difficulty distribution
 */

import { Router } from 'express';
import rateLimit from 'express-rate-limit';
import { log } from '../lib/logger.js';
import pool from '../db/pool.js';
import { verifyToken } from '../middleware/auth.js';
import { validate } from '../middleware/validate.js';
import { topicSchema } from '../schemas/index.js';
import { loadCuratedQuestions } from '../db/seedTopics.js';
import {
  getUnseenTopic,
  getLruTopic,
  getRandomTopic,
  markTopicUsed,
} from '../db/queries.js';

const router = Router();

const topicLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { error: 'Too many topic requests. Please slow down.' },
  standardHeaders: true,
  legacyHeaders: false,
});

function pickInMemoryFallback(track, difficulty) {
  const bank = loadCuratedQuestions().filter(
    (q) => q.track === track && q.difficulty === difficulty
  );
  if (bank.length === 0) return null;
  return bank[Math.floor(Math.random() * bank.length)];
}

/**
 * POST /
 * Selects a question purely from the 1,500-question PostgreSQL bank:
 * 1) Never completed by this user (checks full lifetime session history)
 * 2) Once all questions in (track, difficulty) are completed: Least Recently Completed (MAX(created_at) ASC)
 * 3) Fallback only if DB has no matching rows
 */
router.post('/', verifyToken, topicLimiter, validate(topicSchema), async (req, res) => {
  const { track, difficulty, excludeTopic } = req.validated;
  const userId = req.user.id;

  log.info(`Selecting DB question: ${track} (${difficulty}) | User: ${userId}`);

  let client = null;
  try {
    client = await pool.connect();

    let topic = null;
    let selectionMode = 'unseen';

    if (userId) {
      topic = await getUnseenTopic(client, track, difficulty, userId, excludeTopic || null);
      if (!topic) {
        topic = await getLruTopic(client, track, difficulty, userId);
        selectionMode = 'least-recent';
      }
    }

    if (!topic) {
      topic = await getRandomTopic(client, track, difficulty);
      selectionMode = 'random';
    }

    if (topic) {
      await markTopicUsed(client, topic.id);
      return res.json({
        topic: topic.topic_text,
        track,
        difficulty,
        isBehavioral: topic.is_behavioral || false,
        source: 'database',
        selectionMode,
      });
    }
  } catch (error) {
    log.warn(`DB topic lookup unavailable (${error.message}). Using server question bank.`);
  } finally {
    if (client) client.release();
  }

  const fallback = pickInMemoryFallback(track, difficulty);
  if (fallback) {
    return res.json({
      topic: fallback.text,
      track,
      difficulty,
      isBehavioral: fallback.isBehavioral || false,
      source: 'curated-bank',
    });
  }

  return res.status(404).json({ error: `No questions found for ${track}/${difficulty}.` });
});

/**
 * GET /stats
 * Returns topic counts grouped by arena & difficulty directly from PostgreSQL.
 */
router.get('/stats', verifyToken, async (req, res) => {
  let client = null;
  try {
    client = await pool.connect();
    const result = await client.query(
      `SELECT track_name, difficulty, COUNT(*)::int AS count
       FROM generated_topics
       WHERE track_name IN ('Technical', 'Situational', 'Unscripted')
       GROUP BY track_name, difficulty
       ORDER BY track_name, difficulty`
    );
    return res.json({ source: 'database', breakdown: result.rows });
  } catch (err) {
    log.warn(`Topic stats DB unavailable (${err.message})`);
    return res.status(503).json({ error: 'Database unavailable.' });
  } finally {
    if (client) client.release();
  }
});

export default router;
