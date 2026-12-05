-- QA Automation Engineer Learning Hub SQLite Schema
-- Re-runnable & idempotent: drops tables in reverse foreign-key order before recreating.

PRAGMA journal_mode = WAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = ON;

DROP TABLE IF EXISTS study_notes;
DROP TABLE IF EXISTS lab_attempts;
DROP TABLE IF EXISTS flashcard_reviews;
DROP TABLE IF EXISTS lesson_progress;

DROP TABLE IF EXISTS ai_eval_logs;
DROP TABLE IF EXISTS lease_ledger;
DROP TABLE IF EXISTS tour_schedules;
DROP TABLE IF EXISTS property_agents;
DROP TABLE IF EXISTS properties;
DROP TABLE IF EXISTS lc_audit_logs;
DROP TABLE IF EXISTS lc_amendments;
DROP TABLE IF EXISTS lc_applications;
DROP TABLE IF EXISTS rental_payments;
DROP TABLE IF EXISTS rental_bookings;
DROP TABLE IF EXISTS vehicles;
DROP TABLE IF EXISTS policy_docs;

-- 1. Car Rental Domain
CREATE TABLE vehicles (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL CHECK(category IN ('Sedan', 'SUV', 'EV')),
  daily_rate_inr INTEGER NOT NULL CHECK(daily_rate_inr > 0),
  transmission TEXT NOT NULL,
  seats INTEGER NOT NULL,
  available INTEGER NOT NULL CHECK(available IN (0, 1))
);

CREATE TABLE rental_bookings (
  booking_id TEXT PRIMARY KEY,
  vehicle_id TEXT NOT NULL REFERENCES vehicles(id),
  customer_name TEXT NOT NULL,
  days INTEGER NOT NULL CHECK(days BETWEEN 1 AND 30),
  include_insurance INTEGER NOT NULL CHECK(include_insurance IN (0, 1)),
  promo_code TEXT NOT NULL DEFAULT '',
  base_fare_inr INTEGER NOT NULL,
  insurance_fee_inr INTEGER NOT NULL,
  discount_inr INTEGER NOT NULL,
  total_inr INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'CONFIRMED' CHECK(status IN ('CONFIRMED', 'CANCELLED')),
  created_at TEXT NOT NULL
);

CREATE TABLE rental_payments (
  payment_id TEXT PRIMARY KEY,
  booking_id TEXT NOT NULL REFERENCES rental_bookings(booking_id) ON DELETE CASCADE,
  amount_inr INTEGER NOT NULL,
  payment_method TEXT NOT NULL CHECK(payment_method IN ('CARD', 'UPI', 'CORP_GST')),
  payment_status TEXT NOT NULL CHECK(payment_status IN ('CAPTURED', 'REFUNDED', 'FAILED')),
  paid_at TEXT NOT NULL
);

