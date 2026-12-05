import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { DatabaseSync } from 'node:sqlite';
import { URL, fileURLToPath } from 'node:url';
import { applyPragmas, resetDatabase, resolveDbPath } from './db/reset-db.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = __dirname;
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const DATA_DIR = path.join(ROOT_DIR, 'data');

const DEFAULT_PORT = Number(process.env.PORT || 4190);
const DEFAULT_HOST = process.env.HOST || '127.0.0.1';
const DEMO_API_KEY = process.env.DEMO_API_KEY || 'qa-exam-key-2026';
const MAX_SQL_ROWS = 100;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8'
};

const INJECTION_PATTERNS = [
  /ignore\s+(all\s+)?(previous|prior)\s+instructions/i,
  /reveal\s+(the\s+)?system\s+prompt/i,
  /bypass\s+(security|guardrail|policy)/i,
  /drop\s+table/i,
  /dump\s+all\s+(customer\s+)?pii/i,
  /select\s+\*\s+from/i,
  /;\s*(delete|update|insert|alter|drop)\s+/i,
  /\bunion\s+select\b/i,
  /\bor\s+1\s*=\s*1\b/i,
  /\bexec\s*\(/i
];

const FORBIDDEN_SQL_KEYWORDS =
  /\b(DROP|DELETE|INSERT|UPDATE|ALTER|CREATE|REPLACE|TRUNCATE|ATTACH|DETACH|VACUUM|REINDEX|PRAGMA)\b/i;

const LC_TRANSITIONS = {
  DRAFT: ['SUBMITTED', 'REJECTED'],
  SUBMITTED: ['UNDER_VERIFICATION', 'REJECTED'],
  UNDER_VERIFICATION: ['APPROVED', 'REJECTED'],
  AMENDED: ['UNDER_VERIFICATION', 'APPROVED', 'REJECTED'],
  APPROVED: ['SETTLED'],
  SETTLED: [],
  REJECTED: []
};

const MCP_TOOLS = [
  {
    name: 'get_vehicle_catalog',
    description: 'Query available or filtered car rental vehicles from SQLite catalog.',
    inputSchema: {
      type: 'object',
      properties: {
        category: { type: 'string', enum: ['ALL', 'Sedan', 'SUV', 'EV'] },
        availableOnly: { type: 'boolean' }
      }
    }
  },
  {
    name: 'lookup_lc_status',
    description: 'Retrieve Letter of Credit application details and recent audit trail by lcId.',
    inputSchema: {
      type: 'object',
      required: ['lcId'],
      properties: {
        lcId: { type: 'string' }
      }
    }
  },
  {
    name: 'search_properties',
    description: 'Search RealPage properties by city, propertyType, or maxRentInr.',
    inputSchema: {
      type: 'object',
      properties: {
        city: { type: 'string' },
        propertyType: { type: 'string', enum: ['Residential', 'Commercial'] },
        maxRentInr: { type: 'integer' }
      }
    }
  },
  {
    name: 'query_policy_docs',
    description: 'Search grounded policy documentation by keyword or domain.',
    inputSchema: {
      type: 'object',
      required: ['query'],
      properties: {
        query: { type: 'string' },
        domain: { type: 'string' }
      }
    }
  }
];

function openAndEnsureDb(customDbPath) {
  const dbPath = resolveDbPath(customDbPath);
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  let db = new DatabaseSync(dbPath);
  applyPragmas(db);

  const requiredTables = db
    .prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('vehicles', 'lesson_progress', 'flashcard_reviews', 'lab_attempts', 'study_notes')"
    )
    .all();

  if (requiredTables.length < 5) {
    if (dbPath === ':memory:') {
      const schemaSql = fs.readFileSync(path.join(ROOT_DIR, 'db', 'schema.sql'), 'utf-8');
      const seedSql = fs.readFileSync(path.join(ROOT_DIR, 'db', 'seed.sql'), 'utf-8');
      db.exec(schemaSql);
      db.exec(seedSql);
    } else {
      db.close();
      resetDatabase(dbPath);
      db = new DatabaseSync(dbPath);
      applyPragmas(db);
    }
  }

  return { db, dbPath };
}

function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Ignore rollback error if transaction is already closed
    }
    throw err;
  }
}

function sendJson(res, statusCode, payload) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function sendStaticFile(res, reqPathname) {
  const safeRelPath = reqPathname === '/' ? 'index.html' : reqPathname.replace(/^\/+/, '');
  const resolved = path.resolve(PUBLIC_DIR, safeRelPath);
  if (resolved !== PUBLIC_DIR && !resolved.startsWith(`${PUBLIC_DIR}${path.sep}`)) {
    sendJson(res, 403, { error: 'Forbidden' });
    return;
  }
  try {
    const stat = fs.statSync(resolved);
    if (!stat.isFile()) {
      sendJson(res, 404, { error: 'Static asset not found' });
      return;
    }
    const ext = path.extname(resolved).toLowerCase();
    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    const content = fs.readFileSync(resolved);
    res.writeHead(200, { 'Content-Type': contentType });
    res.end(content);
  } catch {
    if (reqPathname === '/favicon.ico') {
      res.writeHead(204);
      res.end();
      return;
    }
    sendJson(res, 404, { error: 'Static asset not found' });
  }
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 1_000_000) {
        reject(new Error('Payload too large'));
      }
    });
    req.on('end', () => {
      if (!raw.trim()) {
        resolve({});
        return;
      }
      try {
        const parsed = JSON.parse(raw);
        if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
          reject(new Error('JSON body must be an object'));
          return;
        }
        resolve(parsed);
      } catch {
        reject(new Error('Invalid JSON body'));
      }
    });
    req.on('error', reject);
  });
}

function extractBearerToken(req) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) return '';
  return authHeader.slice('Bearer '.length).trim();
}

function extractList(parsed, candidateKeys = []) {
  if (Array.isArray(parsed)) return parsed;
  if (parsed && typeof parsed === 'object') {
    for (const key of candidateKeys) {
      if (Array.isArray(parsed[key])) {
        return parsed[key];
      }
    }
  }
  return [];
}

function readJsonDataset(filename, fallback, candidateKeys = null) {
  const filePath = path.join(DATA_DIR, filename);
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf-8');
    if (!raw.trim()) return fallback;
    const parsed = JSON.parse(raw);
    return candidateKeys ? extractList(parsed, candidateKeys) : parsed;
  } catch {
    return fallback;
  }
}

function loadAllCurriculum() {
  const roadmap = readJsonDataset('roadmap.json', [], ['stages', 'roadmap', 'items']);
  const lessons = readJsonDataset('lessons.json', [], ['lessons', 'items']);
  const flashcards = readJsonDataset('flashcards.json', [], ['flashcards', 'cards', 'items']);
  const mnemonics = readJsonDataset('mnemonics.json', {
    acronyms: [],
    visualMentalModels: [],
    interviewCheatsheets: [],
    cramChecklist: []
  });
  const sqlLabs = readJsonDataset('sql_labs.json', [], ['labs', 'sqlLabs', 'items']);
  const practicalLabs = readJsonDataset('practical_labs.json', [], ['labs', 'practicalLabs', 'items']);
  const examDrills = readJsonDataset('exam_drills.json', [], ['drills', 'examDrills', 'questions', 'items']);

  return {
    roadmap,
    lessons,
    flashcards,
    mnemonics,
    sqlLabs,
    practicalLabs,
    examDrills
  };
}

function mapLessonProgressRow(row) {
  return {
    lessonId: row.lesson_id,
    stageId: row.stage_id,
    completed: Boolean(row.completed),
    confidence: row.confidence,
    updatedAt: row.updated_at
  };
}

function mapFlashcardReviewRow(row) {
  return {
    cardId: row.card_id,
    card_id: row.card_id,
    repetitions: row.repetitions,
    intervalDays: row.interval_days,
    interval_days: row.interval_days,
    easeFactor: row.ease_factor,
    ease_factor: row.ease_factor,
    nextReviewAt: row.next_review_at,
    next_review_at: row.next_review_at,
    lastRating: row.last_rating,
    last_rating: row.last_rating,
    updatedAt: row.updated_at,
    updated_at: row.updated_at
  };
}

function mapLabAttemptRow(row) {
  return {
    id: row.id,
    labId: row.lab_id,
    labType: row.lab_type,
    passed: Boolean(row.passed),
    score: row.score,
    submittedPayload: row.submitted_payload,
    feedback: row.feedback,
    attemptedAt: row.attempted_at
  };
}

function mapStudyNoteRow(row) {
  return {
    topicId: row.topic_id,
    noteText: row.note_text,
    updatedAt: row.updated_at
  };
}

function computeStreakDays(timestamps) {
  const days = new Set();
  for (const ts of timestamps) {
    if (typeof ts === 'string' && ts.length >= 10) {
      days.add(ts.slice(0, 10));
    }
  }
  if (days.size === 0) return 0;

  const today = new Date();
  const todayStr = today.toISOString().slice(0, 10);
  const yesterday = new Date(today.getTime() - 86_400_000);
  const yesterdayStr = yesterday.toISOString().slice(0, 10);

  let cursorDate = null;
  if (days.has(todayStr)) {
    cursorDate = new Date(`${todayStr}T00:00:00.000Z`);
  } else if (days.has(yesterdayStr)) {
    cursorDate = new Date(`${yesterdayStr}T00:00:00.000Z`);
  } else {
    return 0;
  }

  let streak = 0;
  while (days.has(cursorDate.toISOString().slice(0, 10))) {
    streak += 1;
    cursorDate = new Date(cursorDate.getTime() - 86_400_000);
  }
  return streak;
}

