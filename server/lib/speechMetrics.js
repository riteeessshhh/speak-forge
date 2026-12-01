/**
 * lib/speechMetrics.js — Acoustic Delivery DSP, NLP Metrics & 4-Pillar Report Card
 *
 * Computes deterministic prosody & linguistic signals and builds a calibrated
 * 4-pillar Interview Report Card:
 *   1. Depth     (content accuracy, trade-offs, ownership / examples)
 *   2. Structure (arena-aware logical framing)
 *   3. Clarity   (NLP readability/conciseness + LLM coherence)
 *   4. Delivery  (100% deterministic DSP/NLP: WPM, fillers, pauses, hedges, vocal energy)
 */

const STOPWORDS = new Set([
  'the', 'a', 'an', 'is', 'are', 'was', 'were', 'be', 'been', 'being',
  'to', 'of', 'in', 'on', 'and', 'or', 'that', 'this', 'it', 'for',
  'with', 'as', 'at', 'by', 'from', 'but', 'if', 'into', 'than', 'then',
  'not', 'no', 'so', 'we', 'i', 'you', 'he', 'she', 'they', 'my', 'your',
  'our', 'their', 'me', 'us', 'them', 'do', 'did', 'does', 'have', 'has',
  'had', 'can', 'could', 'will', 'would', 'should', 'what', 'which', 'who'
]);

const UNAMBIGUOUS_FILLER_REGEX = /\b(u[hm]+|er+m*|you know|i mean|basically|actually|literally)\b/gi;
const CONTEXTUAL_FILLER_REGEX = /(?:,\s*\b(like|well|right)\b(?:\s*,|\s+(?:uh+|um+))|\b(like)\s+(?:uh+|um+|you know|basically)\b|(?:^|[.!?]\s+)\b(so|well)\b,\s+)/gi;
const HEDGING_REGEX = /\b(i guess|kind of|sort of|maybe|probably|not sure|pretty much|i feel like)\b/gi;

const round1 = (num) => Number(Number(num).toFixed(1));
const clamp = (val, min, max) => Math.max(min, Math.min(max, val));

/**
 * Extracts deterministic temporal & acoustic metrics from Whisper verbose_json
 * merged with client-side Web Audio API RMS telemetry.
 */
