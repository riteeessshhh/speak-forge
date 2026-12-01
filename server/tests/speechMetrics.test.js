import test from 'node:test';
import assert from 'node:assert/strict';
import {
  calculateDeliveryMetrics,
  calculateNlpMetrics,
  evaluateDeliveryCriterion,
  buildInterviewReportCard,
} from '../lib/speechMetrics.js';
import {
  computeFrameRms,
  computeVocalTelemetry,
} from '../../client/src/utils/audioDsp.js';

test('calculateDeliveryMetrics computes WPM, silence ratio, and freeze timestamps', () => {
  const verbose = {
    text: 'When a user enters a URL in the browser, the browser queries DNS to resolve the IP address and then opens a TCP connection to fetch the HTML page.',
    duration: 20.0,
    segments: [
      { start: 0.0, end: 5.0, text: 'When a user enters a URL in the browser,' },
      { start: 7.5, end: 14.0, text: 'the browser queries DNS to resolve the IP address' },
      { start: 14.4, end: 19.0, text: 'and then opens a TCP connection to fetch the HTML page.' },
    ],
  };

  const telemetry = {
    durationSec: 20.0,
    avgEnergy: 62,
    dynamicRange: 14.2,
    fadeRatio: 0.94,
  };

  const result = calculateDeliveryMetrics(verbose, telemetry);
  assert.equal(result.wordCount, 29);
  assert.equal(result.durationSec, 20);
  assert.equal(result.wpm, 87);
  assert.equal(result.pacing, 'Slow');
  assert.equal(result.awkwardPausesCount, 1);
  assert.equal(result.longestPauseSec, 2.5);
  assert.equal(result.awkwardPauses[0].timestamp, '0:05');
  assert.equal(result.vocalEnergy.vocalProfile, 'Dynamic Projection');
  assert.equal(result.vocalEnergy.isTrailingOff, false);
});

test('calculateDeliveryMetrics detects voice trailing off and uses client duration fallback', () => {
  const verbose = {
    text: 'One two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty.',
    duration: 0,
    segments: [],
  };
  const telemetry = {
    durationSec: 8.0,
    avgEnergy: 40,
    dynamicRange: 6.5,
    fadeRatio: 0.62,
  };

  const result = calculateDeliveryMetrics(verbose, telemetry);
  assert.equal(result.durationSec, 8.0);
  assert.equal(result.wpm, 150);
  assert.equal(result.pacing, 'Optimal');
  assert.equal(result.vocalEnergy.isTrailingOff, true);
  assert.equal(result.vocalEnergy.vocalProfile, 'Volume Fading');
});

test('calculateNlpMetrics avoids false positives on verb "like" while catching hesitation crutches and hedges', () => {
  const cleanUseOfLike = 'I like Python because it is readable and fast to prototype backend APIs.';
  const cleanNlp = calculateNlpMetrics(cleanUseOfLike);
  assert.equal(cleanNlp.fillerWordsCount, 0);
  assert.equal(cleanNlp.hedgesCount, 0);

  const hesitantSpeech = 'Um, I guess I like Python because, like, maybe it is basically super clean, uh, you know?';
  const hesitantNlp = calculateNlpMetrics(hesitantSpeech);
  assert.equal(hesitantNlp.fillerWordsCount, 5);
  assert.equal(hesitantNlp.hedgesCount, 2);
});

test('evaluateDeliveryCriterion emits improvement ONLY when score < 9.5', () => {
  const perfectText = 'First, DNS resolves the domain into an IP address. Second, the browser initiates a TCP three-way handshake. Next, it performs TLS negotiation and sends an HTTP GET request to receive the HTML document cleanly.';
  const nlp = calculateNlpMetrics(perfectText);
  const delivery = calculateDeliveryMetrics(
    { text: perfectText, duration: 15.0, segments: [{ start: 0, end: 14.5, text: perfectText }] },
    { durationSec: 15.0, avgEnergy: 60, dynamicRange: 13.0, fadeRatio: 0.98 }
  );

  const perfectEval = evaluateDeliveryCriterion(delivery, nlp);
  assert.equal(perfectEval.score, 10);
  assert.equal(perfectEval.improvement, null);
  assert.match(perfectEval.reason, /Strong delivery/i);
});

test('buildInterviewReportCard suppresses improvements for >= 9.5 criteria and provides reasons + improvements for lower scores', () => {
  const validText = 'B-Trees keep keys sorted to support fast range scans, unlike Hash indexes which only handle equality lookups.';
  const nlp = calculateNlpMetrics(validText);
  const delivery = calculateDeliveryMetrics(
    { text: validText, duration: 8.0, segments: [{ start: 0, end: 7.8, text: validText }] },
    { durationSec: 8.0, avgEnergy: 55, dynamicRange: 12, fadeRatio: 0.96 }
  );

  const report = buildInterviewReportCard(delivery, nlp, {
    depthScore: 9.8,
    depthReason: 'Accurately contrasted B-Tree range queries against Hash equality lookups.',
    depthImprovement: 'Should be suppressed at 9.8',
    structureScore: 7.2,
    structureReason: 'Good core comparison, though a concrete SQL query example was missing.',
    structureImprovement: 'Close with a quick WHERE created_at > date example.',
    clarityScore: 8.5,
    clarityReason: 'Concise contrast between both index types.',
    clarityImprovement: 'Keep phrasing tight.',
    idealAnswer: 'B-Trees maintain sorted order for fast range queries, whereas Hash indexes only optimize exact equality matches like WHERE id = 42.',
    starMethodUsed: null,
  });

  assert.equal(report.reportCard.length, 4);
  const depthCard = report.reportCard.find((c) => c.key === 'depth');
  const structureCard = report.reportCard.find((c) => c.key === 'structure');
  const deliveryCard = report.reportCard.find((c) => c.key === 'delivery');

  assert.equal(depthCard.score, 9.8);
  assert.equal(depthCard.improvement, null);
  assert.equal(structureCard.score, 7.2);
  assert.equal(structureCard.improvement, 'Close with a quick WHERE created_at > date example.');
  assert.ok(deliveryCard.score >= 9.5);
  assert.ok(report.overallScore > 8.0 && report.overallScore <= 10.0);
});

test('buildInterviewReportCard gates silent/invalid clips to zero', () => {
  const invalidNlp = calculateNlpMetrics('Um.');
  const invalidDelivery = calculateDeliveryMetrics({ text: 'Um.', duration: 2 }, null);
  const gated = buildInterviewReportCard(invalidDelivery, invalidNlp, {
    depthScore: 8,
    structureScore: 8,
    clarityScore: 8,
  });
  assert.equal(gated.depthScore, 0);
  assert.equal(gated.structureScore, 0);
  assert.equal(gated.clarityScore, 0);
  assert.equal(gated.overallScore, 0);
});

test('client audioDsp computes frame RMS and trailing fade ratio', () => {
  const silenceBuf = new Uint8Array([128, 128, 128, 128]);
  assert.equal(computeFrameRms(silenceBuf), 0);

  const loudBuf = new Uint8Array([255, 1, 255, 1]);
  assert.ok(computeFrameRms(loudBuf) > 0.95);

  const fadingSamples = [
    0.15, 0.14, 0.16, 0.15, 0.12,
    0.10, 0.09, 0.08, 0.06, 0.05, 0.05,
  ];
  const summary = computeVocalTelemetry(fadingSamples, 10.0);
  assert.equal(summary.durationSec, 10.0);
  assert.ok(summary.fadeRatio < 0.72);
  assert.ok(summary.avgEnergy > 0);
});
