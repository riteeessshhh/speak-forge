/**
 * utils/audioDsp.js — Browser-Side Vocal Energy DSP
 *
 * Computes frame-by-frame RMS energy statistics directly from Web Audio
 * time-domain samples inside the browser prior to upload.
 */

/**
 * Computes normalized Root Mean Square (RMS) energy [0..1] from an
 * AnalyserNode Uint8Array byte time-domain buffer (silence centered at 128).
 */
export function computeFrameRms(byteTimeDomainData) {
  if (!byteTimeDomainData || byteTimeDomainData.length === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < byteTimeDomainData.length; i++) {
    const centered = (byteTimeDomainData[i] - 128) / 128;
    sumSquares += centered * centered;
  }
  return Math.sqrt(sumSquares / byteTimeDomainData.length);
}

/**
 * Summarizes sampled RMS energy frames into vocal projection telemetry.
 * Measures overall loudness, dynamic variation (monotone detection),
 * and end-of-answer trailing off (fade ratio).
 */
export function computeVocalTelemetry(samples, durationSec) {
  const valid = Array.isArray(samples)
    ? samples.filter((v) => typeof v === 'number' && Number.isFinite(v))
    : [];

  const cleanDuration = Number.isFinite(durationSec) && durationSec > 0
    ? Number(durationSec.toFixed(1))
    : 0;

  if (valid.length === 0) {
    return {
      durationSec: cleanDuration,
      avgEnergy: 0,
      dynamicRange: 0,
      fadeRatio: 1,
      sampleCount: 0,
    };
  }

  // Separate active speech frames above ambient room noise floor
  const active = valid.filter((v) => v >= 0.012);
  const target = active.length >= 3 ? active : valid;

  const mean = target.reduce((sum, v) => sum + v, 0) / target.length;
  const variance = target.reduce((sum, v) => sum + (v - mean) ** 2, 0) / target.length;
  const stdDev = Math.sqrt(variance);

  // Compare energy in opening 30% vs closing 30% of active speech
  let fadeRatio = 1;
  if (target.length >= 10) {
    const sliceLen = Math.max(3, Math.floor(target.length * 0.3));
    const startSlice = target.slice(0, sliceLen);
    const endSlice = target.slice(-sliceLen);
    const startMean = startSlice.reduce((s, v) => s + v, 0) / startSlice.length;
    const endMean = endSlice.reduce((s, v) => s + v, 0) / endSlice.length;
    if (startMean > 0.015) {
      fadeRatio = Number((endMean / startMean).toFixed(2));
    }
  }

  // Scale typical microphone RMS (~0.02..0.22) onto intuitive 0..100 scale
  const avgEnergy = Math.min(100, Math.round(mean * 450));
  const dynamicRange = Number(Math.min(100, stdDev * 350).toFixed(1));

  return {
    durationSec: cleanDuration,
    avgEnergy,
    dynamicRange,
    fadeRatio,
    sampleCount: valid.length,
  };
}