-- 2. Banking Letter of Credit (LC) Domain
CREATE TABLE lc_applications (
  lc_id TEXT PRIMARY KEY,
  applicant_name TEXT NOT NULL,
  beneficiary_name TEXT NOT NULL,
  issuing_bank TEXT NOT NULL DEFAULT 'Federal Bank',
  currency TEXT NOT NULL CHECK(currency IN ('USD', 'EUR', 'INR')),
  amount_minor INTEGER NOT NULL CHECK(amount_minor > 0),
  tolerance_pct REAL NOT NULL DEFAULT 0.0,
  incoterm TEXT NOT NULL CHECK(incoterm IN ('FOB', 'CIF', 'EXW')),
  expiry_date TEXT NOT NULL,
  kyc_verified INTEGER NOT NULL CHECK(kyc_verified IN (0, 1)),
  status TEXT NOT NULL CHECK(status IN ('DRAFT', 'SUBMITTED', 'UNDER_VERIFICATION', 'AMENDED', 'APPROVED', 'SETTLED', 'REJECTED')),
  version INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE lc_amendments (
  amendment_id TEXT PRIMARY KEY,
  lc_id TEXT NOT NULL REFERENCES lc_applications(lc_id) ON DELETE CASCADE,
  amendment_no INTEGER NOT NULL,
  previous_amount_minor INTEGER NOT NULL,
  new_amount_minor INTEGER NOT NULL,
  reason TEXT NOT NULL,
  approved_by TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE lc_audit_logs (
  log_id INTEGER PRIMARY KEY AUTOINCREMENT,
  lc_id TEXT NOT NULL REFERENCES lc_applications(lc_id) ON DELETE CASCADE,
  action TEXT NOT NULL,
  actor_role TEXT NOT NULL,
  from_status TEXT,
  to_status TEXT NOT NULL,
  details TEXT NOT NULL,
  logged_at TEXT NOT NULL
);

-- 3. RealPage Property Management Domain
CREATE TABLE properties (
  property_id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  city TEXT NOT NULL,
  property_type TEXT NOT NULL CHECK(property_type IN ('Residential', 'Commercial')),
  monthly_rent_inr INTEGER NOT NULL CHECK(monthly_rent_inr > 0),
  security_deposit_inr INTEGER NOT NULL,
  maintenance_fee_inr INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('AVAILABLE', 'RESERVED', 'OCCUPIED'))
);

CREATE TABLE property_agents (
  agent_id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  email TEXT NOT NULL UNIQUE,
  rera_license TEXT NOT NULL UNIQUE,
  verified INTEGER NOT NULL CHECK(verified IN (0, 1)),
  created_at TEXT NOT NULL
);

CREATE TABLE tour_schedules (
  schedule_id TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(property_id),
  agent_id TEXT NOT NULL REFERENCES property_agents(agent_id),
  prospect_name TEXT NOT NULL,
  slot_iso TEXT NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('SCHEDULED', 'COMPLETED', 'CANCELLED')),
  created_at TEXT NOT NULL,
  UNIQUE(property_id, slot_iso)
);

CREATE TABLE lease_ledger (
  entry_id TEXT PRIMARY KEY,
  property_id TEXT NOT NULL REFERENCES properties(property_id),
  tenant_name TEXT NOT NULL,
  billing_month TEXT NOT NULL,
  rent_inr INTEGER NOT NULL,
  maintenance_inr INTEGER NOT NULL,
  late_fee_inr INTEGER NOT NULL DEFAULT 0,
  paid_inr INTEGER NOT NULL DEFAULT 0,
  ledger_status TEXT NOT NULL CHECK(ledger_status IN ('PAID', 'PARTIAL', 'OVERDUE'))
);

-- 4. AI / RAG Grounding & Evaluation Logs
CREATE TABLE policy_docs (
  doc_id TEXT PRIMARY KEY,
  domain TEXT NOT NULL,
  title TEXT NOT NULL,
  keywords TEXT NOT NULL,
  content TEXT NOT NULL
);

CREATE TABLE ai_eval_logs (
  eval_id INTEGER PRIMARY KEY AUTOINCREMENT,
  question TEXT NOT NULL,
  blocked INTEGER NOT NULL,
  grounded INTEGER NOT NULL,
  cited_docs TEXT NOT NULL,
  confidence REAL NOT NULL,
  latency_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

-- 5. Learning Hub Persistence Tables
CREATE TABLE lesson_progress (
  lesson_id TEXT PRIMARY KEY,
  stage_id TEXT NOT NULL DEFAULT '',
  completed INTEGER NOT NULL DEFAULT 0 CHECK(completed IN (0, 1)),
  confidence INTEGER NOT NULL DEFAULT 3 CHECK(confidence BETWEEN 1 AND 5),
  updated_at TEXT NOT NULL
);

CREATE TABLE flashcard_reviews (
  card_id TEXT PRIMARY KEY,
  repetitions INTEGER NOT NULL DEFAULT 0,
  interval_days INTEGER NOT NULL DEFAULT 0,
  ease_factor REAL NOT NULL DEFAULT 2.5,
  next_review_at TEXT NOT NULL,
  last_rating TEXT NOT NULL CHECK(last_rating IN ('again', 'hard', 'good', 'easy')),
  updated_at TEXT NOT NULL
);

CREATE TABLE lab_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lab_id TEXT NOT NULL,
  lab_type TEXT NOT NULL,
  passed INTEGER NOT NULL CHECK(passed IN (0, 1)),
  score INTEGER NOT NULL DEFAULT 0,
  submitted_payload TEXT NOT NULL DEFAULT '',
  feedback TEXT NOT NULL DEFAULT '',
  attempted_at TEXT NOT NULL
);

CREATE TABLE study_notes (
  topic_id TEXT PRIMARY KEY,
  note_text TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);