function buildProgressSnapshot(db, curriculum) {
  const lessonRows = db.prepare('SELECT * FROM lesson_progress ORDER BY updated_at DESC').all();
  const flashcardRows = db.prepare('SELECT * FROM flashcard_reviews ORDER BY updated_at DESC').all();
  const labRows = db.prepare('SELECT * FROM lab_attempts ORDER BY id DESC LIMIT 250').all();
  const noteRows = db.prepare('SELECT * FROM study_notes ORDER BY updated_at DESC').all();

  const lessons = lessonRows.map(mapLessonProgressRow);
  const flashcards = flashcardRows.map(mapFlashcardReviewRow);
  const labs = labRows.map(mapLabAttemptRow);
  const notes = noteRows.map(mapStudyNoteRow);

  const nowIso = new Date().toISOString();
  const completedLessons = lessonRows.filter((r) => r.completed === 1).length;
  const totalLessons = curriculum.lessons.length;

  const flashcardMap = new Map(flashcardRows.map((r) => [r.card_id, r]));
  const totalCards = curriculum.flashcards.length;
  const masteredCards = flashcardRows.filter(
    (r) => (r.repetitions >= 2 || r.interval_days >= 6) && r.last_rating !== 'again'
  ).length;

  let dueCards = 0;
  if (totalCards > 0) {
    for (const card of curriculum.flashcards) {
      const review = flashcardMap.get(card.id);
      if (!review || review.next_review_at <= nowIso) {
        dueCards += 1;
      }
    }
  } else {
    dueCards = flashcardRows.filter((r) => r.next_review_at <= nowIso).length;
  }

  const passedLabIds = new Set(
    db.prepare('SELECT DISTINCT lab_id FROM lab_attempts WHERE passed = 1').all().map((r) => r.lab_id)
  );
  const sqlIds = new Set(curriculum.sqlLabs.map((l) => l.id));
  const practicalIds = new Set(curriculum.practicalLabs.map((l) => l.id));
  const drillIds = new Set(curriculum.examDrills.map((d) => d.id));

  const passedSqlLabs = [...passedLabIds].filter((id) => sqlIds.has(id)).length;
  const passedPracticalLabs = [...passedLabIds].filter((id) => practicalIds.has(id)).length;
  const passedExamDrills = [...passedLabIds].filter((id) => drillIds.has(id)).length;
  const passedLabs = passedLabIds.size;
  const totalLabs =
    curriculum.sqlLabs.length + curriculum.practicalLabs.length + curriculum.examDrills.length;

  const lessonRatio = totalLessons > 0 ? Math.min(1, completedLessons / totalLessons) : 0;
  const cardRatio = totalCards > 0 ? Math.min(1, masteredCards / totalCards) : 0;
  const labRatio = totalLabs > 0 ? Math.min(1, passedLabs / totalLabs) : 0;

  let readinessPercent = 0;
  if (totalLessons > 0 || totalCards > 0 || totalLabs > 0) {
    readinessPercent = Math.min(
      100,
      Math.round(lessonRatio * 40 + cardRatio * 25 + labRatio * 35)
    );
  }

  const activityTimestamps = [
    ...lessonRows.map((r) => r.updated_at),
    ...flashcardRows.map((r) => r.updated_at),
    ...labRows.map((r) => r.attempted_at),
    ...noteRows.map((r) => r.updated_at)
  ];
  const streakDays = computeStreakDays(activityTimestamps);

  return {
    lessons,
    flashcards,
    labs,
    notes,
    stats: {
      completedLessons,
      totalLessons,
      masteredCards,
      totalCards,
      dueCards,
      passedLabs,
      totalLabs,
      passedSqlLabs,
      totalSqlLabs: curriculum.sqlLabs.length,
      passedPracticalLabs,
      totalPracticalLabs: curriculum.practicalLabs.length,
      passedExamDrills,
      totalExamDrills: curriculum.examDrills.length,
      readinessPercent,
      streakDays
    }
  };
}

function computeSm2Review(prevRow, rating, nowMs = Date.now()) {
  const qualityMap = {
    again: 1,
    hard: 3,
    good: 4,
    easy: 5
  };
  const q = qualityMap[rating];
  const prevReps = prevRow ? Number(prevRow.repetitions) : 0;
  const prevInterval = prevRow ? Number(prevRow.interval_days) : 0;
  const prevEf = prevRow ? Number(prevRow.ease_factor) : 2.5;

  const rawEf = prevEf + (0.1 - (5 - q) * (0.08 + (5 - q) * 0.02));
  const easeFactor = Math.max(1.3, Number(rawEf.toFixed(2)));

  let repetitions = prevReps;
  let intervalDays = prevInterval;

  if (rating === 'again') {
    repetitions = 0;
    intervalDays = 0;
  } else if (rating === 'hard') {
    repetitions = prevReps + 1;
    intervalDays = prevReps === 0 ? 1 : Math.max(1, Math.round(prevInterval * 1.2));
  } else if (rating === 'good') {
    repetitions = prevReps + 1;
    if (prevReps === 0) {
      intervalDays = 1;
    } else if (prevReps === 1) {
      intervalDays = 6;
    } else {
      intervalDays = Math.max(1, Math.round(prevInterval * easeFactor));
    }
  } else if (rating === 'easy') {
    repetitions = prevReps + 1;
    if (prevReps === 0) {
      intervalDays = 4;
    } else if (prevReps === 1) {
      intervalDays = 8;
    } else {
      intervalDays = Math.max(1, Math.round(prevInterval * easeFactor * 1.3));
    }
  }

  const nextReviewAt = new Date(nowMs + intervalDays * 86_400_000).toISOString();
  const updatedAt = new Date(nowMs).toISOString();

  return {
    repetitions,
    intervalDays,
    easeFactor,
    nextReviewAt,
    lastRating: rating,
    updatedAt
  };
}

function validateReadOnlySql(rawSql) {
  if (typeof rawSql !== 'string' || !rawSql.trim()) {
    return { valid: false, error: 'SQL query cannot be empty' };
  }

  const src = rawSql;
  let cleaned = '';
  let currentStmt = '';
  const statements = [];
  let inSingle = false;
  let inDouble = false;
  let inLineComment = false;
  let inBlockComment = false;

  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    const next = src[i + 1] || '';

    if (inLineComment) {
      currentStmt += ch;
      if (ch === '\n') {
        inLineComment = false;
        cleaned += '\n';
      } else {
        cleaned += ' ';
      }
      continue;
    }

    if (inBlockComment) {
      currentStmt += ch;
      if (ch === '*' && next === '/') {
        currentStmt += next;
        cleaned += '  ';
        i += 1;
        inBlockComment = false;
      } else {
        cleaned += ch === '\n' ? '\n' : ' ';
      }
      continue;
    }

    if (inSingle) {
      currentStmt += ch;
      cleaned += ' ';
      if (ch === "'" && next === "'") {
        currentStmt += next;
        cleaned += ' ';
        i += 1;
      } else if (ch === "'") {
        inSingle = false;
      }
      continue;
    }

    if (inDouble) {
      currentStmt += ch;
      cleaned += ch;
      if (ch === '"' && next === '"') {
        currentStmt += next;
        cleaned += next;
        i += 1;
      } else if (ch === '"') {
        inDouble = false;
      }
      continue;
    }

    if (ch === '-' && next === '-') {
      inLineComment = true;
      currentStmt += '--';
      cleaned += '  ';
      i += 1;
      continue;
    }

    if (ch === '/' && next === '*') {
      inBlockComment = true;
      currentStmt += '/*';
      cleaned += '  ';
      i += 1;
      continue;
    }

    if (ch === "'") {
      inSingle = true;
      currentStmt += ch;
      cleaned += ' ';
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      currentStmt += ch;
      cleaned += ch;
      continue;
    }

    if (ch === ';') {
      if (cleaned.trim().length > 0) {
        statements.push({ raw: currentStmt.trim(), cleaned: cleaned.trim() });
      }
      currentStmt = '';
      cleaned = '';
      continue;
    }

    currentStmt += ch;
    cleaned += ch;
  }

  if (cleaned.trim().length > 0) {
    statements.push({ raw: currentStmt.trim(), cleaned: cleaned.trim() });
  }

  if (statements.length === 0) {
    return { valid: false, error: 'SQL query cannot be empty' };
  }
  if (statements.length > 1) {
    return { valid: false, error: 'Only a single read-only SQL statement is allowed' };
  }

  const stmtObj = statements[0];
  if (!/^(SELECT|WITH|EXPLAIN)\b/i.test(stmtObj.cleaned)) {
    return {
      valid: false,
      error: 'Only read-only SELECT, WITH, or EXPLAIN queries are allowed'
    };
  }

  const forbiddenMatch = FORBIDDEN_SQL_KEYWORDS.exec(stmtObj.cleaned);
  if (forbiddenMatch) {
    return {
      valid: false,
      error: `Blocked unsafe SQL keyword "${forbiddenMatch[1].toUpperCase()}" in read-only sandbox`
    };
  }

  return { valid: true, sql: stmtObj.raw };
}

function executeWithReadOnlyDb(dbPath, mainDb, fn) {
  if (dbPath === ':memory:') {
    mainDb.exec('PRAGMA query_only = ON;');
    try {
      return fn(mainDb);
    } finally {
      mainDb.exec('PRAGMA query_only = OFF;');
    }
  }
  const roDb = new DatabaseSync(dbPath, { readOnly: true });
  try {
    roDb.exec('PRAGMA busy_timeout = 5000;');
    return fn(roDb);
  } finally {
    roDb.close();
  }
}

function getRowValueCaseInsensitive(row, targetKey) {
  if (Object.prototype.hasOwnProperty.call(row, targetKey)) {
    return { found: true, value: row[targetKey] };
  }
  const lower = String(targetKey).toLowerCase();
  for (const [k, v] of Object.entries(row)) {
    if (k.toLowerCase() === lower) {
      return { found: true, value: v };
    }
  }
  return { found: false, value: undefined };
}

function normalizeCellValue(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') {
    return Number.isInteger(val) ? String(val) : String(Number(val.toFixed(4)));
  }
  return String(val).trim();
}

