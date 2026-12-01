/**
 * queries.js — Named Database Query Functions
 * 
 * All parameterized SQL queries as reusable functions.
 * Each function accepts a pool client and returns query results.
 */

import pool from './pool.js';

/* ── USER QUERIES ── */

export const findUserByEmail = async (client, email) => {
  const result = await client.query(
    'SELECT id, email, password_hash, created_at FROM users WHERE email = $1',
    [email.toLowerCase()]
  );
  return result.rows[0] || null;
};

export const createUser = async (client, email, passwordHash) => {
  const result = await client.query(
    'INSERT INTO users(email, password_hash) VALUES($1, $2) RETURNING id, email, created_at',
    [email.toLowerCase(), passwordHash]
  );
  return result.rows[0];
};

export const findUserById = async (client, id) => {
  const result = await client.query(
    'SELECT id, email, created_at FROM users WHERE id = $1',
    [id]
  );
  return result.rows[0] || null;
};

/* ── TOPIC QUERIES ── */

export const countCachedTopics = async (client, track, difficulty) => {
  const result = await client.query(
    'SELECT COUNT(*) FROM generated_topics WHERE track_name = $1 AND difficulty = $2',
    [track, difficulty]
  );
  return parseInt(result.rows[0].count);
};

export const getUnseenTopic = async (client, track, difficulty, userId, excludeTopic = null) => {
  const result = await client.query(
    `SELECT g.id, g.topic_text, g.is_behavioral
     FROM generated_topics g
     WHERE g.track_name = $1
       AND g.difficulty = $2
       AND NOT EXISTS (
         SELECT 1
         FROM sessions s
         WHERE s.user_id = $3
           AND s.topic_text = g.topic_text
       )
     ORDER BY (g.topic_text = COALESCE($4, '')) ASC, RANDOM()
     LIMIT 1`,
    [track, difficulty, userId, excludeTopic]
  );
  return result.rows[0] || null;
};

export const getLruTopic = async (client, track, difficulty, userId) => {
  const result = await client.query(
    `SELECT g.id, g.topic_text, g.is_behavioral
     FROM generated_topics g
     INNER JOIN sessions s
       ON s.topic_text = g.topic_text
       AND s.user_id = $3
     WHERE g.track_name = $1
       AND g.difficulty = $2
     GROUP BY g.id, g.topic_text, g.is_behavioral
     ORDER BY MAX(s.created_at) ASC
     LIMIT 1`,
    [track, difficulty, userId]
  );
  return result.rows[0] || null;
};

export const getRandomTopic = async (client, track, difficulty) => {
  const result = await client.query(
    'SELECT id, topic_text, is_behavioral FROM generated_topics WHERE track_name = $1 AND difficulty = $2 ORDER BY RANDOM() LIMIT 1',
    [track, difficulty]
  );
  return result.rows[0] || null;
};

export const markTopicUsed = async (client, id) => {
  await client.query('UPDATE generated_topics SET is_used = true WHERE id = $1', [id]);
};

/* ── SESSION & RECORDING QUERIES ── */

export const insertSession = async (client, track, difficulty, topic, userId) => {
  const result = await client.query(
    `INSERT INTO sessions(track_name, difficulty, topic_text, user_id) 
     VALUES($1, $2, $3, $4) 
     RETURNING session_id`,
    [track, difficulty, topic, userId]
  );
  return result.rows[0].session_id;
};

export const insertRecording = async (client, sessionId, s3Url, transcript, analysisJson) => {
  const result = await client.query(
    `INSERT INTO recordings(session_id, s3_url, transcript, analysis_json) 
     VALUES($1, $2, $3, $4) 
     RETURNING recording_id`,
    [sessionId, s3Url, transcript, JSON.stringify(analysisJson)]
  );
  return result.rows[0].recording_id;
};

