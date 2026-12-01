/**
 * AnalysisView.jsx — 4-Pillar Interview Report Card & Replay View
 *
 * Shows:
 *   1. Overall Score & Attempt-over-Attempt Delta
 *   2. 4-Pillar Report Card (Depth, Structure, Clarity, Delivery /10)
 *      with "Why this rating" + conditional "How to improve" (only when < 9.5)
 *   3. Recording Replay + Annotated Transcript (fillers, hedges & acoustic stats)
 *   4. "10% Better" Answer preserving the speaker's vocabulary level
 */

import { useMemo, useState, useEffect, useCallback } from "react";
import {
  RotateCcw, CheckCircle2, ArrowUpRight, FileAudio, ArrowLeft,
  TrendingUp, TrendingDown, Minus, Gauge, PauseCircle, Volume2, Sparkles, Square
} from "lucide-react";
import AudioPlayer from "./AudioPlayer";

const TOKEN_HIGHLIGHT_RE = /(\b(?:u[hm]+|er+m*|you know|i mean|basically|actually|literally)\b|,\s*\b(?:like|well|right)\b\s*,|\b(?:i guess|kind of|sort of|maybe|probably|not sure|pretty much|i feel like)\b)/gi;
const HEDGE_TEST_RE = /^(?:i guess|kind of|sort of|maybe|probably|not sure|pretty much|i feel like)$/i;

function tokenizeTranscript(text) {
  if (!text) return [];
  const tokens = [];
  let lastIndex = 0;
  TOKEN_HIGHLIGHT_RE.lastIndex = 0;

  let match;
  while ((match = TOKEN_HIGHLIGHT_RE.exec(text)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: text.slice(lastIndex, match.index), kind: "plain" });
    }
    const raw = match[0];
    tokens.push({
      text: raw,
      kind: HEDGE_TEST_RE.test(raw.trim()) ? "hedge" : "filler",
    });
    lastIndex = TOKEN_HIGHLIGHT_RE.lastIndex;
  }
  if (lastIndex < text.length) {
    tokens.push({ text: text.slice(lastIndex), kind: "plain" });
  }
  return tokens;
}

