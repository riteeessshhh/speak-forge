/**
 * routes/analytics.js — Analytics & Session Replay Routes
 * 
 * GET /summary           (mounted at /api/analytics)
 * GET /sessions/:id      (returns full recording, transcript, breakdown & topic attempts)
 */

import { Router } from 'express';
import { log } from '../lib/logger.js';
import pool from '../db/pool.js';
import { getPlayableAudioUrl } from '../lib/supabase.js';
import { verifyToken } from '../middleware/auth.js';
import {
  getRecentSessions,
  getAnalyticsSummary,
  getSessionDetail,
  getAttemptsByTopic,
} from '../db/queries.js';

const router = Router();
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * GET /summary
 * Returns up to 20 recent sessions and aggregate summary metrics.
 */
router.get('/summary', verifyToken, async (req, res) => {
  const userId = req.user.id;
  let client;
  try {
    client = await pool.connect();
    const sessions = await getRecentSessions(client, userId);
    const summary = await getAnalyticsSummary(client, userId);

    res.json({
      sessions,
      summary
    });
  } catch (err) {
    log.error('Analytics fetch error:', err.message);
    res.status(500).json({ error: 'Failed to fetch analytics.' });
  } finally {
    if (client) client.release();
  }
});

/**
 * GET /sessions/:sessionId
 * Fetches full recording audio URL, transcript, telemetry breakdown, and all
 * user attempts on the same prompt for before/after comparison.
 */
router.get('/sessions/:sessionId', verifyToken, async (req, res) => {
  const { sessionId } = req.params;
  if (!UUID_REGEX.test(sessionId)) {
    return res.status(400).json({ error: 'Invalid session ID format.' });
  }

  const userId = req.user.id;
  let client;
  try {
    client = await pool.connect();
    const detail = await getSessionDetail(client, sessionId, userId);
    if (!detail) {
      return res.status(404).json({ error: 'Session not found.' });
    }

    const attempts = await getAttemptsByTopic(client, userId, detail.topic_text);
    const playableUrl = await getPlayableAudioUrl(detail.s3_url);

    res.json({
      session: {
        sessionId: detail.session_id,
        track: detail.track_name,
        difficulty: detail.difficulty,
        topic: detail.topic_text,
        createdAt: detail.created_at,
      },
      recording: {
        s3Url: playableUrl,
        transcript: detail.transcript,
        analysis: detail.analysis_json,
      },
      attempts,
    });
  } catch (err) {
    log.error('Session detail fetch error:', err.message);
    res.status(500).json({ error: 'Failed to load session replay.' });
  } finally {
    if (client) client.release();
  }
});

export default router;
