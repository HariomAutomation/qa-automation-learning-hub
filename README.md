# QA Automation Engineer Learning Hub

Interactive Beginner-to-Advanced **QA Automation Engineer** study platform supporting both a **local Node 24 + SQLite (`node:sqlite`) server** and a **100% standalone GitHub Pages static deployment** powered by SQLite WASM (`sql.js`) + `localStorage`.

## Deployment Modes

### 1. Local Full-Stack Mode (Node 24 + `node:sqlite`)
```bash
# 1. Install dependencies (Playwright, TypeScript, @types/node, sql.js)
npm install

# 2. Initialize & seed SQLite database (WAL mode, foreign_keys=ON)
npm run db:reset

# 3. Start the Learning Hub server at http://127.0.0.1:4190
npm start
```

### 2. GitHub Pages Standalone Mode (Static Bundle in `dist-pages/`)
When hosted on GitHub Pages (such as `https://hariomautomation.github.io/qa-automation-learning-hub/`) with no Node backend, the app automatically falls back to its **Browser Sandbox Mode**:
- Loads curriculum JSON datasets from `./data/*.json`
- Initializes an in-memory SQLite WASM engine (`./vendor/sql-wasm.js` + `./vendor/sql-wasm.wasm`) from `./db/schema.sql` and `./db/seed.sql`
- Persists lesson progress, SM-2 flashcard reviews, lab attempts, and study notes in `localStorage`
- Simulates all Car Rental, Banking LC, RealPage, RAG, and MCP sandbox endpoints directly in the browser

Build the static bundle locally:
```bash
npm run build:pages
```
Automated deployment is configured in [`.github/workflows/pages.yml`](.github/workflows/pages.yml) on push to `main` or manual `workflow_dispatch`.

## Key Endpoints (Local Server Mode)

### Learning Hub APIs
- `GET /api/health` — Database & server health check with table listing
- `GET /api/curriculum` — Loads roadmap, lessons, flashcards, mnemonics, SQL labs, practical labs, exam drills + progress snapshot
- `GET /api/progress` — Returns saved lesson progress, flashcard reviews, lab attempts, study notes, and readiness stats
- `POST /api/progress/lesson` — Upserts `{ lessonId, stageId?, completed, confidence }`
- `POST /api/flashcards/review` — Applies SM-2 spaced repetition for `{ cardId, rating: 'again'|'hard'|'good'|'easy' }`
- `POST /api/sql/execute` — Executes single-statement read-only SQL (`SELECT`/`WITH`/`EXPLAIN`) on a `readOnly: true` SQLite handle (max 100 rows) and optionally grades `labId`
- `POST /api/labs/submit` — Evaluates practical labs & exam drills against `data/practical_labs.json` / `data/exam_drills.json`
- `POST /api/notes` — Saves personal study notes `{ topicId, noteText }`
- `POST /api/admin/reset-progress` — Clears only learning progress tables while preserving seeded domain data

### Domain Sandbox APIs
- `POST /api/sandbox/auth/token` — Issues Bearer token for `{"username":"qa-automation","apiKey":"qa-exam-key-2026"}`
- `GET /api/sandbox/vehicles`, `POST /api/sandbox/bookings`, `GET /api/sandbox/bookings/:id`, `DELETE /api/sandbox/bookings/:id`
- `GET /api/sandbox/lcs`, `POST /api/sandbox/lcs/:id/amend`
- `GET /api/sandbox/properties`, `POST /api/sandbox/tours`
- `POST /api/sandbox/rag/ask`
- `GET /api/sandbox/mcp/tools`, `POST /api/sandbox/mcp/call`

## Verification Commands

```bash
npm run typecheck
npm run db:reset
npm run build:pages
npm test
```