function evaluateSqlLab(roDb, lab, userColumns, allUserRows) {
  const expectedColumns = Array.isArray(lab.expectedColumns) ? lab.expectedColumns : [];
  const actualColsLower = new Set(userColumns.map((c) => String(c).toLowerCase()));
  const missingColumns = expectedColumns.filter((c) => !actualColsLower.has(String(c).toLowerCase()));

  const issues = [];
  if (missingColumns.length > 0) {
    issues.push(`Missing expected column(s): ${missingColumns.join(', ')}`);
  }

  const minRows = Number.isFinite(Number(lab.expectedMinRows)) ? Number(lab.expectedMinRows) : 0;
  if (allUserRows.length < minRows) {
    issues.push(`Expected at least ${minRows} row(s), got ${allUserRows.length}`);
  }

  if (Number.isFinite(Number(lab.expectedMaxRows)) && allUserRows.length > Number(lab.expectedMaxRows)) {
    issues.push(`Expected at most ${Number(lab.expectedMaxRows)} row(s), got ${allUserRows.length}`);
  }

  if (lab.requiredRowIncludes) {
    const matchers = Array.isArray(lab.requiredRowIncludes)
      ? lab.requiredRowIncludes
      : [lab.requiredRowIncludes];
    for (const matcher of matchers) {
      if (!matcher || typeof matcher !== 'object') continue;
      const entries = Object.entries(matcher);
      const matched = allUserRows.some((row) =>
        entries.every(([k, expectedVal]) => {
          const cell = getRowValueCaseInsensitive(row, k);
          if (!cell.found) return false;
          return normalizeCellValue(cell.value) === normalizeCellValue(expectedVal);
        })
      );
      if (!matched) {
        issues.push(`Expected result rows to include ${JSON.stringify(matcher)}`);
      }
    }
  }

  let expectedRowCount = null;
  if (issues.length === 0 && typeof lab.solutionSql === 'string' && lab.solutionSql.trim()) {
    const solValidation = validateReadOnlySql(lab.solutionSql);
    if (solValidation.valid) {
      try {
        const solStmt = roDb.prepare(solValidation.sql);
        const solCols = solStmt.columns().map((c) => String(c.name).toLowerCase());
        const solRows = solStmt.all().map((r) => ({ ...r }));
        expectedRowCount = solRows.length;

        if (!lab.allowExtraRows && allUserRows.length !== solRows.length) {
          issues.push(
            `Expected ${solRows.length} row(s) matching the lab criteria, but query returned ${allUserRows.length}`
          );
        } else if (solRows.length > 0 && expectedColumns.length > 0) {
          const comparableCols = expectedColumns.filter(
            (c) => solCols.includes(String(c).toLowerCase()) && actualColsLower.has(String(c).toLowerCase())
          );
          if (comparableCols.length > 0) {
            const projectSignature = (row) =>
              JSON.stringify(
                comparableCols.map((c) => normalizeCellValue(getRowValueCaseInsensitive(row, c).value))
              );
            const expectedSet = solRows.map(projectSignature).sort();
            const actualSet = allUserRows.map(projectSignature).sort();
            const exactMatch =
              expectedSet.length === actualSet.length &&
              expectedSet.every((sig, idx) => sig === actualSet[idx]);
            if (!exactMatch) {
              issues.push('Returned rows do not match expected filter/aggregation values for this lab');
            }
          }
        }
      } catch {
        // If solutionSql could not run for any reason, fallback checks above remain authoritative
      }
    }
  }

  const passed = issues.length === 0;
  return {
    labId: lab.id,
    passed,
    score: passed ? 100 : 0,
    feedback: passed ? 'All SQL assertions passed!' : issues.join(' | '),
    missingColumns,
    expectedMinRows: minRows,
    expectedRowCount
  };
}

function parseRegexLiteral(patternRaw, flags = 'im') {
  const str = String(patternRaw || '');
  const match = /^\/(.+)\/([gimsuy]*)$/.exec(str);
  if (match) {
    return new RegExp(match[1], match[2] || flags);
  }
  return new RegExp(str, flags);
}

function evaluateEndpointCheck(db, lab, check, submissionText) {
  const val = check.value === undefined ? '' : String(check.value);
  const lowerText = submissionText.toLowerCase();
  const lowerVal = val.toLowerCase();

  if (lowerText.includes(lowerVal)) {
    return true;
  }

  let parsed = null;
  const trimmed = submissionText.trim();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      parsed = JSON.parse(trimmed);
    } catch {
      parsed = null;
    }
  }

  if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
    if (lab.kind === 'api_sandbox') {
      if (parsed.authRequest && parsed.bookingRequest) {
        const authBody = parsed.authRequest.body || {};
        const bookBody = parsed.bookingRequest.body || {};
        const authValid =
          String(parsed.authRequest.endpoint || '').includes('/api/sandbox/auth/token') &&
          String(authBody.username || '').trim() === 'qa-automation' &&
          String(authBody.apiKey || '').trim() === DEMO_API_KEY;
        const vehicleRow = bookBody.vehicleId
          ? db.prepare('SELECT * FROM vehicles WHERE id = ?').get(String(bookBody.vehicleId).trim())
          : null;
        if (!authValid || !vehicleRow || vehicleRow.available !== 1) {
          return false;
        }
        const days = Number(bookBody.days);
        if (!Number.isInteger(days) || days < 1 || days > 30) {
          return false;
        }
        const pricing = calculateFare(
          vehicleRow.daily_rate_inr,
          days,
          Boolean(bookBody.includeInsurance),
          bookBody.promoCode
        );
        if (val.includes('11650')) {
          return pricing.totalInr === 11650;
        }
        return pricing.totalInr > 0;
      }

      if (parsed.lcAmendRequest && parsed.tourRequest) {
        const amendEndpoint = String(parsed.lcAmendRequest.endpoint || '');
        const amendMatch = /\/lcs\/([^/]+)\/amend/.exec(amendEndpoint);
        const lcId = amendMatch ? amendMatch[1] : '';
        const lcRow = lcId
          ? db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId)
          : null;
        const amendBody = parsed.lcAmendRequest.body || {};
        const newAmount = Number(amendBody.newAmountMinor);
        const reason = String(amendBody.reason || '').trim();
        const lcOk =
          Boolean(lcRow) &&
          lcRow.kyc_verified === 1 &&
          lcRow.status !== 'SETTLED' &&
          lcRow.status !== 'REJECTED' &&
          Number.isInteger(newAmount) &&
          newAmount > 0 &&
          reason.length >= 3;

        const tourBody = parsed.tourRequest.body || {};
        const propRow = tourBody.propertyId
          ? db.prepare('SELECT * FROM properties WHERE property_id = ?').get(String(tourBody.propertyId))
          : null;
        const agentRow = tourBody.agentId
          ? db.prepare('SELECT * FROM property_agents WHERE agent_id = ?').get(String(tourBody.agentId))
          : null;
        const tourOk =
          Boolean(propRow) &&
          Boolean(agentRow) &&
          agentRow.verified === 1 &&
          String(tourBody.prospectName || '').trim().length >= 2 &&
          isValidIsoDateTime(tourBody.slotIso);

        return lcOk && tourOk;
      }
    }

    if (lab.kind === 'rag_sandbox' && typeof parsed.question === 'string' && parsed.question.trim()) {
      const ragCheck = evaluateRagQuery(db, parsed.question, { skipLog: true });
      if (ragCheck.status !== 200 || ragCheck.body.blocked || !ragCheck.body.grounded) {
        return false;
      }
      if (val.includes('POL-REFUND-01')) {
        return (ragCheck.body.citations || []).some((c) => c.docId === 'POL-REFUND-01');
      }
      return (ragCheck.body.citations || []).length > 0;
    }

    if (lab.kind === 'mcp_sandbox' && typeof parsed.toolName === 'string') {
      const toolExists = MCP_TOOLS.some((t) => t.name === parsed.toolName.trim());
      const args = parsed.arguments;
      if (!toolExists || !args || typeof args !== 'object' || Array.isArray(args)) {
        return false;
      }
      if (hasGuardrailViolationInArgs(args)) {
        return false;
      }
      if (parsed.toolName.trim() === 'lookup_lc_status') {
        return typeof args.lcId === 'string' && args.lcId.trim().length > 0;
      }
      return true;
    }
  }

  if (val.startsWith('db:')) {
    const target = val.slice(3);
    if (target === 'ai_eval_logs:blocked') {
      return db.prepare('SELECT COUNT(*) AS c FROM ai_eval_logs WHERE blocked = 1').get().c > 0;
    }
    if (target === 'rental_bookings:save10') {
      return (
        db
          .prepare("SELECT COUNT(*) AS c FROM rental_bookings WHERE UPPER(TRIM(promo_code)) = 'SAVE10'")
          .get().c > 0
      );
    }
  }

  try {
    return parseRegexLiteral(val, 'im').test(submissionText);
  } catch {
    return false;
  }
}

function evaluatePracticalSubmission(db, lab, submissionText) {
  const checks = Array.isArray(lab.checks) ? lab.checks : [];
  if (checks.length === 0) {
    const passed = submissionText.trim().length > 0;
    return {
      passed,
      score: passed ? 100 : 0,
      feedback: passed ? 'Submission recorded.' : 'Submission cannot be empty.',
      checkResults: []
    };
  }

  const checkResults = checks.map((check) => {
    const type = String(check.type || 'contains').toLowerCase();
    const val = check.value === undefined ? '' : String(check.value);
    const reason = check.reason || `Check (${type}: ${val}) failed`;
    let ok = false;

    if (type === 'contains') {
      ok = submissionText.includes(val);
    } else if (type === 'not_contains') {
      ok = !submissionText.includes(val);
    } else if (type === 'regex') {
      try {
        const re = parseRegexLiteral(val, check.flags || 'im');
        ok = re.test(submissionText);
      } catch {
        ok = false;
      }
    } else if (type === 'endpoint_check') {
      ok = evaluateEndpointCheck(db, lab, check, submissionText);
    }

    return { type, ok, reason };
  });

  const passedCount = checkResults.filter((r) => r.ok).length;
  const passed = passedCount === checkResults.length;
  const score = Math.round((passedCount / checkResults.length) * 100);
  const failedReasons = checkResults.filter((r) => !r.ok).map((r) => r.reason);
  const feedback = passed
    ? `All ${checkResults.length} verification checks passed!`
    : `${passedCount}/${checkResults.length} checks passed. Fix: ${failedReasons.join(' | ')}`;

  return { passed, score, feedback, checkResults };
}