export function calculateDeliveryMetrics(transcriptionVerbose, clientTelemetry = null) {
  const text = (transcriptionVerbose?.text || '').trim();
  const words = text.split(/\s+/).filter(Boolean);
  const wordCount = words.length;

  const clientDur = Number.isFinite(clientTelemetry?.durationSec) && clientTelemetry.durationSec > 0
    ? clientTelemetry.durationSec
    : 0;
  const whisperDur = Number.isFinite(transcriptionVerbose?.duration) && transcriptionVerbose.duration > 0
    ? transcriptionVerbose.duration
    : 0;

  const durationSec = round1(whisperDur || clientDur || 0);
  const segments = Array.isArray(transcriptionVerbose?.segments) ? transcriptionVerbose.segments : [];

  let activeSpeakingSec = 0;
  const awkwardPauses = [];

  if (segments.length > 0) {
    for (let i = 0; i < segments.length; i++) {
      const seg = segments[i];
      const segDur = Math.max(0, (seg.end || 0) - (seg.start || 0));
      activeSpeakingSec += segDur;

      if (i < segments.length - 1) {
        const nextSeg = segments[i + 1];
        const gap = (nextSeg.start || 0) - (seg.end || 0);
        if (gap >= 1.8) {
          const secMark = Math.max(0, seg.end || 0);
          const mins = Math.floor(secMark / 60);
          const secs = Math.floor(secMark % 60);
          awkwardPauses.push({
            timestamp: `${mins}:${secs.toString().padStart(2, '0')}`,
            startSec: round1(secMark),
            durationSec: round1(gap),
          });
        }
      }
    }
    if (durationSec > 0) {
      activeSpeakingSec = Math.min(durationSec, activeSpeakingSec);
    }
  } else if (wordCount >= 3 && durationSec > 0) {
    activeSpeakingSec = durationSec;
  }

  activeSpeakingSec = round1(activeSpeakingSec);
  const totalSilenceSec = round1(Math.max(0, durationSec - activeSpeakingSec));
  const silencePercentage = durationSec > 0
    ? Math.min(100, Math.round((totalSilenceSec / durationSec) * 100))
    : 0;

  const effectiveMinutes = durationSec > 0 ? durationSec / 60 : 0;
  const wpm = effectiveMinutes > 0 && wordCount >= 3 ? Math.round(wordCount / effectiveMinutes) : 0;

  let pacing = 'Optimal';
  let pacingDesc = 'Conversational & Engaging';

  if (wpm === 0 || wordCount < 3) {
    pacing = 'None';
    pacingDesc = 'No speech detected';
  } else if (wpm < 110) {
    pacing = 'Slow';
    pacingDesc = 'Measured or slightly hesitant';
  } else if (wpm <= 125) {
    pacing = 'Deliberate';
    pacingDesc = 'Thoughtful & clear articulation';
  } else if (wpm <= 165) {
    pacing = 'Optimal';
    pacingDesc = 'Ideal interview conversational speed';
  } else if (wpm <= 180) {
    pacing = 'Fast';
    pacingDesc = 'High energy — watch breathing pauses';
  } else {
    pacing = 'Rushed';
    pacingDesc = 'Very rapid pace — slow down on key points';
  }

  const vocalEnergy = sanitizeVocalTelemetry(clientTelemetry, durationSec);
  const longestPauseSec = awkwardPauses.reduce((max, p) => Math.max(max, p.durationSec), 0);

  return {
    wordCount,
    durationSec,
    activeSpeakingSec,
    totalSilenceSec,
    silencePercentage,
    wpm,
    pacing,
    pacingDesc,
    awkwardPausesCount: awkwardPauses.length,
    longestPauseSec: round1(longestPauseSec),
    awkwardPauses,
    vocalEnergy,
  };
}

function sanitizeVocalTelemetry(telemetry, durationSec) {
  if (!telemetry || typeof telemetry !== 'object') return null;

  const avgEnergy = Number.isFinite(telemetry.avgEnergy) ? Math.round(clamp(telemetry.avgEnergy, 0, 100)) : null;
  const dynamicRange = Number.isFinite(telemetry.dynamicRange) ? round1(clamp(telemetry.dynamicRange, 0, 100)) : null;
  const fadeRatio = Number.isFinite(telemetry.fadeRatio) ? Number(clamp(telemetry.fadeRatio, 0, 2).toFixed(2)) : null;

  if (avgEnergy === null) return null;

  let vocalProfile = 'Steady & Clear';
  let isTrailingOff = false;
  let isMonotone = false;

  if (fadeRatio !== null && durationSec >= 6 && fadeRatio < 0.72) {
    vocalProfile = 'Volume Fading';
    isTrailingOff = true;
  } else if (dynamicRange !== null && dynamicRange < 4.5 && avgEnergy > 5) {
    vocalProfile = 'Low Dynamic Range';
    isMonotone = true;
  } else if (dynamicRange !== null && dynamicRange >= 10) {
    vocalProfile = 'Dynamic Projection';
  }

  return {
    avgEnergy,
    dynamicRange,
    fadeRatio,
    vocalProfile,
    isTrailingOff,
    isMonotone,
  };
}

/**
 * Computes deterministic linguistic, filler-word & hedging telemetry from text.
 */
