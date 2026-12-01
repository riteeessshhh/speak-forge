/**
 * routes/upload.js — Upload & 4-Pillar Interview Report Card Route
 *
 * PHASE 1: External calls (Supabase Storage, Groq Whisper verbose_json, DSP/NLP, Gemini rubric) — NO DB lock
 * PHASE 2: Short SQL transaction (session, recording, analytics) — DB held ~50ms
 */

import { Router } from 'express';
import multer from 'multer';
import { toFile } from 'groq-sdk';
import { log } from '../lib/logger.js';
import pool from '../db/pool.js';
import { uploadAudioWithRetry } from '../lib/supabase.js';
import { verifyToken } from '../middleware/auth.js';
import {
  groq,
  GROQ_EVAL_MODELS,
  evaluateWithGroq,
  withExponentialBackoff,
} from '../lib/ai.js';
import {
  calculateDeliveryMetrics,
  calculateNlpMetrics,
  buildInterviewReportCard,
} from '../lib/speechMetrics.js';
import {
  insertSession,
  insertRecording,
  insertAnalytics,
  getLatestAttemptForTopic,
} from '../db/queries.js';

const router = Router();
const storage = multer.memoryStorage();
const upload = multer({ storage });

const ARENA_RUBRIC_GUIDES = {
  Technical:
    'Technical Interview: Depth = accuracy, underlying mechanics, edge cases & trade-offs. Structure = Core intuition -> How it works -> Trade-offs/example.',
  Situational:
    'Behavioral/Situational Interview: Depth = personal ownership ("I" vs "we"), concrete actions & real outcome. Structure = STAR (Situation -> Task -> Action -> Result).',
  Unscripted:
    'Impromptu Fluency: Depth = specific concrete example/reasoning vs generic clichés. Structure = Clear hook/stance -> Supporting points -> Memorable closer.',
};

function buildEvaluationPrompt(topic, track, difficulty, transcriptText, deliveryMetrics, nlpMetrics) {
  const arenaGuide = ARENA_RUBRIC_GUIDES[track] || ARENA_RUBRIC_GUIDES.Technical;
  const level = difficulty || 'medium';
  return `Evaluate this live 30-90s spoken interview answer fairly.

Arena & Rubric: ${arenaGuide}
Difficulty: ${level}
Topic: "${topic}"
Transcript: "${transcriptText}"
Objective Delivery Context: ${deliveryMetrics.wpm} WPM (${deliveryMetrics.pacing}), ${nlpMetrics.fillerWordsCount} fillers (${nlpMetrics.fillerDensity}%), ${deliveryMetrics.awkwardPausesCount} long pauses.

DEPTH RUBRIC (fair for a live 30-90s spoken answer at "${level}" level):
- 0: Off-topic or unrelated gibberish (also set structureScore & clarityScore to 0).
- 1-3 (Thin / Off-base): Inaccurate core facts or doesn't meaningfully answer the prompt.
- 4-6 (Basic): Gets the high-level idea right, though brief or missing a clear "why" or example.
- 7-8 (Solid): Accurate reasoning, personal ownership ("I..."), or a helpful real-world example that lands well.
- 9-10 (Strong): Thoughtful and complete for a ${level}-level spoken answer — clearly explains how/why with a crisp trade-off, concrete outcome, or vivid example.

RULES:
1. Calibrate depthScore using the DEPTH RUBRIC above.
2. FOR EACH OF THE 3 CONTENT CRITERIA (depth, structure, clarity):
   - Rate 1.0 to 10.0 (or 0 if off-topic).
   - "...Reason": 1 concise sentence mentioning BOTH positive(s) (if any) AND specific gap(s) explaining why it earned that score.
   - "...Improvement": 1 crisp actionable fix ONLY if the score < 9.5; if >= 9.5 set to null.
3. "idealAnswer": Rewrite the user's answer ~10% better — strictly preserve their vocabulary level, core ideas, and natural spoken tone while removing crutches and sharpening flow gradually (NEVER turn it into stiff academic jargon).

Return JSON ONLY (no markdown):
{
  "depthScore": number,
  "depthReason": "string",
  "depthImprovement": "string|null",
  "structureScore": number,
  "structureReason": "string",
  "structureImprovement": "string|null",
  "clarityScore": number,
  "clarityReason": "string",
  "clarityImprovement": "string|null",
  "idealAnswer": "string",
  "starMethodUsed": boolean|null
}`;
}

async function runGroqEvaluation(prompt) {
  let lastError;

  for (const modelName of GROQ_EVAL_MODELS) {
    try {
      log.info(`[API Call] Groq rubric evaluation — model: ${modelName}`);
      const cleaned = await withExponentialBackoff(() => evaluateWithGroq(prompt, modelName), 2, 800);
      return { parsed: JSON.parse(cleaned), isFallback: false };
    } catch (err) {
      lastError = err;
      const msg = err.message || '';
      const status = err.status || err.code || 500;
      if (status === 400 || status === 404 || status === 429 || status === 503 || msg.includes('rate_limit') || err instanceof SyntaxError) {
        log.warn(`${modelName} unavailable/invalid (${status || err.message}). Trying next Groq model...`);
        continue;
      }
      throw err;
    }
  }

  log.warn(`All Groq eval models failed (${lastError?.message}). Falling back to zero-AI acoustic report card.`);
  return {
    parsed: {
      depthScore: 5.0,
      depthReason: 'Semantic LLM scoring temporarily paused due to API quota limits; objective DSP delivery metrics are fully scored below.',
      depthImprovement: 'Review your recorded audio and compare key points against your own notes.',
      structureScore: 5.0,
      structureReason: 'Structural LLM grading temporarily unavailable; replay audio below to audit opening, middle steps, and close.',
      structureImprovement: null,
      clarityScore: 5.0,
      clarityReason: 'Scored purely from deterministic sentence readability and vocabulary metrics.',
      clarityImprovement: null,
      idealAnswer: '',
      starMethodUsed: null,
    },
    isFallback: true,
  };
}

