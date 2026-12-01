/**
 * ai.js — Single-Provider Groq AI Helpers (Whisper STT + LPU Chat Evaluation)
 *
 * Uses a single GROQ_API_KEY across both speech-to-text and rubric evaluation.
 * Topic selection requires zero AI tokens (served strictly from PostgreSQL).
 */

import Groq from 'groq-sdk';
import { log } from './logger.js';

export const groq = new Groq({ apiKey: process.env.GROQ_API_KEY });

export const GROQ_EVAL_MODELS = [
  'openai/gpt-oss-120b',
  'qwen/qwen3.8-27b',
  'openai/gpt-oss-20b',
];

/**
 * Evaluates a spoken transcript against the 4-pillar interview rubric
 * using Groq's JSON-mode chat completions.
 */
export const evaluateWithGroq = async (prompt, modelName = GROQ_EVAL_MODELS[0]) => {
  const completion = await groq.chat.completions.create({
    model: modelName,
    messages: [
      {
        role: 'system',
        content: 'You are an expert technical and behavioral interview coach. Respond strictly with valid JSON matching the requested schema.',
      },
      { role: 'user', content: prompt },
    ],
    response_format: { type: 'json_object' },
    temperature: 0.3,
    max_tokens: 2500,
  });

  let raw = (completion.choices?.[0]?.message?.content || '').trim();
  // Strip any optional reasoning blocks or markdown wrappers defensively
  raw = raw.replace(/<think>[\s\S]*?<\/think>/gi, '').trim();
  if (raw.startsWith('```json')) raw = raw.replace(/```json\n?/, '').replace(/```\n?$/, '').trim();
  else if (raw.startsWith('```')) raw = raw.replace(/```\n?/, '').replace(/```\n?$/, '').trim();
  return raw;
};

/**
 * Exponential backoff wrapper for transient 429 / 503 API spikes.
 */
export const withExponentialBackoff = async (fn, retries = 2, delay = 800) => {
  for (let i = 0; i < retries; i++) {
    try {
      return await fn();
    } catch (error) {
      if (i === retries - 1) throw error;
      const msg = error.message || '';
      const status = error.status || error.code || 500;
      if (status === 429 || status === 503 || msg.includes('429') || msg.includes('503') || msg.includes('rate_limit')) {
        log.warn(`Groq API busy (${status}). Retrying ${i + 1}/${retries} in ${delay}ms...`);
        await new Promise((res) => setTimeout(res, delay));
        delay *= 2;
      } else {
        throw error;
      }
    }
  }
};