export function calculateNlpMetrics(transcriptText) {
  const text = (transcriptText || '').trim();
  const rawTokens = text.split(/\s+/).filter(Boolean);
  const wordCount = rawTokens.length;
  const isInvalidSession = wordCount < 3;

  const fillerCounts = {};
  const matches = [];

  const collectMatches = (regex, extractToken) => {
    regex.lastIndex = 0;
    let m;
    while ((m = regex.exec(text)) !== null) {
      const token = (extractToken(m) || '').toLowerCase().trim();
      if (!token) continue;
      fillerCounts[token] = (fillerCounts[token] || 0) + 1;
      matches.push(token);
    }
  };

  collectMatches(UNAMBIGUOUS_FILLER_REGEX, (m) => m[1]);
  collectMatches(CONTEXTUAL_FILLER_REGEX, (m) => m[1] || m[2] || m[3]);

  const fillerWordsCount = matches.length;
  const fillerDensity = wordCount > 0
    ? Math.min(100, round1((fillerWordsCount / wordCount) * 100))
    : 0;

  // Detect uncertain hedging phrases ("I guess", "kind of", "maybe")
  const hedgeMatches = text.match(HEDGING_REGEX) || [];
  const hedgesCount = hedgeMatches.length;

  const cleanWords = rawTokens
    .map((w) => w.toLowerCase().replace(/[^a-z0-9'-]/g, ''))
    .filter((w) => w.length > 1 && !STOPWORDS.has(w));

  const uniqueContentWords = new Set(cleanWords);
  const lexicalDiversity = cleanWords.length > 0
    ? Math.round((uniqueContentWords.size / cleanWords.length) * 100)
    : 0;

  const sentences = text.split(/[.!?]+/).map((s) => s.trim()).filter((s) => s.length > 0);
  const avgWordsPerSentence = sentences.length > 0
    ? round1(wordCount / sentences.length)
    : wordCount;

  return {
    wordCount,
    fillerWordsCount,
    fillerDensity,
    fillerBreakdown: fillerCounts,
    hedgesCount,
    lexicalDiversity,
    uniqueContentWords: uniqueContentWords.size,
    avgWordsPerSentence,
    isInvalidSession,
  };
}

/**
 * Evaluates Delivery (100% deterministic code, zero AI) returning score/10,
 * positives/gaps rationale ("reason"), and improvement advice only if score < 9.5.
 */
export function evaluateDeliveryCriterion(deliveryMetrics, nlpMetrics) {
  if (nlpMetrics.isInvalidSession) {
    return {
      score: 0,
      reason: 'No valid speech was captured to measure pace, fillers, or vocal projection.',
      improvement: 'Ensure your microphone is active and speak for at least a few complete sentences.',
      adjustments: [],
    };
  }

  let score = 10.0;
  const positives = [];
  const gaps = [];
  const tips = [];
  const adjustments = [];

  // 1. Pacing (WPM)
  const wpm = deliveryMetrics.wpm;
  if (wpm > 0) {
    if (wpm < 110) {
      score -= 1.6;
      gaps.push(`slow ${wpm} WPM pace`);
      tips.push('Pick up energy slightly toward 130–160 WPM to keep momentum strong.');
      adjustments.push({ label: `Slow pace (${wpm} WPM)`, delta: -1.6 });
    } else if (wpm > 180) {
      score -= 1.8;
      gaps.push(`rushed ${wpm} WPM pace`);
      tips.push('Slow down intentionally after each key technical term so listeners absorb it.');
      adjustments.push({ label: `Rushed pace (${wpm} WPM)`, delta: -1.8 });
    } else if (wpm < 125 || wpm > 165) {
      score -= 0.7;
      gaps.push(`slightly ${wpm < 125 ? 'slow' : 'fast'} ${wpm} WPM pace`);
      tips.push(`Nudge pace closer to the 130–160 WPM conversational sweet spot (currently ${wpm} WPM).`);
      adjustments.push({ label: `Borderline pace (${wpm} WPM)`, delta: -0.7 });
    } else {
      positives.push(`steady ${wpm} WPM conversational pace`);
      adjustments.push({ label: `Optimal pace (${wpm} WPM)`, delta: 0 });
    }
  }

  // 2. Filler density
  const density = nlpMetrics.fillerDensity;
  if (density >= 6.0) {
    score -= 2.5;
    gaps.push(`heavy filler usage (${nlpMetrics.fillerWordsCount} fillers, ${density}% density)`);
    tips.push('Replace "um/like/basically" crutches with a crisp half-second silent breath.');
    adjustments.push({ label: `High filler density (${density}%)`, delta: -2.5 });
  } else if (density >= 3.5) {
    score -= 1.5;
    gaps.push(`noticeable fillers (${nlpMetrics.fillerWordsCount} fillers, ${density}% density)`);
    tips.push('Pause silently for half a second instead of filling thinking gaps with filler words.');
    adjustments.push({ label: `Moderate fillers (${density}%)`, delta: -1.5 });
  } else if (density >= 1.5) {
    score -= 0.7;
    gaps.push(`minor filler words (${density}% density)`);
    tips.push('Catch the remaining 1–2 filler crutches when transitioning between points.');
    adjustments.push({ label: `Minor fillers (${density}%)`, delta: -0.7 });
  } else if (nlpMetrics.wordCount >= 12) {
    positives.push(`clean speech (${density}% filler density)`);
    adjustments.push({ label: `Clean delivery (${density}% fillers)`, delta: 0 });
  }

  // 3. Hesitation freezes
  if (deliveryMetrics.awkwardPausesCount > 0) {
    const penalty = round1(Math.min(2.4, deliveryMetrics.awkwardPausesCount * 0.9));
    score -= penalty;
    gaps.push(`${deliveryMetrics.awkwardPausesCount} long pause${deliveryMetrics.awkwardPausesCount > 1 ? 's' : ''} (max ${deliveryMetrics.longestPauseSec}s)`);
    tips.push('When stalling mid-thought, bridge aloud with a signposting phrase like "Two factors drive this..."');
    adjustments.push({ label: `${deliveryMetrics.awkwardPausesCount} freeze(s) (max ${deliveryMetrics.longestPauseSec}s)`, delta: -penalty });
  } else if (deliveryMetrics.durationSec >= 5) {
    positives.push('no awkward dead-air freezes');
  }

  // 4. Vocal projection & hedging
  const vocal = deliveryMetrics.vocalEnergy;
  if (vocal?.isTrailingOff) {
    score -= 0.8;
    gaps.push('volume faded at the end of sentences');
    tips.push('Hold steady vocal breath all the way through your final sentence instead of trailing off.');
    adjustments.push({ label: 'Volume trailing off', delta: -0.8 });
  } else if (vocal?.isMonotone) {
    score -= 0.5;
    gaps.push('flat vocal dynamic range');
    tips.push('Emphasize contrast words verbally to sound more engaging and dynamic.');
    adjustments.push({ label: 'Low vocal range', delta: -0.5 });
  } else if (vocal?.vocalProfile === 'Dynamic Projection') {
    positives.push('strong dynamic vocal energy');
  }

  if (nlpMetrics.hedgesCount >= 2) {
    const hedgePenalty = round1(Math.min(1.0, nlpMetrics.hedgesCount * 0.3));
    score -= hedgePenalty;
    gaps.push(`${nlpMetrics.hedgesCount} uncertain hedges (e.g. "I guess", "maybe")`);
    tips.push('Drop softeners like "I guess" or "maybe" so your conclusions sound decisive.');
    adjustments.push({ label: `${nlpMetrics.hedgesCount} hedging phrases`, delta: -hedgePenalty });
  }

  const finalScore = round1(clamp(score, 1.0, 10.0));

  let reason = '';
  if (positives.length > 0 && gaps.length > 0) {
    reason = `Positives: ${positives.join(', ')}. Lowered by ${gaps.join(' and ')}.`;
  } else if (positives.length > 0) {
    reason = `Strong delivery with ${positives.join(', ')}.`;
  } else {
    reason = `Lowered by ${gaps.join(', ')}.`;
  }

  // Only suggest improvement if there is room below 9.5
  const improvement = finalScore < 9.5 && tips.length > 0 ? tips.slice(0, 2).join(' ') : null;

  return {
    score: finalScore,
    reason,
    improvement,
    adjustments,
  };
}

/**
 * Evaluates deterministic NLP portion of Clarity so Clarity blends
 * sentence readability & vocabulary diversity with LLM coherence.
 */
function evaluateNlpClarity(nlpMetrics) {
  let det = 10.0;
  const notes = [];

  if (nlpMetrics.wordCount < 15) {
    det -= 2.0;
    notes.push('very brief answer with limited elaboration');
  }

  if (nlpMetrics.avgWordsPerSentence > 32) {
    det -= 1.4;
    notes.push(`long run-on sentences (~${nlpMetrics.avgWordsPerSentence} words/sentence)`);
  }

  if (nlpMetrics.wordCount >= 25 && nlpMetrics.lexicalDiversity < 42) {
    det -= 1.0;
    notes.push(`repetitive vocabulary (${nlpMetrics.lexicalDiversity}% unique content words)`);
  } else if (nlpMetrics.wordCount >= 25 && nlpMetrics.lexicalDiversity >= 65) {
    det = Math.min(10.0, det + 0.3);
  }

  return {
    score: round1(clamp(det, 1.0, 10.0)),
    notes,
  };
}

/**
 * Clean helper enforcing the "only show improvement if score < 9.5" rule.
 */
function sanitizeImprovement(score, rawImprovement, defaultTip) {
  if (score >= 9.5) return null;
  if (typeof rawImprovement === 'string' && rawImprovement.trim().length > 3) {
    return rawImprovement.trim();
  }
  return defaultTip || null;
}

/**
 * Builds the calibrated 4-Pillar Interview Report Card:
 * Depth (/10), Structure (/10), Clarity (/10), Delivery (/10) + Overall (/10).
 */
export function buildInterviewReportCard(deliveryMetrics, nlpMetrics, llmAnalysis, isFallback = false) {
  const deliveryEval = evaluateDeliveryCriterion(deliveryMetrics, nlpMetrics);

  const rawDepth = clamp(Number(llmAnalysis?.depthScore ?? 0) || 0, 0, 10);
  const rawStructure = clamp(Number(llmAnalysis?.structureScore ?? 0) || 0, 0, 10);
  const rawClarity = clamp(Number(llmAnalysis?.clarityScore ?? 0) || 0, 0, 10);

  const isInvalidOrIrrelevant =
    nlpMetrics.isInvalidSession ||
    (!isFallback && rawDepth === 0 && rawStructure === 0 && rawClarity === 0);

  if (isInvalidOrIrrelevant) {
    const emptyFeedback = llmAnalysis?.overallFeedback ||
      (nlpMetrics.isInvalidSession
        ? "SpeakForge couldn't hear enough clear speech. Ensure your mic is enabled and answer in full sentences."
        : 'The response did not address the prompt topic.');

    const reportCard = [
      { key: 'depth', label: 'Depth', score: 0, source: 'Content Rubric', reason: emptyFeedback, improvement: 'Directly address the question with concrete details or an example.' },
      { key: 'structure', label: 'Structure', score: 0, source: 'Framing Rubric', reason: emptyFeedback, improvement: 'Organize your response into a clear opening, body, and takeaway.' },
      { key: 'clarity', label: 'Clarity', score: 0, source: 'NLP + Coherence', reason: emptyFeedback, improvement: 'Speak clearly into the microphone using concise sentences.' },
      { key: 'delivery', label: 'Delivery', score: deliveryEval.score, source: 'Audio DSP + NLP', reason: deliveryEval.reason, improvement: deliveryEval.improvement },
    ];

    return {
      depthScore: 0,
      structureScore: 0,
      clarityScore: 0,
      deliveryScore: deliveryEval.score,
      confidenceScore: deliveryEval.score, // legacy compatibility column
      overallScore: 0,
      fillerWordsCount: nlpMetrics.fillerWordsCount,
      overallFeedback: emptyFeedback,
      idealAnswer: llmAnalysis?.idealAnswer || '',
      starMethodUsed: null,
      reportCard,
      scoreBreakdown: {
        deterministicDelivery: deliveryEval.score,
        weights: 'Overall = 30% Depth + 25% Structure + 25% Clarity + 20% Delivery',
        adjustments: deliveryEval.adjustments,
      },
    };
  }

  // Calibrate Clarity (35% deterministic NLP readability + 65% LLM coherence)
  const nlpClarity = evaluateNlpClarity(nlpMetrics);
  const depthScore = round1(clamp(rawDepth, 1.0, 10.0));
  const structureScore = round1(clamp(rawStructure, 1.0, 10.0));
  const clarityScore = isFallback
    ? nlpClarity.score
    : round1(clamp(0.35 * nlpClarity.score + 0.65 * rawClarity, 1.0, 10.0));
  const deliveryScore = deliveryEval.score;

  const overallScore = round1(
    depthScore * 0.30 +
    structureScore * 0.25 +
    clarityScore * 0.25 +
    deliveryScore * 0.20
  );

  const clarityExtraNote = nlpClarity.notes.length > 0
    ? ` (${nlpClarity.notes.join('; ')})`
    : '';

  const depthReason = (llmAnalysis?.depthReason || '').trim() ||
    (isFallback ? 'AI rubric unavailable during temporary quota limit — acoustic delivery metrics are captured below.' : 'Evaluated on concept depth and relevance.');
  const structureReason = (llmAnalysis?.structureReason || '').trim() ||
    (isFallback ? 'AI rubric unavailable during temporary quota limit.' : 'Evaluated on logical progression and flow.');
  const clarityReason = ((llmAnalysis?.clarityReason || '').trim() || 'Evaluated on phrasing precision and conciseness.') + clarityExtraNote;

  const reportCard = [
    {
      key: 'depth',
      label: 'Depth',
      score: depthScore,
      source: isFallback ? 'Quota Fallback' : 'Content Rubric',
      reason: depthReason,
      improvement: sanitizeImprovement(depthScore, llmAnalysis?.depthImprovement, 'Add concrete technical trade-offs, metrics, or a specific real example.'),
    },
    {
      key: 'structure',
      label: 'Structure',
      score: structureScore,
      source: isFallback ? 'Quota Fallback' : 'Framing Rubric',
      reason: structureReason,
      improvement: sanitizeImprovement(structureScore, llmAnalysis?.structureImprovement, 'Signpost your opening, core steps, and final takeaway cleanly.'),
    },
    {
      key: 'clarity',
      label: 'Clarity',
      score: clarityScore,
      source: 'NLP + Coherence',
      reason: clarityReason,
      improvement: sanitizeImprovement(
        clarityScore,
        llmAnalysis?.clarityImprovement,
        nlpMetrics.avgWordsPerSentence > 30
          ? 'Break long run-on thoughts into shorter sentences under 20 words.'
          : 'State the core headline first before adding supporting details.'
      ),
    },
    {
      key: 'delivery',
      label: 'Delivery',
      score: deliveryScore,
      source: '100% Audio DSP',
      reason: deliveryEval.reason,
      improvement: deliveryEval.improvement,
    },
  ];

  return {
    depthScore,
    structureScore,
    clarityScore,
    deliveryScore,
    confidenceScore: deliveryScore,
    overallScore,
    fillerWordsCount: nlpMetrics.fillerWordsCount,
    overallFeedback: depthReason,
    idealAnswer: llmAnalysis?.idealAnswer || '',
    starMethodUsed: llmAnalysis?.starMethodUsed ?? null,
    aiFallback: isFallback,
    reportCard,
    scoreBreakdown: {
      deterministicDelivery: deliveryScore,
      deterministicClarity: nlpClarity.score,
      llmRawScores: isFallback ? null : {
        depth: rawDepth,
        structure: rawStructure,
        clarity: rawClarity,
      },
      weights: 'Overall = 30% Depth + 25% Structure + 25% Clarity + 20% Delivery',
      adjustments: deliveryEval.adjustments,
    },
  };
}