router.post('/', verifyToken, upload.single('audio'), async (req, res) => {
  const { track, difficulty, topic } = req.body;
  const userId = req.user.id;
  const audioFile = req.file;

  if (!audioFile) {
    return res.status(400).json({ error: 'No audio file provided' });
  }
  log.info(`Received audio: ${audioFile.originalname} | Size: ${audioFile.size} bytes | Type: ${audioFile.mimetype}`);

  if (!track || !difficulty || !topic) {
    return res.status(400).json({ error: 'Track, difficulty, and topic are required.' });
  }

  try {
    /* ═══════════════════════════════════════════════
       PHASE 1: STORAGE + WHISPER + DSP + RUBRIC
       ═══════════════════════════════════════════════ */

    const tempId = `${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    const fileName = `${tempId}.webm`;
    const { storedUrl, playableUrl } = await uploadAudioWithRetry(
      fileName,
      audioFile.buffer,
      audioFile.mimetype || 'audio/webm'
    );

    // 2. Groq Whisper transcription with segment timestamps
    const transcription = await groq.audio.transcriptions.create({
      file: await toFile(audioFile.buffer, fileName),
      model: 'whisper-large-v3',
      response_format: 'verbose_json',
      timestamp_granularities: ['segment'],
    });
    const transcriptText = transcription.text || '';

    // 3. Parse browser DSP vocal energy telemetry
    let clientTelemetry = null;
    if (req.body.vocalTelemetry) {
      try {
        clientTelemetry = JSON.parse(req.body.vocalTelemetry);
      } catch {
        log.warn('Ignoring malformed vocalTelemetry JSON payload');
      }
    }

    const deliveryMetrics = calculateDeliveryMetrics(transcription, clientTelemetry);
    const nlpMetrics = calculateNlpMetrics(transcriptText);

    // 4. Short-circuit empty/mic-fail audio locally (0 Gemini tokens wasted!)
    let llmRaw = {};
    let isFallback = false;
    if (nlpMetrics.isInvalidSession) {
      log.info('Short-circuiting <3 words speech without calling Gemini (0 tokens spent)');
      llmRaw = {
        depthScore: 0,
        structureScore: 0,
        clarityScore: 0,
        overallFeedback: "SpeakForge couldn't hear enough clear speech. Check your microphone and answer in complete sentences.",
        idealAnswer: '',
      };
    } else {
      const prompt = buildEvaluationPrompt(topic, track, difficulty, transcriptText, deliveryMetrics, nlpMetrics);
      const evalRes = await runGroqEvaluation(prompt);
      llmRaw = evalRes.parsed;
      isFallback = evalRes.isFallback;
    }

    const report = buildInterviewReportCard(deliveryMetrics, nlpMetrics, llmRaw, isFallback);
    const analysisJson = {
      ...report,
      deliveryMetrics,
      nlpMetrics,
    };

    /* ═══════════════════════════════════════════════
       PHASE 2: SHORT SQL TRANSACTION (~50ms DB hold)
       ═══════════════════════════════════════════════ */

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const priorRow = await getLatestAttemptForTopic(client, userId, topic);
      const sessionId = await insertSession(client, track, difficulty, topic, userId);
      await insertRecording(client, sessionId, storedUrl, transcriptText, analysisJson);
      await insertAnalytics(
        client,
        sessionId,
        userId,
        nlpMetrics.fillerWordsCount,
        analysisJson.deliveryScore,
        analysisJson.clarityScore,
        analysisJson.structureScore,
        deliveryMetrics.wpm > 0 ? deliveryMetrics.wpm : null,
        nlpMetrics.fillerDensity,
        deliveryMetrics.awkwardPausesCount,
        analysisJson.depthScore,
        analysisJson.deliveryScore,
        analysisJson.overallScore
      );

      await client.query('COMMIT');
      log.info(`Session ${sessionId} committed successfully.`);

      const previousAttempt = priorRow
        ? {
            sessionId: priorRow.session_id,
            attemptNumber: (priorRow.prior_attempts || 1) + 1,
            depthScore: priorRow.depth_score !== null ? parseFloat(priorRow.depth_score) : null,
            structureScore: priorRow.structure_score !== null ? parseFloat(priorRow.structure_score) : null,
            clarityScore: priorRow.clarity_score !== null ? parseFloat(priorRow.clarity_score) : null,
            deliveryScore: priorRow.delivery_score !== null ? parseFloat(priorRow.delivery_score) : null,
            overallScore: priorRow.overall_score !== null ? parseFloat(priorRow.overall_score) : null,
            fillerWordsCount: priorRow.filler_word_count,
            wpm: priorRow.wpm,
            createdAt: priorRow.created_at,
          }
        : null;

      res.json({
        success: true,
        sessionId,
        transcript: transcriptText,
        analysis: analysisJson,
        audioUrl: playableUrl,
        previousAttempt,
      });
    } catch (dbError) {
      await client.query('ROLLBACK');
      log.error('DB transaction failed:', dbError.message);
      throw dbError;
    } finally {
      client.release();
    }
  } catch (error) {
    log.error('Upload pipeline failed:', error.message);
    res.status(500).json({ error: error.message || 'Internal server error' });
  }
});

export default router;
