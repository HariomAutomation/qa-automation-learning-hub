import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

export function resolveDbPath(customDbPath) {
  const raw = customDbPath || process.env.DB_PATH || path.join(ROOT_DIR, 'data', 'learning_hub.db');
  return path.isAbsolute(raw) ? raw : path.resolve(ROOT_DIR, raw);
}

export function applyPragmas(db) {
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA foreign_keys = ON;');
}

export function resetDatabase(customDbPath) {
  const dbPath = resolveDbPath(customDbPath);
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  const schemaSql = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf-8');
  const seedSql = fs.readFileSync(path.join(__dirname, 'seed.sql'), 'utf-8');

  const db = new DatabaseSync(dbPath);
  try {
    applyPragmas(db);
    db.exec(schemaSql);
    db.exec('BEGIN;');
    try {
      db.exec(seedSql);
      db.exec('COMMIT;');
    } catch (err) {
      db.exec('ROLLBACK;');
      throw err;
    }

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
      .all()
      .map((r) => r.name);

    const counts = {
      vehicles: db.prepare('SELECT COUNT(*) AS c FROM vehicles').get().c,
      bookings: db.prepare('SELECT COUNT(*) AS c FROM rental_bookings').get().c,
      payments: db.prepare('SELECT COUNT(*) AS c FROM rental_payments').get().c,
      lcs: db.prepare('SELECT COUNT(*) AS c FROM lc_applications').get().c,
      amendments: db.prepare('SELECT COUNT(*) AS c FROM lc_amendments').get().c,
      auditLogs: db.prepare('SELECT COUNT(*) AS c FROM lc_audit_logs').get().c,
      properties: db.prepare('SELECT COUNT(*) AS c FROM properties').get().c,
      agents: db.prepare('SELECT COUNT(*) AS c FROM property_agents').get().c,
      schedules: db.prepare('SELECT COUNT(*) AS c FROM tour_schedules').get().c,
      ledger: db.prepare('SELECT COUNT(*) AS c FROM lease_ledger').get().c,
      policyDocs: db.prepare('SELECT COUNT(*) AS c FROM policy_docs').get().c,
      lessonProgress: db.prepare('SELECT COUNT(*) AS c FROM lesson_progress').get().c,
      flashcardReviews: db.prepare('SELECT COUNT(*) AS c FROM flashcard_reviews').get().c,
      labAttempts: db.prepare('SELECT COUNT(*) AS c FROM lab_attempts').get().c,
      studyNotes: db.prepare('SELECT COUNT(*) AS c FROM study_notes').get().c
    };

    return { dbPath, tables, counts };
  } finally {
    db.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const result = resetDatabase();
  console.log(`Database reset & seeded at ${result.dbPath}`);
  console.log(JSON.stringify(result.counts));
}
