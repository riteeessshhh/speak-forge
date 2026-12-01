/**
 * topics.js — Curated Offline/Fallback Question Bank for SpeakForge
 *
 * Mirrors the exact 1,500-question PostgreSQL seed bank:
 *   - Technical   (500: 200 easy, 200 medium, 100 hard)
 *   - Situational (500: 200 easy, 200 medium, 100 hard)
 *   - Unscripted  (500: 200 easy, 200 medium, 100 hard)
 */

import questions from "./questions.json";

export const tracks = questions.reduce(
  (acc, item) => {
    if (!acc[item.track]) acc[item.track] = [];
    acc[item.track].push({
      text: item.text,
      difficulty: item.difficulty,
      isBehavioral: Boolean(item.isBehavioral),
    });
    return acc;
  },
  { Technical: [], Situational: [], Unscripted: [] }
);

export const TRACK_META = {
  Technical: {
    description: "CN, OOPS, OS, DBMS, System Design & verbal DSA problems answerable in minutes.",
    icon: "Cpu",
    color: "sky",
    gradient: "from-sky-400 to-indigo-600",
    bgGlow: "rgba(56, 189, 248, 0.08)",
  },
  Situational: {
    description: "HR, behavioral, and workplace leadership scenarios built for STAR answers.",
    icon: "Building2",
    color: "emerald",
    gradient: "from-emerald-400 to-teal-600",
    bgGlow: "rgba(52, 211, 153, 0.08)",
  },
  Unscripted: {
    description: "Random creative, philosophical, and everyday prompts for spontaneous fluency.",
    icon: "Shuffle",
    color: "violet",
    gradient: "from-violet-400 to-purple-600",
    bgGlow: "rgba(167, 139, 250, 0.08)",
  },
};

export const DIFFICULTY_META = {
  easy: { label: "Easy", color: "emerald", emoji: "🌱" },
  medium: { label: "Medium", color: "amber", emoji: "⚡" },
  hard: { label: "Hard", color: "rose", emoji: "🔥" },
};

export function getRandomTopic(trackName, difficulty, excludeTopic = null) {
  const trackTopics = tracks[trackName];
  if (!trackTopics) return null;

  const fullPool = trackTopics.filter((t) => t.difficulty === difficulty);
  if (fullPool.length === 0) return null;

  const filtered = excludeTopic && fullPool.length > 1
    ? fullPool.filter((t) => t.text !== excludeTopic)
    : fullPool;
  const pool = filtered.length > 0 ? filtered : fullPool;

  const chosen = pool[Math.floor(Math.random() * pool.length)];
  return {
    track: trackName,
    topic: chosen.text,
    difficulty: chosen.difficulty,
    isBehavioral: chosen.isBehavioral || false,
  };
}

export function getTopicCount(trackName, difficulty) {
  const trackTopics = tracks[trackName];
  if (!trackTopics) return 0;
  if (!difficulty) return trackTopics.length;
  return trackTopics.filter((t) => t.difficulty === difficulty).length;
}
