import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

const dbPath = process.env.DATABASE_PATH || './data/loyalty.db';
fs.mkdirSync(path.dirname(dbPath), { recursive: true });
const db = new Database(dbPath);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL,
  display_name TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('customer','merchant')),
  merchant_name TEXT, membership_number TEXT, card_token_version INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS balances (
  user_id TEXT PRIMARY KEY REFERENCES users(id), points INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS loyalty_transactions (
  id TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES users(id),
  merchant_id TEXT NOT NULL REFERENCES users(id), amount_sen INTEGER NOT NULL,
  points_used INTEGER NOT NULL, points_earned INTEGER NOT NULL, net_change INTEGER NOT NULL,
  status TEXT NOT NULL CHECK(status IN ('completed','reversed')) DEFAULT 'completed',
  created_at TEXT NOT NULL, previous_hash TEXT, entry_hash TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS qr_tokens (
  token_hash TEXT PRIMARY KEY, customer_id TEXT NOT NULL REFERENCES users(id),
  expires_at TEXT NOT NULL, consumed_at TEXT
);
CREATE TABLE IF NOT EXISTS merchant_requests (
  id TEXT PRIMARY KEY, contact_name TEXT NOT NULL, business_name TEXT NOT NULL,
  email TEXT NOT NULL, phone TEXT, message TEXT, status TEXT NOT NULL DEFAULT 'pending',
  created_at TEXT NOT NULL, reviewed_at TEXT, merchant_user_id TEXT REFERENCES users(id)
);
CREATE INDEX IF NOT EXISTS idx_transactions_customer ON loyalty_transactions(customer_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_transactions_merchant ON loyalty_transactions(merchant_id, created_at DESC);
`);

// Lightweight migration for databases created by earlier MVP builds.
const columns = db.prepare('PRAGMA table_info(users)').all().map(column => column.name);
if (!columns.includes('membership_number')) db.exec('ALTER TABLE users ADD COLUMN membership_number TEXT');
if (!columns.includes('card_token_version')) db.exec('ALTER TABLE users ADD COLUMN card_token_version INTEGER NOT NULL DEFAULT 1');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_users_membership_number ON users(membership_number) WHERE membership_number IS NOT NULL');

export default db;
