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
  returned INTEGER NOT NULL DEFAULT 0,
  user_id INTEGER NOT NULL, created TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS sale_items (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  product_id INTEGER NOT NULL REFERENCES products(id), name TEXT NOT NULL,
  qty_m INTEGER NOT NULL, price INTEGER NOT NULL, cost INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  amount INTEGER NOT NULL, user_id INTEGER NOT NULL,
  method TEXT NOT NULL DEFAULT 'cash', shift_id INTEGER,
  created TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL,
  opening_cash INTEGER NOT NULL, expected_cash INTEGER, counted_cash INTEGER,
  opened TEXT NOT NULL DEFAULT (datetime('now')), closed TEXT);
CREATE UNIQUE INDEX IF NOT EXISTS one_open_shift ON shifts(user_id) WHERE closed IS NULL;
CREATE TABLE IF NOT EXISTS returns (
  id INTEGER PRIMARY KEY, sale_id INTEGER NOT NULL REFERENCES sales(id),
  sale_item_id INTEGER NOT NULL REFERENCES sale_items(id), qty_m INTEGER NOT NULL,
  amount INTEGER NOT NULL, user_id INTEGER NOT NULL,
  created TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS suppliers (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, phone TEXT NOT NULL DEFAULT '');
CREATE TABLE IF NOT EXISTS purchases (
  id INTEGER PRIMARY KEY, supplier_id INTEGER NOT NULL REFERENCES suppliers(id),
  total INTEGER NOT NULL, paid INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'done' CHECK (status IN ('done','cancelled')),
  user_id INTEGER NOT NULL, created TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS purchase_items (
  id INTEGER PRIMARY KEY, purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  product_id INTEGER NOT NULL REFERENCES products(id), name TEXT NOT NULL,
  qty_m INTEGER NOT NULL, total INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS supplier_payments (
  id INTEGER PRIMARY KEY, purchase_id INTEGER NOT NULL REFERENCES purchases(id),
  amount INTEGER NOT NULL, method TEXT NOT NULL, user_id INTEGER NOT NULL,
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
  addColumn(db, 'sales', 'returned', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'payments', 'method', "TEXT NOT NULL DEFAULT 'cash'");
  addColumn(db, 'payments', 'shift_id', 'INTEGER');
  addColumn(db, 'products', 'wholesale_price', 'INTEGER NOT NULL DEFAULT 0'); // 0 — ulgurji narx yo'q
  addColumn(db, 'products', 'alt_unit', "TEXT NOT NULL DEFAULT ''");
  addColumn(db, 'products', 'alt_factor_m', 'INTEGER NOT NULL DEFAULT 0'); // 1 alt = N asosiy birlik
  addColumn(db, 'customers', 'wholesale', 'INTEGER NOT NULL DEFAULT 0');
  addColumn(db, 'customers', 'credit_limit', 'INTEGER'); // NULL — cheklanmagan, 0 — qarz yo'q
  addColumn(db, 'customers', 'due_days', 'INTEGER NOT NULL DEFAULT 30');
  addColumn(db, 'sales', 'due', 'TEXT');
  // Qaytarilganlarni ayirgandan keyingi sotuv qatorlari (hisobotlar uchun).
  db.exec(`CREATE VIEW IF NOT EXISTS sold_lines AS
    SELECT i.sale_id, i.product_id, i.name, i.price, i.cost, s.created,
      i.qty_m - COALESCE((SELECT SUM(qty_m) FROM returns r WHERE r.sale_item_id = i.id), 0) qty_m
    FROM sale_items i JOIN sales s ON s.id = i.sale_id WHERE s.status = 'done'`);
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS one_super ON users(role) WHERE role = '${SUPER}'`);
  if (!db.prepare('SELECT 1 FROM roles LIMIT 1').get()) {
    const add = db.prepare('INSERT INTO roles VALUES (?, ?, ?)');
    for (const [key, title, perms] of DEFAULT_ROLES) add.run(key, title, JSON.stringify(perms));
    db.prepare("INSERT OR IGNORE INTO settings VALUES ('perms_v2', '1')").run();
  }
  grantNewPerms(db);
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

// Oldin o'rnatilgan bazada yangi ruxsatlar administrator va menejerga bir marta qo'shiladi.
function grantNewPerms(db) {
  if (db.prepare("SELECT 1 FROM settings WHERE key = 'perms_v2'").get()) return;
  tx(db, () => {
    for (const role of db.prepare("SELECT key, perms FROM roles WHERE key IN ('admin', 'manager')").all()) {
      const perms = new Set([...JSON.parse(role.perms), 'customers.credit', 'purchases.manage']);
      db.prepare('UPDATE roles SET perms = ? WHERE key = ?').run(JSON.stringify([...perms]), role.key);
    }
    db.prepare("INSERT INTO settings VALUES ('perms_v2', '1')").run();
  });
}

function addColumn(db, table, column, type) {
  if (!db.prepare('SELECT 1 FROM pragma_table_info(?) WHERE name = ?').get(table, column))
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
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
