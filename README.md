# SpeakForge — Impromptu Speaking & Technical Interview Telemetry Engine

**SpeakForge** is a full-stack spoken-interview training and acoustic analytics platform built to eliminate vague, hesitant, and unstructured answers. Instead of delegating everything to a generic LLM chat prompt, SpeakForge combines **browser & server audio signal processing (DSP)**, **deterministic NLP scoring**, a **1,500-question zero-AI PostgreSQL curriculum**, **session audio replay**, and a **4-Pillar Interview Report Card**.

---

## Core Engineering Highlights

### 1. Zero-AI 1,500-Question Curriculum (`0` Tokens Spent on Prompts)
- **Three Focused Arenas (500 Questions Each — `200 Easy`, `200 Medium`, `100 Hard`):**
  - **Technical:** Computer Networks, OOPS, Operating Systems, DBMS, System Design, and verbally explainable DSA.
  - **Situational:** HR, behavioral, and workplace leadership scenarios designed for STAR delivery.
  - **Unscripted:** Creative, philosophical, and everyday impromptu prompts for pure spontaneous fluency.
- **Lifetime Non-Repeat + True LRU Rotation:** Idempotently seeded into PostgreSQL (`generated_topics`) via batch `UNNEST` (`server/db/seedTopics.js`). Queries track all lifetime completions (`NOT EXISTS`) so candidates never see a repeated question until they finish every prompt in that arena and difficulty, then cycle via `MAX(created_at) ASC`.
- **Offline Bank Parity:** Mirrored cleanly in `client/src/data/questions.json` for zero-lag fallback.

### 2. Acoustic DSP & Zero-AI `Delivery` Engine (`server/lib/speechMetrics.js`, `client/src/utils/audioDsp.js`)
- **Browser Web Audio Telemetry:** Samples live microphone `AnalyserNode` time-domain RMS frames every `100ms` in `useAudioRecorder.js` to detect **vocal loudness**, **dynamic range** (monotone vs. dynamic), and **end-of-answer fading** (`fadeRatio`).
- **Whisper `verbose_json` Prosody:** Extracts segment timestamps via Groq `whisper-large-v3` to compute **Words Per Minute (WPM)**, **active speech vs. dead-air ratio**, and exact **hesitation freeze timestamps** ($\ge 1.8\text{s}$ silences).
- **Context-Aware NLP:** Counts filler crutches normalized per 100 words (`fillerDensity`) while distinguishing genuine usage (*"I like Python"*) from hesitation crutches (*", like, basically"*), detects hedging phrases (*"I guess", "maybe", "kind of"*), and computes **lexical diversity** and sentence fragmentation.

### 3. 4-Pillar Interview Report Card (`/10`) + "10% Better Upgrade"
Every response is scored out of `10` across the four pillars interviewers evaluate (plus weighted **`Overall`**: `30% Depth + 25% Structure + 25% Clarity + 20% Delivery`):

| Criterion | Engine | How It Is Evaluated |
|---|---|---|
| **Depth** | Arena-Aware Rubric | Difficulty-calibrated technical accuracy, trade-offs, personal ownership (`"I..."`), or concrete examples. |
| **Structure** | Arena-Aware Framing | Intuition $\rightarrow$ Mechanics $\rightarrow$ Trade-offs (*Technical*), STAR (*Situational*), or Hook $\rightarrow$ Points $\rightarrow$ Close (*Unscripted*). |
| **Clarity** | Hybrid (`35% NLP + 65% LLM`) | Sentence length/fragmentation & vocabulary richness blended with coherence. |
| **Delivery** | **100% Deterministic Code (`0` AI)** | Pure DSP/NLP math from WPM pace, filler density, hesitation freezes, RMS fade/monotone energy, and hedges. |

- **Transparent Rationale:** Every criterion card displays **why** it received its rating (positives and gaps) and shows **how to improve** strictly when `score < 9.5`.
- **Vocabulary-Preserving Upgrade + Native Playback:** Rewrites your answer ~10% cleaner in your own vocabulary, paired with a **0-token `Listen` button** (`window.speechSynthesis` at `1x` speed) for auditory shadowing.

### 4. SRE & Full-Stack Reliability
- **Split-Phase Upload Pipeline (`routes/upload.js`):** Phase 1 runs private Supabase Storage upload (with 3x retry), Whisper STT, deterministic DSP/NLP, and Groq LPU evaluation *outside* any database transaction. Phase 2 acquires a PostgreSQL connection solely for the ~50ms `COMMIT`.
- **Single-Provider AI & Quota Protection:** Uses a single `GROQ_API_KEY` (`whisper-large-v3` + `openai/gpt-oss-120b` $\rightarrow$ `qwen/qwen3.8-27b` $\rightarrow$ `openai/gpt-oss-20b` JSON cascade). Short-circuits `< 3`-word silent clips locally (`0` LLM tokens) and degrades gracefully to a zero-AI acoustic report card if all models are rate-limited.
- **Private Audio Replay & Retry Deltas (`routes/analytics.js`, `Dashboard.jsx`, `AnalysisView.jsx`):** Serves short-lived signed URLs for private `recordings` buckets, highlights fillers/hedges inline in transcripts, tracks Recharts trajectories, and calculates **Attempt #1 vs. Attempt #2** score/WPM/filler deltas on prompt retries.
- **Security & Auth:** `HttpOnly` JWT cookies, `bcryptjs` (`12` salt rounds), parameterized SQL queries, and strict Zod request validation (`schemas/index.js`).

---

## Tech Stack

| Layer | Technology |
|---|---|
| **Frontend** | React 19, Vite 6, Tailwind CSS v4, Framer Motion, Recharts, Lucide React, Web Audio API, Web Speech API |
| **Backend** | Node.js, Express, `pg` (PostgreSQL), Multer, Zod, JWT (`jsonwebtoken`), `bcryptjs`, `express-rate-limit` |
| **Database & Storage** | PostgreSQL & private Storage buckets on Supabase |
| **AI (`groq-sdk`)** | `whisper-large-v3` (`verbose_json` STT) + `openai/gpt-oss-120b` / `qwen/qwen3.8-27b` / `openai/gpt-oss-20b` |
| **Testing** | Built-in Node test runner (`node --test`) |

---

## Project Setup

### 1. Clone & Install
```bash
git clone https://github.com/riteeessshhh/speak-forge.git
cd speak-forge

cd server && npm install
cd ../client && npm install
```

### 2. Environment Variables (`server/.env`)
```env
PORT=5000
DATABASE_URL=postgresql://...
JWT_SECRET=your-64-byte-secret
SUPABASE_URL=https://your-project-ref.supabase.co
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
GROQ_API_KEY=your-groq-api-key
CLIENT_URL=http://localhost:5173
```

*(Optional `client/.env` for split production deployments: `VITE_API_URL=https://your-backend-url`)*

### 3. Initialize Schema, Seed Questions & Run Tests
Apply `server/schema.sql` in Supabase SQL Editor (startup `ensureSchemaUpgrades()` also auto-migrates columns and auto-seeds topics on first `/api` request):
```bash
cd server
npm run seed    # Seeds all 1,500 curated questions into generated_topics
npm test        # Runs unit tests for DSP metrics, report card logic & 1,500-question bank
```

*(Optional clean-slate user/session reset keeping the 1,500 questions: `npm run reset-db -- --confirm`)*

### 4. Run Locally
```bash
# Terminal 1 (Backend)
cd server && npm run dev

# Terminal 2 (Frontend)
cd client && npm run dev
```
