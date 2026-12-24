import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DEFAULT_ROLES, SUPER } from './perms.js';

// Pul: butun son (so'm). Miqdor: mingdan bir ulushda (qty_m), masalan 1.5 kg = 1500.
const SCHEMA = `
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
  role TEXT NOT NULL,
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS roles (
  key TEXT PRIMARY KEY, title TEXT NOT NULL UNIQUE, perms TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id), expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS products (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('goods','service')),
  unit TEXT NOT NULL DEFAULT 'dona',
  price INTEGER NOT NULL, cost INTEGER NOT NULL DEFAULT 0,
  stock_m INTEGER NOT NULL DEFAULT 0, min_stock_m INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1);
CREATE TABLE IF NOT EXISTS stock_moves (
  id INTEGER PRIMARY KEY, product_id INTEGER NOT NULL REFERENCES products(id),
  qty_m INTEGER NOT NULL, note TEXT NOT NULL DEFAULT '', sale_id INTEGER,
  user_id INTEGER NOT NULL, created TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS customers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS sales (
  id INTEGER PRIMARY KEY, customer_id INTEGER REFERENCES customers(id),
  total INTEGER NOT NULL, paid INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','cancelled')),
  user_id INTEGER NOT NULL, created TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id), name TEXT NOT NULL,
  qty_m INTEGER NOT NULL, price INTEGER NOT NULL, cost INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  amount INTEGER NOT NULL, user_id INTEGER NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS expenses (
  id INTEGER PRIMARY KEY, category TEXT NOT NULL, amount INTEGER NOT NULL,
  note TEXT NOT NULL DEFAULT '', user_id INTEGER NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now')));
`;

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  migrate(db);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS one_super ON users(role) WHERE role = '${SUPER}'`);
  if (!db.prepare('SELECT 1 FROM roles LIMIT 1').get()) {
    const add = db.prepare('INSERT INTO roles VALUES (?, ?, ?)');
    for (const [key, title, perms] of DEFAULT_ROLES) add.run(key, title, JSON.stringify(perms));
  }
  return db;
}

// Eski baza (rollar qat'iy ro'yxat bo'lgan): jadvalni yangilaydi, birinchi admin super admin bo'ladi.
function migrate(db) {
  const old = db.prepare("SELECT sql FROM sqlite_master WHERE name = 'users'").get();
  if (!old?.sql.includes('CHECK (role IN')) return;
  db.exec('PRAGMA foreign_keys = OFF');
  tx(db, () => db.exec(`
    CREATE TABLE users_new (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
      role TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO users_new SELECT * FROM users;
    DROP TABLE users;
    ALTER TABLE users_new RENAME TO users;
    UPDATE users SET role = '${SUPER}', active = 1
      WHERE id = (SELECT MIN(id) FROM users WHERE role = 'admin');`));
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}