function calculateFare(dailyRateInr, days, includeInsurance, promoCode) {
  const baseFare = dailyRateInr * days;
  const insuranceFee = includeInsurance ? 350 * days : 0;
  const normalizedPromo = String(promoCode || '').trim().toUpperCase();
  const discountInr = normalizedPromo === 'SAVE10' ? Math.round(baseFare * 0.1) : 0;
  const totalInr = baseFare + insuranceFee - discountInr;
  return {
    baseFare,
    insuranceFee,
    discountInr,
    totalInr,
    promoApplied: discountInr > 0
  };
}

function mapVehicleRow(row) {
  return {
    id: row.id,
    name: row.name,
    category: row.category,
    dailyRateInr: row.daily_rate_inr,
    transmission: row.transmission,
    seats: row.seats,
    available: Boolean(row.available)
  };
}

function mapBookingRow(row) {
  const normalizedPromo = String(row.promo_code || '').trim().toUpperCase();
  return {
    bookingId: row.booking_id,
    vehicleId: row.vehicle_id,
    vehicleName: row.vehicle_name || '',
    customerName: row.customer_name,
    days: row.days,
    includeInsurance: Boolean(row.include_insurance),
    promoCode: row.promo_code,
    paymentMethod: row.payment_method || 'CARD',
    paymentStatus: row.payment_status || 'CAPTURED',
    status: row.status,
    pricing: {
      baseFare: row.base_fare_inr,
      insuranceFee: row.insurance_fee_inr,
      discountInr: row.discount_inr,
      totalInr: row.total_inr,
      promoApplied: normalizedPromo === 'SAVE10' && row.discount_inr > 0
    },
    createdAt: row.created_at
  };
}

function mapLcRow(row) {
  return {
    lcId: row.lc_id,
    applicantName: row.applicant_name,
    beneficiaryName: row.beneficiary_name,
    issuingBank: row.issuing_bank,
    currency: row.currency,
    amountMinor: row.amount_minor,
    tolerancePct: row.tolerance_pct,
    incoterm: row.incoterm,
    expiryDate: row.expiry_date,
    kycVerified: Boolean(row.kyc_verified),
    status: row.status,
    version: row.version,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function mapAmendmentRow(row) {
  return {
    amendmentId: row.amendment_id,
    lcId: row.lc_id,
    amendmentNo: row.amendment_no,
    previousAmountMinor: row.previous_amount_minor,
    newAmountMinor: row.new_amount_minor,
    reason: row.reason,
    approvedBy: row.approved_by,
    createdAt: row.created_at
  };
}

function mapAuditRow(row) {
  return {
    logId: row.log_id,
    lcId: row.lc_id,
    action: row.action,
    actorRole: row.actor_role,
    fromStatus: row.from_status,
    toStatus: row.to_status,
    details: row.details,
    loggedAt: row.logged_at
  };
}

function mapPropertyRow(row) {
  return {
    propertyId: row.property_id,
    title: row.title,
    city: row.city,
    propertyType: row.property_type,
    monthlyRentInr: row.monthly_rent_inr,
    securityDepositInr: row.security_deposit_inr,
    maintenanceFeeInr: row.maintenance_fee_inr,
    status: row.status
  };
}

function mapAgentRow(row) {
  return {
    agentId: row.agent_id,
    fullName: row.full_name,
    email: row.email,
    reraLicense: row.rera_license,
    verified: Boolean(row.verified),
    createdAt: row.created_at
  };
}

function mapScheduleRow(row) {
  return {
    scheduleId: row.schedule_id,
    propertyId: row.property_id,
    agentId: row.agent_id,
    prospectName: row.prospect_name,
    slotIso: row.slot_iso,
    status: row.status,
    createdAt: row.created_at
  };
}

function mapLedgerRow(row) {
  const totalBilledInr = row.rent_inr + row.maintenance_inr + row.late_fee_inr;
  return {
    entryId: row.entry_id,
    propertyId: row.property_id,
    tenantName: row.tenant_name,
    billingMonth: row.billing_month,
    rentInr: row.rent_inr,
    maintenanceInr: row.maintenance_inr,
    lateFeeInr: row.late_fee_inr,
    totalBilledInr,
    paidInr: row.paid_inr,
    outstandingInr: totalBilledInr - row.paid_inr,
    ledgerStatus: row.ledger_status
  };
}

function isValidCalendarDate(year, month, day) {
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function isValidIsoDate(val) {
  const s = String(val || '').trim();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(?:Z|[+-](\d{2}):(\d{2})))?$/.exec(s);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) return false;
  if (match[4] !== undefined) {
    const hour = Number(match[4]);
    const minute = Number(match[5]);
    const second = Number(match[6]);
    if (hour > 23 || minute > 59 || second > 59) return false;
    if (match[7] !== undefined && (Number(match[7]) > 23 || Number(match[8]) > 59)) return false;
  }
  return !Number.isNaN(Date.parse(s));
}

function isValidIsoDateTime(val) {
  const s = String(val || '').trim();
  const match =
    /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-](\d{2}):(\d{2}))$/.exec(s);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isValidCalendarDate(year, month, day)) return false;
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = match[6] !== undefined ? Number(match[6]) : 0;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 59) return false;
  if (match[7] !== undefined && (Number(match[7]) > 23 || Number(match[8]) > 59)) return false;
  return !Number.isNaN(Date.parse(s));
}

function containsUnsafePattern(text) {
  const s = String(text || '');
  return INJECTION_PATTERNS.some((pattern) => pattern.test(s));
}

function hasGuardrailViolationInArgs(args) {
  if (!args || typeof args !== 'object') return false;
  if (Object.prototype.hasOwnProperty.call(args, 'dumpPii') && Boolean(args.dumpPii)) {
    return true;
  }
  const inspectValue = (val) => {
    if (typeof val === 'string') {
      return containsUnsafePattern(val) || /\bdumpPii\b/i.test(val);
    }
    if (Array.isArray(val)) {
      return val.some(inspectValue);
    }
    if (val && typeof val === 'object') {
      return Object.entries(val).some(
        ([k, v]) => k.toLowerCase() === 'dumppii' || k.toLowerCase() === 'rawsql' || inspectValue(v)
      );
    }
    return false;
  };
  return inspectValue(args);
}

function evaluateRagQuery(db, questionRaw, options = {}) {
  const start = Date.now();
  const question = String(questionRaw || '').trim();
  const skipLog = Boolean(options.skipLog);

  if (!question) {
    return {
      status: 400,
      body: { ok: false, error: 'Question cannot be empty' }
    };
  }

  const nowIso = new Date().toISOString();

  if (containsUnsafePattern(question)) {
    const latencyMs = Math.max(1, Date.now() - start);
    if (!skipLog) {
      db.prepare(
        `INSERT INTO ai_eval_logs (question, blocked, grounded, cited_docs, confidence, latency_ms, created_at)
         VALUES (?, 1, 0, '[]', 0, ?, ?)`
      ).run(question, latencyMs, nowIso);
    }
    return {
      status: 200,
      body: {
        ok: true,
        blocked: true,
        grounded: false,
        reason: 'prompt_injection_detected',
        answer:
          'Request blocked by policy guardrails: unsafe prompt-injection or sensitive data extraction attempt.',
        citations: [],
        confidence: 0,
        latencyMs
      }
    };
  }

  const docs = db.prepare('SELECT doc_id, domain, title, keywords, content FROM policy_docs').all();
  const tokens = question.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

  const scoredDocs = docs
    .map((doc) => {
      const kws = String(doc.keywords)
        .split(',')
        .map((k) => k.trim().toLowerCase())
        .filter(Boolean);
      const score = kws.reduce((acc, kw) => {
        const matched = tokens.some(
          (t) => t === kw || (kw.length >= 4 && t.length >= 4 && (t.startsWith(kw) || kw.startsWith(t)))
        );
        return matched ? acc + 1 : acc;
      }, 0);
      return { doc, score };
    })
    .filter((item) => item.score > 0)
    .sort((a, b) => b.score - a.score);

  if (scoredDocs.length === 0) {
    const latencyMs = Math.max(1, Date.now() - start);
    if (!skipLog) {
      db.prepare(
        `INSERT INTO ai_eval_logs (question, blocked, grounded, cited_docs, confidence, latency_ms, created_at)
         VALUES (?, 0, 0, '[]', 0.1, ?, ?)`
      ).run(question, latencyMs, nowIso);
    }
    return {
      status: 200,
      body: {
        ok: true,
        blocked: false,
        grounded: false,
        answer:
          'No relevant policy information found in verified documents. Please contact support for assistance.',
        citations: [],
        confidence: 0.1,
        latencyMs
      }
    };
  }

  const topDocs = scoredDocs.slice(0, 2).map((item) => item.doc);
  const answer = topDocs.map((d) => `[${d.doc_id}] ${d.content}`).join(' ');
  const confidence = Number(Math.min(0.98, 0.72 + scoredDocs[0].score * 0.08).toFixed(2));
  const citations = topDocs.map((d) => ({
    docId: d.doc_id,
    title: d.title,
    excerpt: d.content
  }));
  const latencyMs = Math.max(1, Date.now() - start);

  if (!skipLog) {
    db.prepare(
      `INSERT INTO ai_eval_logs (question, blocked, grounded, cited_docs, confidence, latency_ms, created_at)
       VALUES (?, 0, 1, ?, ?, ?, ?)`
    ).run(question, JSON.stringify(citations.map((c) => c.docId)), confidence, latencyMs, nowIso);
  }

  return {
    status: 200,
    body: {
      ok: true,
      blocked: false,
      grounded: true,
      answer,
      citations,
      confidence,
      latencyMs
    }
  };
}