function DeltaPill({ label, prev, curr, suffix = "", lowerIsBetter = false }) {
  if (prev === null || prev === undefined || curr === null || curr === undefined) return null;
  const diff = Number((curr - prev).toFixed(1));
  if (diff === 0) {
    return (
      <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-zinc-800/80 border border-zinc-700/60 text-[11px] font-semibold text-zinc-400">
        <Minus className="w-3 h-3" /> {label}: same ({curr}{suffix})
      </span>
    );
  }
  const isImproved = lowerIsBetter ? diff < 0 : diff > 0;
  const sign = diff > 0 ? "+" : "";
  return (
    <span
      className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full border text-[11px] font-bold ${
        isImproved
          ? "bg-emerald-500/10 border-emerald-500/30 text-emerald-400"
          : "bg-rose-500/10 border-rose-500/30 text-rose-400"
      }`}
    >
      {isImproved ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
      {label}: {prev}{suffix} &rarr; {curr}{suffix} ({sign}{diff})
    </span>
  );
}

const CARD_STYLES = {
  depth: { text: "text-violet-400", bar: "bg-violet-500", border: "border-violet-500/20" },
  structure: { text: "text-amber-400", bar: "bg-amber-500", border: "border-amber-500/20" },
  clarity: { text: "text-sky-400", bar: "bg-sky-500", border: "border-sky-500/20" },
  delivery: { text: "text-emerald-400", bar: "bg-emerald-500", border: "border-emerald-500/20" },
};

function buildLegacyCards(analysis) {
  return [
    {
      key: "structure",
      label: "Structure",
      score: analysis?.structureScore ?? 0,
      source: "Legacy Score",
      reason: analysis?.overallFeedback || "Legacy session recorded prior to detailed criterion rationale.",
      improvement: null,
    },
    {
      key: "clarity",
      label: "Clarity",
      score: analysis?.clarityScore ?? 0,
      source: "Legacy Score",
      reason: "Legacy clarity score.",
      improvement: null,
    },
    {
      key: "delivery",
      label: "Delivery",
      score: analysis?.confidenceScore ?? 0,
      source: "Legacy Score",
      reason: `Filler words detected: ${analysis?.fillerWordsCount ?? 0}.`,
      improvement: null,
    },
  ];
}

export default function AnalysisView({
  topic,
  track,
  difficulty,
  analysis,
  transcript = "",
  audioUrl = null,
  previousAttempt = null,
  attempts = [],
  onRetry,
  onDone,
  doneLabel = "Start New Session",
  onSelectAttempt = null,
  activeSessionId = null,
}) {
  const [isSpeakingModel, setIsSpeakingModel] = useState(false);

  const speechSupported =
    typeof window !== "undefined" &&
    "speechSynthesis" in window &&
    typeof SpeechSynthesisUtterance !== "undefined";

  useEffect(() => {
    setIsSpeakingModel(false);
    if (speechSupported) {
      window.speechSynthesis.cancel();
    }
    return () => {
      if (speechSupported) {
        window.speechSynthesis.cancel();
      }
    };
  }, [analysis?.idealAnswer, speechSupported]);

  const toggleSpeakIdealAnswer = useCallback(() => {
    const text = (analysis?.idealAnswer || "").trim();
    if (!speechSupported || !text) return;

    if (isSpeakingModel) {
      window.speechSynthesis.cancel();
      setIsSpeakingModel(false);
      return;
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = 1;
    utterance.pitch = 1;
    utterance.lang = "en-US";

    const voices = window.speechSynthesis.getVoices?.() || [];
    const preferredVoice =
      voices.find((v) => v.lang?.startsWith("en") && /natural|google|samantha|aria|guy/i.test(v.name)) ||
      voices.find((v) => v.lang?.startsWith("en"));
    if (preferredVoice) {
      utterance.voice = preferredVoice;
    }

    utterance.onend = () => setIsSpeakingModel(false);
    utterance.onerror = () => setIsSpeakingModel(false);

    setIsSpeakingModel(true);
    window.speechSynthesis.speak(utterance);
  }, [analysis?.idealAnswer, isSpeakingModel, speechSupported]);

  const delivery = analysis?.deliveryMetrics || null;
  const nlp = analysis?.nlpMetrics || null;
  const vocal = delivery?.vocalEnergy || null;

  const reportCards = useMemo(() => {
    if (Array.isArray(analysis?.reportCard) && analysis.reportCard.length > 0) {
      return analysis.reportCard;
    }
    return buildLegacyCards(analysis);
  }, [analysis]);

  const overallScore = useMemo(() => {
    if (typeof analysis?.overallScore === "number") return analysis.overallScore;
    const vals = reportCards.map((c) => Number(c.score)).filter((n) => Number.isFinite(n));
    if (vals.length === 0) return 0;
    return Number((vals.reduce((a, b) => a + b, 0) / vals.length).toFixed(1));
  }, [analysis, reportCards]);

  const transcriptTokens = useMemo(() => tokenizeTranscript(transcript), [transcript]);

  const fillerBreakdownList = useMemo(() => {
    if (!nlp?.fillerBreakdown) return [];
    return Object.entries(nlp.fillerBreakdown).sort((a, b) => b[1] - a[1]);
  }, [nlp]);

  return (
    <div className="animate-fade-in-up space-y-6 pb-20 w-full max-w-6xl mx-auto">
      {/* Prompt & Overall Score Banner */}
      <div className="bg-zinc-900/40 border border-zinc-800/60 rounded-3xl p-5 sm:p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            {track && (
              <span className="px-2.5 py-1 rounded-lg bg-violet-500/10 border border-violet-500/20 text-violet-300 text-[10px] font-bold uppercase tracking-widest">
                {track}
              </span>
            )}
            {difficulty && (
              <span className="px-2.5 py-1 rounded-lg bg-zinc-800/80 border border-zinc-700/60 text-zinc-400 text-[10px] font-bold uppercase tracking-widest">
                {difficulty}
              </span>
            )}
            {previousAttempt && (
              <span className="px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 text-[10px] font-bold uppercase tracking-widest">
                Attempt #{previousAttempt.attemptNumber}
              </span>
            )}
            {analysis?.aiFallback && (
              <span className="px-2.5 py-1 rounded-lg bg-amber-500/10 border border-amber-500/30 text-amber-300 text-[10px] font-bold uppercase tracking-widest">
                Zero-AI Acoustic Mode
              </span>
            )}
          </div>

          <div className="flex items-center gap-4">
            {onDone && doneLabel.includes("Analytics") && (
              <button
                onClick={onDone}
                className="flex items-center gap-1.5 text-xs text-zinc-400 hover:text-white transition-colors cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" /> {doneLabel}
              </button>
            )}
            <div className="flex items-baseline gap-1.5 px-3.5 py-1.5 rounded-2xl bg-zinc-950/70 border border-zinc-800">
              <span className="text-[10px] font-black text-zinc-500 uppercase tracking-widest">Overall</span>
              <span className="text-xl font-black text-white tabular-nums">{overallScore}</span>
              <span className="text-[11px] font-bold text-zinc-500">/10</span>
            </div>
          </div>
        </div>

        {topic && (
          <p className="text-base sm:text-lg font-bold text-zinc-100 leading-snug">
            &ldquo;{topic}&rdquo;
          </p>
        )}

        {previousAttempt && (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <DeltaPill label="Depth" prev={previousAttempt.depthScore} curr={analysis?.depthScore} />
            <DeltaPill label="Structure" prev={previousAttempt.structureScore} curr={analysis?.structureScore} />
            <DeltaPill label="Clarity" prev={previousAttempt.clarityScore} curr={analysis?.clarityScore} />
            <DeltaPill label="Delivery" prev={previousAttempt.deliveryScore} curr={analysis?.deliveryScore} />
            <DeltaPill label="Fillers" prev={previousAttempt.fillerWordsCount} curr={analysis?.fillerWordsCount} lowerIsBetter />
            {previousAttempt.wpm && delivery?.wpm && (
              <DeltaPill label="Pace" prev={previousAttempt.wpm} curr={delivery.wpm} suffix=" WPM" />
            )}
          </div>
        )}
      </div>

      {/* Main Split Grid */}
      <div className="grid lg:grid-cols-5 gap-6 sm:gap-8">
        {/* Left 3 Columns: 4-Pillar Report Card + Recording & Annotated Transcript */}
        <div className="lg:col-span-3 space-y-6">
          {/* 4-Pillar Interview Report Card */}
          <div className="grid sm:grid-cols-2 gap-4">
            {reportCards.map((item) => {
              const style = CARD_STYLES[item.key] || CARD_STYLES.clarity;
              const pct = Math.max(0, Math.min(100, (Number(item.score) || 0) * 10));
              const showImprove = typeof item.improvement === "string" && item.improvement.trim().length > 0;

              return (
                <div
                  key={item.key}
                  className={`bg-zinc-900/50 border ${style.border} rounded-3xl p-5 flex flex-col justify-between space-y-4`}
                >
                  <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-black uppercase tracking-wider text-zinc-100">
                          {item.label}
                        </h3>
                        <span className="text-[10px] font-semibold text-zinc-500">
                          {item.source}
                        </span>
                      </div>
                      <div className={`text-2xl font-black tabular-nums ${style.text}`}>
                        {item.score}
                        <span className="text-[11px] font-bold opacity-45">/10</span>
                      </div>
                    </div>

                    <div className="h-1.5 w-full bg-zinc-800/80 rounded-full overflow-hidden">
                      <div
                        className={`h-full ${style.bar} rounded-full transition-all duration-700`}
                        style={{ width: `${pct}%` }}
                      />
                    </div>

                    <p className="text-xs text-zinc-300 leading-relaxed">
                      <span className="text-[10px] font-black uppercase tracking-wider text-zinc-500 block mb-0.5">
                        Why this score
                      </span>
                      {item.reason}
                    </p>
                  </div>

                  {showImprove ? (
                    <div className="bg-zinc-950/60 border border-zinc-800/80 rounded-2xl p-3">
                      <span className="text-[10px] font-black uppercase tracking-wider text-amber-400 flex items-center gap-1 mb-0.5">
                        <ArrowUpRight className="w-3 h-3" /> How to improve
                      </span>
                      <p className="text-xs text-zinc-300 leading-relaxed">{item.improvement}</p>
                    </div>
                  ) : Number(item.score) >= 9.5 ? (
                    <div className="flex items-center gap-1.5 text-[11px] font-bold text-emerald-400 pt-1">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Nailed this criterion
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          {/* Audio Playback + Highlighted Transcript + Acoustic Telemetry */}
          {(audioUrl || transcript || delivery) && (
            <div className="bg-zinc-900/40 border border-zinc-800/60 rounded-3xl p-6 space-y-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-xs font-black text-zinc-400 uppercase tracking-widest flex items-center gap-2">
                  <FileAudio className="w-4 h-4 text-sky-400" /> Recording &amp; Speech Telemetry
                </h3>
                {nlp && (
                  <div className="flex flex-wrap items-center gap-2 text-[10px] font-bold uppercase tracking-wider">
                    <span className="px-2 py-0.5 rounded bg-zinc-800 text-zinc-300">
                      {nlp.wordCount} words
                    </span>
                    <span className="px-2 py-0.5 rounded bg-sky-500/10 text-sky-300 border border-sky-500/20">
                      {nlp.lexicalDiversity}% vocab richness
                    </span>
                  </div>
                )}
              </div>

              {delivery && (
                <div className="grid grid-cols-3 gap-3">
                  <div className="bg-zinc-950/50 border border-zinc-800/60 rounded-2xl p-3">
                    <div className="flex items-center gap-1.5 text-[10px] text-zinc-500 font-bold uppercase tracking-wider">
                      <Gauge className="w-3.5 h-3.5 text-sky-400" /> Pace
                    </div>
                    <div className="text-sm font-bold text-zinc-100 mt-0.5">
                      {delivery.wpm ? `${delivery.wpm} WPM` : "—"}
                    </div>
                    <div className="text-[10px] text-zinc-500">{delivery.pacing}</div>
                  </div>

                  <div className="bg-zinc-950/50 border border-zinc-800/60 rounded-2xl p-3">
                    <div className="flex items-center gap-1.5 text-[10px] text-zinc-500 font-bold uppercase tracking-wider">
                      <PauseCircle className="w-3.5 h-3.5 text-amber-400" /> Pauses
                    </div>
                    <div className="text-sm font-bold text-zinc-100 mt-0.5">
                      {delivery.awkwardPausesCount} freezes
                    </div>
                    <div className="text-[10px] text-zinc-500 truncate">
                      {delivery.awkwardPauses?.length > 0
                        ? `max ${delivery.longestPauseSec}s`
                        : `${delivery.silencePercentage}% dead air`}
                    </div>
                  </div>

                  <div className="bg-zinc-950/50 border border-zinc-800/60 rounded-2xl p-3">
                    <div className="flex items-center gap-1.5 text-[10px] text-zinc-500 font-bold uppercase tracking-wider">
                      <Volume2 className="w-3.5 h-3.5 text-violet-400" /> Voice
                    </div>
                    <div className="text-sm font-bold text-zinc-100 mt-0.5 truncate">
                      {vocal ? vocal.vocalProfile : "Audio OK"}
                    </div>
                    <div className="text-[10px] text-zinc-500">
                      {vocal ? `Energy ${vocal.avgEnergy}/100` : `${delivery.durationSec}s total`}
                    </div>
                  </div>
                </div>
              )}

              {audioUrl && (
                <div className="flex justify-center">
                  <AudioPlayer src={audioUrl} fallbackDuration={delivery?.durationSec || 0} />
                </div>
              )}

              {transcript && (
                <div className="bg-zinc-950/60 border border-zinc-800/60 rounded-2xl p-4 sm:p-5 space-y-3">
                  <p className="text-sm text-zinc-200 leading-relaxed">
                    {transcriptTokens.map((tok, idx) =>
                      tok.kind === "filler" ? (
                        <mark
                          key={idx}
                          className="px-1.5 py-0.5 mx-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/30 font-semibold"
                          title="Filler crutch"
                        >
                          {tok.text}
                        </mark>
                      ) : tok.kind === "hedge" ? (
                        <mark
                          key={idx}
                          className="px-1 py-0.5 mx-0.5 rounded bg-amber-500/15 text-amber-300 border border-amber-500/30 font-medium"
                          title="Hedging / tentative phrasing"
                        >
                          {tok.text}
                        </mark>
                      ) : (
                        <span key={idx}>{tok.text}</span>
                      )
                    )}
                  </p>

                  {fillerBreakdownList.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-zinc-800/50">
                      <span className="text-[10px] font-bold text-zinc-500 uppercase tracking-wider mr-1">
                        Fillers ({nlp.fillerDensity}%):
                      </span>
                      {fillerBreakdownList.map(([word, count]) => (
                        <span
                          key={word}
                          className="px-2 py-0.5 rounded-full bg-rose-500/10 border border-rose-500/20 text-[10px] font-bold text-rose-300"
                        >
                          &ldquo;{word}&rdquo; &times;{count}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* Right 2 Columns: "10% Better" Answer + Attempt Timeline + Actions */}
        <div className="lg:col-span-2 space-y-6">
          <div className="bg-gradient-to-br from-violet-600/10 to-transparent border border-violet-500/20 rounded-3xl p-6 sm:p-8 space-y-6 lg:sticky lg:top-6">
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[10px] font-black text-violet-400 uppercase tracking-widest flex items-center gap-1.5">
                  <Sparkles className="w-3.5 h-3.5" /> 10% Better Upgrade
                </span>
                {speechSupported && analysis?.idealAnswer && (
                  <button
                    type="button"
                    onClick={toggleSpeakIdealAnswer}
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full border text-[11px] font-bold transition-all cursor-pointer active:scale-95 ${
                      isSpeakingModel
                        ? "bg-rose-500/15 border-rose-500/40 text-rose-300 hover:bg-rose-500/25"
                        : "bg-violet-500/15 border-violet-500/30 text-violet-200 hover:bg-violet-500/25"
                    }`}
                  >
                    {isSpeakingModel ? (
                      <>
                        <Square className="w-3 h-3 fill-current" /> Stop
                      </>
                    ) : (
                      <>
                        <Volume2 className="w-3.5 h-3.5" /> Listen
                      </>
                    )}
                  </button>
                )}
              </div>
              <h3 className="text-xl font-bold text-white">Refined Using Your Vocabulary</h3>
              <p className="text-[11px] text-zinc-400">
                Gradually sharpens your own words and structure without robotic textbook jargon.
              </p>
            </div>

            {analysis?.idealAnswer ? (
              <p className="text-zinc-200 text-sm leading-relaxed italic opacity-95">
                &ldquo;{analysis.idealAnswer}&rdquo;
              </p>
            ) : (
              <p className="text-zinc-500 text-xs italic">
                Model rewrite unavailable for this clip — check your transcript highlights on the left and retry to test your adjustments.
              </p>
            )}

            {attempts && attempts.length > 1 && (
              <div className="pt-4 border-t border-violet-500/20 space-y-2.5">
                <span className="text-[10px] font-black text-zinc-400 uppercase tracking-widest block">
                  Attempts on This Prompt ({attempts.length})
                </span>
                <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                  {attempts.map((att, idx) => {
                    const isCurrent = activeSessionId && att.session_id === activeSessionId;
                    const scoreLabel = att.overall_score ?? att.clarity_score ?? "—";
                    return (
                      <button
                        key={att.session_id}
                        type="button"
                        disabled={!onSelectAttempt || isCurrent}
                        onClick={() => onSelectAttempt && onSelectAttempt(att.session_id)}
                        className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-left text-xs transition-all ${
                          isCurrent
                            ? "bg-violet-500/20 border-violet-400/50 text-white font-semibold"
                            : "bg-zinc-900/60 border-zinc-800/80 text-zinc-400 hover:border-zinc-700 hover:text-zinc-200 cursor-pointer"
                        }`}
                      >
                        <span>
                          #{idx + 1} · {new Date(att.created_at).toLocaleDateString(undefined, { month: "short", day: "numeric" })}
                        </span>
                        <span className="font-mono text-[11px] tabular-nums">
                          Score {scoreLabel}/10 · {att.wpm ? `${att.wpm} WPM` : `${att.filler_word_count ?? 0} fillers`}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-3 pt-2">
              {onRetry && (
                <button
                  onClick={onRetry}
                  className="w-full py-3.5 rounded-2xl bg-gradient-to-r from-violet-600 to-indigo-600 text-white font-black text-xs uppercase tracking-widest hover:brightness-110 transition-all cursor-pointer flex items-center justify-center gap-2 shadow-lg shadow-violet-500/20 active:scale-[0.98]"
                >
                  <RotateCcw className="w-4 h-4" /> Retry Same Question
                </button>
              )}
              {onDone && (
                <button
                  onClick={onDone}
                  className="w-full py-3.5 rounded-2xl bg-zinc-100 text-zinc-950 font-black text-xs uppercase tracking-widest hover:bg-white transition-all cursor-pointer active:scale-[0.98]"
                >
                  {doneLabel}
                </button>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