export const insertAnalytics = async (
  client,
  sessionId,
  userId,
  fillers,
  confidence,
  clarity,
  structure,
  wpm = null,
  fillerDensity = null,
  pauseCount = 0,
  depthScore = null,
  deliveryScore = null,
  overallScore = null
) => {
  await client.query(
    `INSERT INTO analytics(
       session_id, user_id, filler_word_count,
       confidence_score, clarity_score, structure_score,
       depth_score, delivery_score, overall_score,
       wpm, filler_density, pause_count
     )
     VALUES($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [
      sessionId, userId, fillers,
      confidence, clarity, structure,
      depthScore, deliveryScore, overallScore,
      wpm, fillerDensity, pauseCount,
    ]
  );
};

export const getLatestAttemptForTopic = async (client, userId, topicText) => {
  const result = await client.query(
    `SELECT s.session_id, s.created_at,
            a.filler_word_count, a.confidence_score, a.clarity_score, a.structure_score,
            a.depth_score, COALESCE(a.delivery_score, a.confidence_score) AS delivery_score,
            a.overall_score, a.wpm, a.filler_density, a.pause_count,
            COUNT(*) OVER ()::int AS prior_attempts
     FROM sessions s
     LEFT JOIN analytics a ON s.session_id = a.session_id
     WHERE s.user_id = $1 AND s.topic_text = $2
     ORDER BY s.created_at DESC
     LIMIT 1`,
    [userId, topicText]
  );
  return result.rows[0] || null;
};

/* ── ANALYTICS & REPLAY QUERIES ── */

export const getRecentSessions = async (client, userId) => {
  const result = await client.query(
    `WITH user_sessions AS (
       SELECT s.session_id, s.track_name, s.difficulty, s.topic_text, s.created_at,
              a.filler_word_count, a.confidence_score, a.clarity_score, a.structure_score,
              a.depth_score, COALESCE(a.delivery_score, a.confidence_score) AS delivery_score,
              a.overall_score, a.wpm, a.filler_density, a.pause_count,
              ROW_NUMBER() OVER (PARTITION BY s.topic_text ORDER BY s.created_at ASC)::int AS attempt_number,
              COUNT(*) OVER (PARTITION BY s.topic_text)::int AS total_topic_attempts
       FROM sessions s
       LEFT JOIN analytics a ON s.session_id = a.session_id
       WHERE s.user_id = $1
     )
     SELECT * FROM user_sessions
     ORDER BY created_at DESC
     LIMIT 20`,
    [userId]
  );
  return result.rows;
};

export const getAnalyticsSummary = async (client, userId) => {
  const result = await client.query(
    `SELECT 
       COUNT(*) as total_sessions,
       ROUND(AVG(a.confidence_score), 1) as avg_confidence,
       ROUND(AVG(COALESCE(a.delivery_score, a.confidence_score)), 1) as avg_delivery,
       ROUND(AVG(a.depth_score), 1) as avg_depth,
       ROUND(AVG(a.clarity_score), 1) as avg_clarity,
       ROUND(AVG(a.structure_score), 1) as avg_structure,
       ROUND(AVG(a.overall_score), 1) as avg_overall,
       ROUND(AVG(a.filler_word_count), 1) as avg_fillers,
       ROUND(AVG(NULLIF(a.wpm, 0)), 0) as avg_wpm,
       ROUND(AVG(a.filler_density), 1) as avg_filler_density
     FROM analytics a
     WHERE a.user_id = $1`,
    [userId]
  );
  return result.rows[0];
};

export const getSessionDetail = async (client, sessionId, userId) => {
  const result = await client.query(
    `SELECT s.session_id, s.track_name, s.difficulty, s.topic_text, s.created_at,
            r.recording_id, r.s3_url, r.transcript, r.analysis_json,
            a.filler_word_count, a.confidence_score, a.clarity_score, a.structure_score,
            a.depth_score, COALESCE(a.delivery_score, a.confidence_score) AS delivery_score,
            a.overall_score, a.wpm, a.filler_density, a.pause_count
     FROM sessions s
     INNER JOIN recordings r ON s.session_id = r.session_id
     LEFT JOIN analytics a ON s.session_id = a.session_id
     WHERE s.session_id = $1 AND s.user_id = $2
     LIMIT 1`,
    [sessionId, userId]
  );
  return result.rows[0] || null;
};

export const getAttemptsByTopic = async (client, userId, topicText) => {
  const result = await client.query(
    `SELECT s.session_id, s.created_at, s.difficulty,
            a.confidence_score, a.clarity_score, a.structure_score,
            a.depth_score, COALESCE(a.delivery_score, a.confidence_score) AS delivery_score,
            a.overall_score, a.filler_word_count, a.wpm, a.filler_density, a.pause_count
     FROM sessions s
     LEFT JOIN analytics a ON s.session_id = a.session_id
     WHERE s.user_id = $1 AND s.topic_text = $2
     ORDER BY s.created_at ASC`,
    [userId, topicText]
  );
  return result.rows;
};