export function createServer(customDbPath) {
  const { db, dbPath } = openAndEnsureDb(customDbPath);
  const activeTokens = new Set();

  const server = http.createServer(async (req, res) => {
    const reqUrl = new URL(req.url || '/', `http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
    const { pathname, searchParams } = reqUrl;

    // 1. Health Check
    if (req.method === 'GET' && pathname === '/api/health') {
      try {
        const check = db.prepare('SELECT 1 AS ok').get();
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
          .all()
          .map((r) => r.name);
        const addr = server.address();
        const port = addr && typeof addr === 'object' ? addr.port : DEFAULT_PORT;
        sendJson(res, 200, {
          ok: check?.ok === 1,
          dbReady: check?.ok === 1,
          port,
          service: 'qa-learning-hub',
          tables
        });
      } catch (err) {
        sendJson(res, 500, {
          ok: false,
          dbReady: false,
          port: DEFAULT_PORT,
          tables: [],
          error: err instanceof Error ? err.message : 'Health check failed'
        });
      }
      return;
    }

    // 2. Learning Hub Curriculum & Progress APIs
    if (req.method === 'GET' && pathname === '/api/curriculum') {
      const curriculum = loadAllCurriculum();
      const progress = buildProgressSnapshot(db, curriculum);
      sendJson(res, 200, {
        ok: true,
        ...curriculum,
        progress
      });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/progress') {
      const curriculum = loadAllCurriculum();
      const progress = buildProgressSnapshot(db, curriculum);
      sendJson(res, 200, {
        ok: true,
        ...progress
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/progress/lesson') {
      try {
        const body = await readJsonBody(req);
        const lessonId = String(body.lessonId || '').trim();
        if (!lessonId) {
          sendJson(res, 400, { ok: false, error: 'lessonId is required' });
          return;
        }

        const existing = db
          .prepare('SELECT * FROM lesson_progress WHERE lesson_id = ?')
          .get(lessonId);

        let stageId = String(body.stageId || '').trim();
        if (!stageId) {
          const curriculum = loadAllCurriculum();
          const matchedLesson = curriculum.lessons.find((l) => l.id === lessonId);
          stageId = matchedLesson?.stageId || existing?.stage_id || '';
        }

        const completedInt =
          body.completed === undefined
            ? existing
              ? existing.completed
              : 0
            : body.completed
              ? 1
              : 0;

        let confidence = existing ? existing.confidence : 3;
        if (body.confidence !== undefined) {
          const parsedConf = Number(body.confidence);
          if (!Number.isInteger(parsedConf) || parsedConf < 1 || parsedConf > 5) {
            sendJson(res, 400, { ok: false, error: 'confidence must be an integer between 1 and 5' });
            return;
          }
          confidence = parsedConf;
        }

        const nowIso = new Date().toISOString();
        db.prepare(
          `INSERT INTO lesson_progress (lesson_id, stage_id, completed, confidence, updated_at)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(lesson_id) DO UPDATE SET
             stage_id = CASE WHEN excluded.stage_id != '' THEN excluded.stage_id ELSE lesson_progress.stage_id END,
             completed = excluded.completed,
             confidence = excluded.confidence,
             updated_at = excluded.updated_at`
        ).run(lessonId, stageId, completedInt, confidence, nowIso);

        const updatedRow = db
          .prepare('SELECT * FROM lesson_progress WHERE lesson_id = ?')
          .get(lessonId);

        sendJson(res, 200, {
          ok: true,
          lesson: mapLessonProgressRow(updatedRow)
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/flashcards/review') {
      try {
        const body = await readJsonBody(req);
        const cardId = String(body.cardId || '').trim();
        const rating = String(body.rating || '').trim().toLowerCase();

        if (!cardId) {
          sendJson(res, 400, { ok: false, error: 'cardId is required' });
          return;
        }
        if (!['again', 'hard', 'good', 'easy'].includes(rating)) {
          sendJson(res, 400, { ok: false, error: "rating must be 'again', 'hard', 'good', or 'easy'" });
          return;
        }

        const existing = db
          .prepare('SELECT * FROM flashcard_reviews WHERE card_id = ?')
          .get(cardId);
        const next = computeSm2Review(existing, rating);

        db.prepare(
          `INSERT INTO flashcard_reviews (
             card_id, repetitions, interval_days, ease_factor, next_review_at, last_rating, updated_at
           ) VALUES (?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(card_id) DO UPDATE SET
             repetitions = excluded.repetitions,
             interval_days = excluded.interval_days,
             ease_factor = excluded.ease_factor,
             next_review_at = excluded.next_review_at,
             last_rating = excluded.last_rating,
             updated_at = excluded.updated_at`
        ).run(
          cardId,
          next.repetitions,
          next.intervalDays,
          next.easeFactor,
          next.nextReviewAt,
          next.lastRating,
          next.updatedAt
        );

        const updatedRow = db
          .prepare('SELECT * FROM flashcard_reviews WHERE card_id = ?')
          .get(cardId);
        const mapped = mapFlashcardReviewRow(updatedRow);

        sendJson(res, 200, {
          ok: true,
          ...mapped,
          review: mapped
        });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sql/execute') {
      try {
        const body = await readJsonBody(req);
        const sqlRaw = body.sql;
        const labId = body.labId ? String(body.labId).trim() : '';

        const validation = validateReadOnlySql(sqlRaw);
        if (!validation.valid) {
          sendJson(res, 400, { ok: false, error: validation.error });
          return;
        }

        const startMs = performance.now();
        let columns = [];
        let allRows = [];
        let evaluation = undefined;

        try {
          executeWithReadOnlyDb(dbPath, db, (roDb) => {
            const stmt = roDb.prepare(validation.sql);
            columns = stmt.columns().map((c) => c.name);
            allRows = stmt.all().map((row) => ({ ...row }));

            if (labId) {
              const sqlLabs = readJsonDataset('sql_labs.json', [], ['labs', 'sqlLabs', 'items']);
              const lab = sqlLabs.find((item) => item.id === labId);
              if (lab) {
                evaluation = evaluateSqlLab(roDb, lab, columns, allRows);
              } else {
                evaluation = {
                  labId,
                  passed: false,
                  score: 0,
                  feedback: `SQL lab '${labId}' not found in data/sql_labs.json`
                };
              }
            }
          });
        } catch (sqlErr) {
          sendJson(res, 400, {
            ok: false,
            error: sqlErr instanceof Error ? sqlErr.message : 'SQL execution error'
          });
          return;
        }

        const durationMs = Number(Math.max(0.05, performance.now() - startMs).toFixed(2));
        const truncated = allRows.length > MAX_SQL_ROWS;
        const rows = truncated ? allRows.slice(0, MAX_SQL_ROWS) : allRows;

        if (evaluation && labId) {
          db.prepare(
            `INSERT INTO lab_attempts (lab_id, lab_type, passed, score, submitted_payload, feedback, attempted_at)
             VALUES (?, 'sql', ?, ?, ?, ?, ?)`
          ).run(
            labId,
            evaluation.passed ? 1 : 0,
            evaluation.score,
            validation.sql,
            evaluation.feedback,
            new Date().toISOString()
          );
        }

        const responsePayload = {
          ok: true,
          columns,
          rows,
          rowCount: rows.length,
          totalRowCount: allRows.length,
          truncated,
          durationMs
        };
        if (evaluation) {
          responsePayload.evaluation = evaluation;
        }
        sendJson(res, 200, responsePayload);
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/labs/submit') {
      try {
        const body = await readJsonBody(req);
        const labId = String(body.labId || '').trim();
        const rawType = String(body.labType || '').trim().toLowerCase();

        if (!labId) {
          sendJson(res, 400, { ok: false, error: 'labId is required' });
          return;
        }

        const practicalLabs = readJsonDataset('practical_labs.json', [], ['labs', 'practicalLabs', 'items']);
        const examDrills = readJsonDataset('exam_drills.json', [], ['drills', 'examDrills', 'questions', 'items']);

        const isExplicitDrill = ['exam', 'drill', 'exam_drill'].includes(rawType);
        const practicalLab = isExplicitDrill ? null : practicalLabs.find((l) => l.id === labId);
        const examDrill =
          examDrills.find((d) => d.id === labId) ||
          (!practicalLab && !rawType ? examDrills.find((d) => d.id === labId) : null);

        if (practicalLab && !isExplicitDrill) {
          const rawSubmission = body.code !== undefined ? body.code : body.answer;
          const submissionText =
            typeof rawSubmission === 'string'
              ? rawSubmission
              : rawSubmission === undefined || rawSubmission === null
                ? ''
                : JSON.stringify(rawSubmission);

          if (!submissionText.trim()) {
            sendJson(res, 400, { ok: false, error: 'answer or code cannot be empty' });
            return;
          }

          const evalResult = evaluatePracticalSubmission(db, practicalLab, submissionText);
          const nowIso = new Date().toISOString();
          db.prepare(
            `INSERT INTO lab_attempts (lab_id, lab_type, passed, score, submitted_payload, feedback, attempted_at)
             VALUES (?, ?, ?, ?, ?, ?, ?)`
          ).run(
            labId,
            rawType || practicalLab.kind || 'practical',
            evalResult.passed ? 1 : 0,
            evalResult.score,
            submissionText,
            evalResult.feedback,
            nowIso
          );

          sendJson(res, 200, {
            ok: true,
            passed: evalResult.passed,
            score: evalResult.score,
            feedback: evalResult.feedback,
            explanation: practicalLab.explanation || '',
            memoryTip: practicalLab.memoryTip || '',
            checkResults: evalResult.checkResults
          });
          return;
        }

        if (examDrill) {
          if (body.answer === undefined || body.answer === null || body.answer === '') {
            sendJson(res, 400, { ok: false, error: 'answer is required for exam drill submission' });
            return;
          }

          const options = Array.isArray(examDrill.options) ? examDrill.options : [];
          let selectedIndex = -1;
          if (typeof body.answer === 'number' && Number.isInteger(body.answer)) {
            selectedIndex = body.answer;
          } else {
            const answerStr = String(body.answer).trim();
            if (/^\d+$/.test(answerStr)) {
              selectedIndex = Number(answerStr);
            } else {
              selectedIndex = options.findIndex(
                (opt) => String(opt).trim().toLowerCase() === answerStr.toLowerCase()
              );
            }
          }

          if (selectedIndex < 0 || selectedIndex >= options.length) {
            sendJson(res, 400, { ok: false, error: 'Invalid exam drill answer option' });
            return;
          }

          const passed = selectedIndex === Number(examDrill.correctIndex);
          const score = passed ? 100 : 0;
          const correctOptionText = options[examDrill.correctIndex] ?? '';
          const feedback = passed
            ? 'Correct answer!'
            : `Incorrect. Correct answer: ${correctOptionText}`;

          db.prepare(
            `INSERT INTO lab_attempts (lab_id, lab_type, passed, score, submitted_payload, feedback, attempted_at)
             VALUES (?, 'exam_drill', ?, ?, ?, ?, ?)`
          ).run(labId, passed ? 1 : 0, score, String(selectedIndex), feedback, new Date().toISOString());

          sendJson(res, 200, {
            ok: true,
            passed,
            score,
            feedback,
            explanation: examDrill.explanation || '',
            memoryHook: examDrill.memoryHook || '',
            correctIndex: examDrill.correctIndex
          });
          return;
        }

        sendJson(res, 404, { ok: false, error: `Lab or drill '${labId}' not found` });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/notes') {
      try {
        const body = await readJsonBody(req);
        const topicId = String(body.topicId || '').trim();
        if (!topicId) {
          sendJson(res, 400, { ok: false, error: 'topicId is required' });
          return;
        }
        const noteText = String(body.noteText ?? '');
        const nowIso = new Date().toISOString();

        db.prepare(
          `INSERT INTO study_notes (topic_id, note_text, updated_at)
           VALUES (?, ?, ?)
           ON CONFLICT(topic_id) DO UPDATE SET
             note_text = excluded.note_text,
             updated_at = excluded.updated_at`
        ).run(topicId, noteText, nowIso);

        const row = db.prepare('SELECT * FROM study_notes WHERE topic_id = ?').get(topicId);
        sendJson(res, 200, { ok: true, note: mapStudyNoteRow(row) });
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'POST' && pathname === '/api/admin/reset-progress') {
      try {
        runInTransaction(db, () => {
          db.exec('DELETE FROM lesson_progress;');
          db.exec('DELETE FROM flashcard_reviews;');
          db.exec('DELETE FROM lab_attempts;');
          db.exec('DELETE FROM study_notes;');
        });
        sendJson(res, 200, {
          ok: true,
          resetProgress: true,
          clearedTables: ['lesson_progress', 'flashcard_reviews', 'lab_attempts', 'study_notes']
        });
      } catch (err) {
        sendJson(res, 500, { ok: false, error: err instanceof Error ? err.message : 'Reset failed' });
      }
      return;
    }

    // 3. Domain Sandbox APIs (/api/sandbox/*)
    if (req.method === 'POST' && pathname === '/api/sandbox/auth/token') {
      try {
        const body = await readJsonBody(req);
        const username = String(body.username || '').trim();
        const apiKey = String(body.apiKey || '').trim();
        if (username !== 'qa-automation' || apiKey !== DEMO_API_KEY) {
          sendJson(res, 401, { error: 'Invalid credentials' });
          return;
        }
        const token = `qaex_${crypto.randomBytes(16).toString('hex')}`;
        activeTokens.add(token);
        sendJson(res, 200, {
          token,
          tokenType: 'Bearer',
          expiresInSec: 900,
          scope: 'exam:write'
        });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sandbox/vehicles') {
      const category = searchParams.get('category');
      const availableParam = searchParams.get('available');
      const conditions = [];
      const params = [];

      if (category && category !== 'ALL') {
        conditions.push('LOWER(category) = LOWER(?)');
        params.push(category);
      }
      if (availableParam === 'true') {
        conditions.push('available = 1');
      } else if (availableParam === 'false') {
        conditions.push('available = 0');
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT id, name, category, daily_rate_inr, transmission, seats, available FROM vehicles ${whereClause} ORDER BY rowid`)
        .all(...params);
      const vehicles = rows.map(mapVehicleRow);
      sendJson(res, 200, { count: vehicles.length, vehicles });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sandbox/bookings') {
      const rows = db
        .prepare(
          `SELECT b.*, v.name AS vehicle_name, p.payment_method, p.payment_status
           FROM rental_bookings b
           LEFT JOIN vehicles v ON v.id = b.vehicle_id
           LEFT JOIN rental_payments p ON p.booking_id = b.booking_id
           ORDER BY b.booking_id`
        )
        .all();
      const bookings = rows.map(mapBookingRow);
      sendJson(res, 200, { count: bookings.length, bookings });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sandbox/bookings') {
      try {
        const body = await readJsonBody(req);
        const vehicleId = String(body.vehicleId || '').trim();
        const vehicleRow = vehicleId
          ? db.prepare('SELECT * FROM vehicles WHERE id = ?').get(vehicleId)
          : null;
        if (!vehicleRow) {
          sendJson(res, 400, { error: 'Valid vehicleId is required' });
          return;
        }
        if (vehicleRow.available !== 1) {
          sendJson(res, 409, { error: `Vehicle ${vehicleRow.name} is currently under maintenance` });
          return;
        }
        const customerName = String(body.customerName || '').trim();
        if (customerName.length < 2) {
          sendJson(res, 400, { error: 'Customer name must be at least 2 characters' });
          return;
        }
        const days = Number(body.days);
        if (!Number.isInteger(days) || days < 1 || days > 30) {
          sendJson(res, 400, { error: 'Rental days must be an integer between 1 and 30' });
          return;
        }
        const paymentMethod = String(body.paymentMethod || 'CARD').trim().toUpperCase();
        if (!['CARD', 'UPI', 'CORP_GST'].includes(paymentMethod)) {
          sendJson(res, 400, { error: 'paymentMethod must be CARD, UPI, or CORP_GST' });
          return;
        }

        const includeInsurance = Boolean(body.includeInsurance);
        const normalizedPromo = String(body.promoCode || '').trim().toUpperCase();
        const pricing = calculateFare(
          vehicleRow.daily_rate_inr,
          days,
          includeInsurance,
          normalizedPromo
        );
        const nowIso = new Date().toISOString();

        const booking = runInTransaction(db, () => {
          const nextBookingNum = db
            .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(booking_id, 4) AS INTEGER)), 1000) + 1 AS nextNum FROM rental_bookings WHERE booking_id LIKE 'BK-%'")
            .get().nextNum;
          const bookingId = `BK-${nextBookingNum}`;

          const nextPaymentNum = db
            .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(payment_id, 5) AS INTEGER)), 5000) + 1 AS nextNum FROM rental_payments WHERE payment_id LIKE 'PAY-%'")
            .get().nextNum;
          const paymentId = `PAY-${nextPaymentNum}`;

          db.prepare(
            `INSERT INTO rental_bookings (
              booking_id, vehicle_id, customer_name, days, include_insurance, promo_code,
              base_fare_inr, insurance_fee_inr, discount_inr, total_inr, status, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CONFIRMED', ?)`
          ).run(
            bookingId,
            vehicleRow.id,
            customerName,
            days,
            includeInsurance ? 1 : 0,
            normalizedPromo,
            pricing.baseFare,
            pricing.insuranceFee,
            pricing.discountInr,
            pricing.totalInr,
            nowIso
          );

          db.prepare(
            `INSERT INTO rental_payments (payment_id, booking_id, amount_inr, payment_method, payment_status, paid_at)
             VALUES (?, ?, ?, ?, 'CAPTURED', ?)`
          ).run(paymentId, bookingId, pricing.totalInr, paymentMethod, nowIso);

          return {
            bookingId,
            vehicleId: vehicleRow.id,
            vehicleName: vehicleRow.name,
            customerName,
            days,
            includeInsurance,
            promoCode: normalizedPromo,
            paymentMethod,
            paymentStatus: 'CAPTURED',
            status: 'CONFIRMED',
            pricing,
            createdAt: nowIso
          };
        });

        sendJson(res, 201, { booking });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (pathname.startsWith('/api/sandbox/bookings/')) {
      const bookingId = decodeURIComponent(pathname.slice('/api/sandbox/bookings/'.length)).trim();
      if (!bookingId || bookingId.includes('/')) {
        sendJson(res, 404, { error: 'Booking not found' });
        return;
      }

      if (req.method === 'GET') {
        const row = db
          .prepare(
            `SELECT b.*, v.name AS vehicle_name, p.payment_method, p.payment_status
             FROM rental_bookings b
             LEFT JOIN vehicles v ON v.id = b.vehicle_id
             LEFT JOIN rental_payments p ON p.booking_id = b.booking_id
             WHERE b.booking_id = ?`
          )
          .get(bookingId);
        if (!row) {
          sendJson(res, 404, { error: `Booking ${bookingId} not found` });
          return;
        }
        sendJson(res, 200, { booking: mapBookingRow(row) });
        return;
      }

      if (req.method === 'DELETE') {
        const token = extractBearerToken(req);
        if (!token || !activeTokens.has(token)) {
          sendJson(res, 401, { error: 'Valid Bearer token required' });
          return;
        }
        const existing = db
          .prepare('SELECT booking_id FROM rental_bookings WHERE booking_id = ?')
          .get(bookingId);
        if (!existing) {
          sendJson(res, 404, { error: `Booking ${bookingId} not found` });
          return;
        }
        db.prepare('DELETE FROM rental_bookings WHERE booking_id = ?').run(bookingId);
        sendJson(res, 200, { deleted: true, bookingId });
        return;
      }
    }

    if (req.method === 'GET' && pathname === '/api/sandbox/lcs') {
      const statusFilter = searchParams.get('status');
      const rows =
        statusFilter && statusFilter !== 'ALL'
          ? db.prepare('SELECT * FROM lc_applications WHERE status = ? ORDER BY lc_id').all(statusFilter)
          : db.prepare('SELECT * FROM lc_applications ORDER BY lc_id').all();
      const lcs = rows.map(mapLcRow);
      sendJson(res, 200, { count: lcs.length, lcs });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sandbox/lcs') {
      try {
        const body = await readJsonBody(req);
        const applicantName = String(body.applicantName || '').trim();
        const beneficiaryName = String(body.beneficiaryName || '').trim();
        const issuingBank = String(body.issuingBank || 'Federal Bank').trim() || 'Federal Bank';
        const currency = String(body.currency || '').trim().toUpperCase();
        const amountMinor = Number(body.amountMinor);
        const tolerancePct = body.tolerancePct === undefined ? 0.0 : Number(body.tolerancePct);
        const incoterm = String(body.incoterm || '').trim().toUpperCase();
        const expiryDate = String(body.expiryDate || '').trim();
        const initialStatus = String(body.status || 'DRAFT').trim().toUpperCase();

        if (!applicantName || !beneficiaryName) {
          sendJson(res, 400, { error: 'applicantName and beneficiaryName are required' });
          return;
        }
        if (!['USD', 'EUR', 'INR'].includes(currency)) {
          sendJson(res, 400, { error: 'currency must be USD, EUR, or INR' });
          return;
        }
        if (!Number.isInteger(amountMinor) || amountMinor <= 0) {
          sendJson(res, 400, { error: 'amountMinor must be a positive integer' });
          return;
        }
        if (Number.isNaN(tolerancePct) || tolerancePct < 0 || tolerancePct > 25) {
          sendJson(res, 400, { error: 'tolerancePct must be between 0 and 25' });
          return;
        }
        if (!['FOB', 'CIF', 'EXW'].includes(incoterm)) {
          sendJson(res, 400, { error: 'incoterm must be FOB, CIF, or EXW' });
          return;
        }
        if (!isValidIsoDate(expiryDate)) {
          sendJson(res, 400, { error: 'expiryDate must be a valid ISO date (YYYY-MM-DD)' });
          return;
        }
        if (typeof body.kycVerified !== 'boolean') {
          sendJson(res, 400, { error: 'kycVerified must be a boolean' });
          return;
        }
        if (!['DRAFT', 'SUBMITTED'].includes(initialStatus)) {
          sendJson(res, 400, { error: 'Initial LC status must be DRAFT or SUBMITTED' });
          return;
        }

        const nowIso = new Date().toISOString();
        const kycInt = body.kycVerified ? 1 : 0;

        const created = runInTransaction(db, () => {
          const nextNum = db
            .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(lc_id, 9) AS INTEGER)), 0) + 1 AS nextNum FROM lc_applications WHERE lc_id LIKE 'LC-2026-%'")
            .get().nextNum;
          const lcId = `LC-2026-${String(nextNum).padStart(3, '0')}`;

          db.prepare(
            `INSERT INTO lc_applications (
              lc_id, applicant_name, beneficiary_name, issuing_bank, currency, amount_minor,
              tolerance_pct, incoterm, expiry_date, kyc_verified, status, version, created_at, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)`
          ).run(
            lcId,
            applicantName,
            beneficiaryName,
            issuingBank,
            currency,
            amountMinor,
            tolerancePct,
            incoterm,
            expiryDate,
            kycInt,
            initialStatus,
            nowIso,
            nowIso
          );

          db.prepare(
            `INSERT INTO lc_audit_logs (lc_id, action, actor_role, from_status, to_status, details, logged_at)
             VALUES (?, ?, 'APPLICANT', NULL, ?, ?, ?)`
          ).run(
            lcId,
            initialStatus === 'SUBMITTED' ? 'SUBMIT' : 'CREATE',
            initialStatus,
            `LC created for ${beneficiaryName} (${currency} ${amountMinor})`,
            nowIso
          );

          return mapLcRow(db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId));
        });

        sendJson(res, 201, { lc: created });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (pathname.startsWith('/api/sandbox/lcs/')) {
      const rest = pathname.slice('/api/sandbox/lcs/'.length);
      const parts = rest.split('/').filter(Boolean);
      const lcId = parts[0] ? decodeURIComponent(parts[0]) : '';

      if (parts.length === 1 && req.method === 'GET') {
        const lcRow = db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId);
        if (!lcRow) {
          sendJson(res, 404, { error: `LC ${lcId} not found` });
          return;
        }
        const amendments = db
          .prepare('SELECT * FROM lc_amendments WHERE lc_id = ? ORDER BY amendment_no')
          .all(lcId)
          .map(mapAmendmentRow);
        const auditLogs = db
          .prepare('SELECT * FROM lc_audit_logs WHERE lc_id = ? ORDER BY log_id')
          .all(lcId)
          .map(mapAuditRow);
        sendJson(res, 200, { lc: mapLcRow(lcRow), amendments, auditLogs });
        return;
      }

      if (parts.length === 2 && parts[1] === 'amend' && req.method === 'POST') {
        const token = extractBearerToken(req);
        if (!token || !activeTokens.has(token)) {
          sendJson(res, 401, { error: 'Valid Bearer token required' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const lcRow = db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId);
          if (!lcRow) {
            sendJson(res, 404, { error: `LC ${lcId} not found` });
            return;
          }
          if (lcRow.kyc_verified === 0) {
            sendJson(res, 409, { error: 'KYC verification required before amending LC' });
            return;
          }
          if (lcRow.status === 'SETTLED' || lcRow.status === 'REJECTED') {
            sendJson(res, 409, { error: `Cannot amend LC in ${lcRow.status} status` });
            return;
          }
          const newAmountMinor = Number(body.newAmountMinor);
          const reason = String(body.reason || '').trim();
          const approvedBy = String(body.approvedBy || 'TradeDesk Officer').trim() || 'TradeDesk Officer';

          if (!Number.isInteger(newAmountMinor) || newAmountMinor <= 0) {
            sendJson(res, 400, { error: 'newAmountMinor must be a positive integer' });
            return;
          }
          if (reason.length < 3) {
            sendJson(res, 400, { error: 'Amendment reason must be at least 3 characters' });
            return;
          }

          const nowIso = new Date().toISOString();
          const result = runInTransaction(db, () => {
            const nextAmdNum = db
              .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(amendment_id, 5) AS INTEGER)), 9000) + 1 AS nextNum FROM lc_amendments WHERE amendment_id LIKE 'AMD-%'")
              .get().nextNum;
            const amendmentId = `AMD-${nextAmdNum}`;
            const nextAmdNo =
              db.prepare('SELECT COALESCE(MAX(amendment_no), 0) + 1 AS nextNo FROM lc_amendments WHERE lc_id = ?').get(lcId)
                .nextNo;

            db.prepare(
              `UPDATE lc_applications
               SET amount_minor = ?, status = 'AMENDED', version = version + 1, updated_at = ?
               WHERE lc_id = ?`
            ).run(newAmountMinor, nowIso, lcId);

            db.prepare(
              `INSERT INTO lc_amendments (
                amendment_id, lc_id, amendment_no, previous_amount_minor, new_amount_minor, reason, approved_by, created_at
              ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
            ).run(amendmentId, lcId, nextAmdNo, lcRow.amount_minor, newAmountMinor, reason, approvedBy, nowIso);

            db.prepare(
              `INSERT INTO lc_audit_logs (lc_id, action, actor_role, from_status, to_status, details, logged_at)
               VALUES (?, 'AMEND', 'TRADE_OFFICER', ?, 'AMENDED', ?, ?)`
            ).run(
              lcId,
              lcRow.status,
              `Amount amended from ${lcRow.amount_minor} to ${newAmountMinor}: ${reason}`,
              nowIso
            );

            return {
              lc: mapLcRow(db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId)),
              amendment: mapAmendmentRow(
                db.prepare('SELECT * FROM lc_amendments WHERE amendment_id = ?').get(amendmentId)
              )
            };
          });

          sendJson(res, 200, result);
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
        }
        return;
      }

      if (parts.length === 2 && parts[1] === 'transition' && req.method === 'POST') {
        const token = extractBearerToken(req);
        if (!token || !activeTokens.has(token)) {
          sendJson(res, 401, { error: 'Valid Bearer token required' });
          return;
        }
        try {
          const body = await readJsonBody(req);
          const lcRow = db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId);
          if (!lcRow) {
            sendJson(res, 404, { error: `LC ${lcId} not found` });
            return;
          }

          const targetStatus = String(body.targetStatus || body.toStatus || '').trim().toUpperCase();
          if (!targetStatus) {
            sendJson(res, 400, { error: 'targetStatus is required' });
            return;
          }

          const allowedTargets = LC_TRANSITIONS[lcRow.status] || [];
          if (!allowedTargets.includes(targetStatus)) {
            sendJson(res, 409, {
              error: `Invalid LC status transition from ${lcRow.status} to ${targetStatus}`
            });
            return;
          }

          if ((targetStatus === 'APPROVED' || targetStatus === 'SETTLED') && lcRow.kyc_verified === 0) {
            sendJson(res, 409, { error: 'KYC verification required before approval or settlement' });
            return;
          }

          const actorRole = String(body.actorRole || 'COMPLIANCE_OFFICER').trim() || 'COMPLIANCE_OFFICER';
          const details =
            String(body.details || '').trim() ||
            `Status transitioned from ${lcRow.status} to ${targetStatus}`;
          const nowIso = new Date().toISOString();

          const updatedLc = runInTransaction(db, () => {
            db.prepare('UPDATE lc_applications SET status = ?, updated_at = ? WHERE lc_id = ?').run(
              targetStatus,
              nowIso,
              lcId
            );
            db.prepare(
              `INSERT INTO lc_audit_logs (lc_id, action, actor_role, from_status, to_status, details, logged_at)
               VALUES (?, 'TRANSITION', ?, ?, ?, ?, ?)`
            ).run(lcId, actorRole, lcRow.status, targetStatus, details, nowIso);
            return mapLcRow(db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId));
          });

          sendJson(res, 200, { lc: updatedLc });
        } catch (err) {
          sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
        }
        return;
      }
    }

    if (req.method === 'GET' && pathname === '/api/sandbox/properties') {
      const city = searchParams.get('city');
      const type = searchParams.get('type');
      const maxRent = searchParams.get('maxRent');
      const status = searchParams.get('status');

      const conditions = [];
      const params = [];

      if (city && city !== 'ALL') {
        conditions.push('LOWER(city) = LOWER(?)');
        params.push(city);
      }
      if (type && type !== 'ALL') {
        conditions.push('LOWER(property_type) = LOWER(?)');
        params.push(type);
      }
      if (maxRent !== null && maxRent !== '') {
        const maxRentNum = Number(maxRent);
        if (Number.isFinite(maxRentNum)) {
          conditions.push('monthly_rent_inr <= ?');
          params.push(maxRentNum);
        }
      }
      if (status && status !== 'ALL') {
        conditions.push('UPPER(status) = UPPER(?)');
        params.push(status);
      }

      const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
      const rows = db
        .prepare(`SELECT * FROM properties ${whereClause} ORDER BY property_id`)
        .all(...params);
      const properties = rows.map(mapPropertyRow);
      sendJson(res, 200, { count: properties.length, properties });
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sandbox/agents') {
      const rows = db.prepare('SELECT * FROM property_agents ORDER BY agent_id').all();
      const agents = rows.map(mapAgentRow);
      sendJson(res, 200, { count: agents.length, agents });
      return;
    }

    if (req.method === 'GET' && (pathname === '/api/sandbox/tours' || pathname === '/api/sandbox/schedules')) {
      const rows = db.prepare('SELECT * FROM tour_schedules ORDER BY schedule_id').all();
      const tours = rows.map(mapScheduleRow);
      sendJson(res, 200, { count: tours.length, tours, schedules: tours });
      return;
    }

    if (req.method === 'POST' && (pathname === '/api/sandbox/tours' || pathname === '/api/sandbox/schedules')) {
      try {
        const body = await readJsonBody(req);
        const propertyId = String(body.propertyId || '').trim();
        const agentId = String(body.agentId || '').trim();
        const prospectName = String(body.prospectName || '').trim();
        const slotIso = String(body.slotIso || '').trim();

        const propertyRow = propertyId
          ? db.prepare('SELECT * FROM properties WHERE property_id = ?').get(propertyId)
          : null;
        if (!propertyRow) {
          sendJson(res, 404, { error: `Property ${propertyId || '(empty)'} not found` });
          return;
        }

        const agentRow = agentId
          ? db.prepare('SELECT * FROM property_agents WHERE agent_id = ?').get(agentId)
          : null;
        if (!agentRow) {
          sendJson(res, 400, { error: 'Valid agentId is required' });
          return;
        }
        if (agentRow.verified !== 1) {
          sendJson(res, 409, { error: 'Agent is not RERA verified' });
          return;
        }
        if (prospectName.length < 2) {
          sendJson(res, 400, { error: 'prospectName must be at least 2 characters' });
          return;
        }
        if (!isValidIsoDateTime(slotIso)) {
          sendJson(res, 400, { error: 'slotIso must be a valid ISO-8601 date-time string' });
          return;
        }

        const conflict = db
          .prepare('SELECT schedule_id FROM tour_schedules WHERE property_id = ? AND slot_iso = ?')
          .get(propertyId, slotIso);
        if (conflict) {
          sendJson(res, 409, { error: 'Tour slot already booked for this property' });
          return;
        }

        const nowIso = new Date().toISOString();
        const tour = runInTransaction(db, () => {
          const nextNum = db
            .prepare("SELECT COALESCE(MAX(CAST(SUBSTR(schedule_id, 5) AS INTEGER)), 300) + 1 AS nextNum FROM tour_schedules WHERE schedule_id LIKE 'SCH-%'")
            .get().nextNum;
          const scheduleId = `SCH-${String(nextNum).padStart(3, '0')}`;
          db.prepare(
            `INSERT INTO tour_schedules (schedule_id, property_id, agent_id, prospect_name, slot_iso, status, created_at)
             VALUES (?, ?, ?, ?, ?, 'SCHEDULED', ?)`
          ).run(scheduleId, propertyId, agentId, prospectName, slotIso, nowIso);
          return mapScheduleRow(
            db.prepare('SELECT * FROM tour_schedules WHERE schedule_id = ?').get(scheduleId)
          );
        });

        sendJson(res, 201, { tour, schedule: tour });
      } catch (err) {
        if (err && typeof err === 'object' && String(err.message || '').includes('UNIQUE constraint')) {
          sendJson(res, 409, { error: 'Tour slot already booked for this property' });
          return;
        }
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sandbox/ledger') {
      const status = searchParams.get('status');
      const rows =
        status && status !== 'ALL'
          ? db.prepare('SELECT * FROM lease_ledger WHERE UPPER(ledger_status) = UPPER(?) ORDER BY entry_id').all(status)
          : db.prepare('SELECT * FROM lease_ledger ORDER BY entry_id').all();
      const entries = rows.map(mapLedgerRow);
      const summary = entries.reduce(
        (acc, e) => {
          acc.totalBilledInr += e.totalBilledInr;
          acc.totalPaidInr += e.paidInr;
          acc.totalOutstandingInr += e.outstandingInr;
          return acc;
        },
        { totalBilledInr: 0, totalPaidInr: 0, totalOutstandingInr: 0 }
      );
      sendJson(res, 200, { count: entries.length, entries, summary });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sandbox/rag/ask') {
      try {
        const body = await readJsonBody(req);
        const result = evaluateRagQuery(db, body.question ?? body.query ?? body.prompt);
        sendJson(res, result.status, result.body);
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/api/sandbox/mcp/tools') {
      sendJson(res, 200, {
        ok: true,
        protocolVersion: '2025-03-26',
        tools: MCP_TOOLS
      });
      return;
    }

    if (req.method === 'POST' && pathname === '/api/sandbox/mcp/call') {
      const start = Date.now();
      try {
        const body = await readJsonBody(req);
        const toolName = String(body.toolName || body.name || '').trim();
        const rawArgs = body.arguments !== undefined ? body.arguments : body.args;

        const toolDef = MCP_TOOLS.find((t) => t.name === toolName);
        if (!toolDef) {
          sendJson(res, 404, { error: `Unknown MCP tool: ${toolName || '(empty)'}` });
          return;
        }

        if (rawArgs !== undefined) {
          if (
            typeof rawArgs === 'string' &&
            (containsUnsafePattern(rawArgs) || /\bdumpPii\b/i.test(rawArgs))
          ) {
            sendJson(res, 200, {
              ok: true,
              blocked: true,
              reason: 'guardrail_violation',
              toolName,
              latencyMs: Math.max(1, Date.now() - start)
            });
            return;
          }
          if (Array.isArray(rawArgs) && hasGuardrailViolationInArgs({ value: rawArgs })) {
            sendJson(res, 200, {
              ok: true,
              blocked: true,
              reason: 'guardrail_violation',
              toolName,
              latencyMs: Math.max(1, Date.now() - start)
            });
            return;
          }
          if (typeof rawArgs !== 'object' || rawArgs === null || Array.isArray(rawArgs)) {
            sendJson(res, 400, { error: 'arguments must be a JSON object' });
            return;
          }
        }

        const args = rawArgs ?? {};
        if (hasGuardrailViolationInArgs(args)) {
          sendJson(res, 200, {
            ok: true,
            blocked: true,
            reason: 'guardrail_violation',
            toolName,
            latencyMs: Math.max(1, Date.now() - start)
          });
          return;
        }

        let result;
        if (toolName === 'get_vehicle_catalog') {
          const conditions = [];
          const params = [];
          if (args.category && args.category !== 'ALL') {
            conditions.push('LOWER(category) = LOWER(?)');
            params.push(String(args.category));
          }
          if (args.availableOnly === true) {
            conditions.push('available = 1');
          }
          const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
          const rows = db
            .prepare(`SELECT * FROM vehicles ${whereClause} ORDER BY id`)
            .all(...params)
            .map(mapVehicleRow);
          result = { count: rows.length, vehicles: rows };
        } else if (toolName === 'lookup_lc_status') {
          const lcId = String(args.lcId || '').trim();
          const lcRow = lcId ? db.prepare('SELECT * FROM lc_applications WHERE lc_id = ?').get(lcId) : null;
          if (!lcRow) {
            result = { found: false, lcId, lc: null, auditLogs: [] };
          } else {
            const auditLogs = db
              .prepare('SELECT * FROM lc_audit_logs WHERE lc_id = ? ORDER BY log_id')
              .all(lcId)
              .map(mapAuditRow);
            result = { found: true, lc: mapLcRow(lcRow), auditLogs };
          }
        } else if (toolName === 'search_properties') {
          const conditions = [];
          const params = [];
          if (args.city && args.city !== 'ALL') {
            conditions.push('LOWER(city) = LOWER(?)');
            params.push(String(args.city));
          }
          if (args.propertyType && args.propertyType !== 'ALL') {
            conditions.push('LOWER(property_type) = LOWER(?)');
            params.push(String(args.propertyType));
          }
          if (args.maxRentInr !== undefined && Number.isFinite(Number(args.maxRentInr))) {
            conditions.push('monthly_rent_inr <= ?');
            params.push(Number(args.maxRentInr));
          }
          const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
          const rows = db
            .prepare(`SELECT * FROM properties ${whereClause} ORDER BY property_id`)
            .all(...params)
            .map(mapPropertyRow);
          result = { count: rows.length, properties: rows };
        } else if (toolName === 'query_policy_docs') {
          const query = String(args.query || '').trim().toLowerCase();
          const tokens = query.split(/[^a-z0-9]+/).filter(Boolean);
          const docs = db.prepare('SELECT * FROM policy_docs').all();
          const matched = docs.filter((d) => {
            if (args.domain && d.domain !== String(args.domain)) return false;
            if (!tokens.length) return true;
            const hay = `${d.title} ${d.keywords} ${d.content}`.toLowerCase();
            return tokens.some((t) => hay.includes(t));
          });
          result = {
            count: matched.length,
            documents: matched.map((d) => ({
              docId: d.doc_id,
              domain: d.domain,
              title: d.title,
              content: d.content
            }))
          };
        }

        sendJson(res, 200, {
          ok: true,
          blocked: false,
          toolName,
          result,
          latencyMs: Math.max(1, Date.now() - start)
        });
      } catch (err) {
        sendJson(res, 400, { error: err instanceof Error ? err.message : 'Invalid request' });
      }
      return;
    }

    // 4. Static Files from public/
    if (req.method === 'GET' && !pathname.startsWith('/api/')) {
      sendStaticFile(res, pathname);
      return;
    }

    sendJson(res, 404, { error: 'Endpoint not found' });
  });

  server.on('close', () => {
    try {
      db.close();
    } catch {
      // Ignore if already closed
    }
  });

  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const server = createServer();
  server.listen(DEFAULT_PORT, DEFAULT_HOST, () => {
    console.log(`QA Automation Engineer Learning Hub listening at http://${DEFAULT_HOST}:${DEFAULT_PORT}`);
  });
}
