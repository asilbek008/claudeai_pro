import { randomBytes } from 'node:crypto';
import { tx } from './db.js';
import { HttpError, bad, str, money, qty, hashPassword, checkPassword } from './util.js';

export const BUSINESS_TYPES = ['shop', 'service', 'production', 'education', 'restaurant', 'other'];
const ALL = ['admin', 'manager', 'cashier'];
const BOSS = ['admin', 'manager'];
const ADMIN = ['admin'];
const SESSION_MS = 12 * 3600 * 1000;

const settings = (db) =>
  Object.fromEntries(db.prepare('SELECT key, value FROM settings').all().map((r) => [r.key, r.value]));

function setSetting(db, key, value) {
  db.prepare('INSERT INTO settings VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

function businessInput(body) {
  const name = str(body.business_name, 'Biznes nomi', { max: 100 });
  const type = str(body.business_type, 'Biznes turi');
  if (!BUSINESS_TYPES.includes(type)) throw bad("Biznes turi noto'g'ri");
  return { name, type };
}

function userInput(body) {
  const username = str(body.username, 'Login', { max: 50 }).toLowerCase();
  const password = typeof body.password === 'string' ? body.password : '';
  if (password.length < 8 || password.length > 200) throw bad("Parol kamida 8 belgidan iborat bo'lsin");
  return { username, password };
}

function newSession(db, userId) {
  const token = randomBytes(32).toString('hex');
  db.prepare('DELETE FROM sessions WHERE expires < ?').run(Date.now());
  db.prepare('INSERT INTO sessions VALUES (?, ?, ?)').run(token, userId, Date.now() + SESSION_MS);
  return token;
}

function find(db, table, id) {
  const row = db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(Number(id) || 0);
  if (!row) throw new HttpError(404, 'Topilmadi');
  return row;
}

function productInput(body) {
  const kind = body.kind === 'service' ? 'service' : 'goods';
  return [
    str(body.name, 'Nomi'), kind, str(body.unit || 'dona', 'Birlik', { max: 20 }),
    money(body.price, 'Narx'), money(body.cost || 0, 'Tannarx'),
    qty(body.min_stock || 0, 'Minimal qoldiq', { min: 0 }),
  ];
}

const productOut = (p, user) => ({
  id: p.id, name: p.name, kind: p.kind, unit: p.unit, price: p.price,
  stock: p.stock_m / 1000, min_stock: p.min_stock_m / 1000,
  ...(user.role === 'cashier' ? {} : { cost: p.cost }),
});

function createSale(db, body, user) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 200) throw bad("Savatda mahsulot yo'q yoki juda ko'p");
  const customerId = body.customer_id ? find(db, 'customers', body.customer_id).id : null;

  return tx(db, () => {
    const lines = items.map((item) => {
      const p = find(db, 'products', item?.product_id);
      if (!p.active) throw bad(`${p.name} sotuvdan olingan`);
      const q = qty(item.qty, p.name);
      // Kassir narxni o'zgartira olmaydi.
      const price = user.role !== 'cashier' && item.price != null ? money(item.price, 'Narx') : p.price;
      if (p.kind === 'goods') {
        const res = db.prepare('UPDATE products SET stock_m = stock_m - ? WHERE id = ? AND stock_m >= ?')
          .run(q, p.id, q);
        if (!res.changes) throw bad(`${p.name}: omborda yetarli emas`);
      }
      return { p, q, price };
    });
    const total = lines.reduce((sum, l) => sum + Math.round((l.price * l.q) / 1000), 0);
    const paid = body.paid == null ? total : money(body.paid, "To'lov");
    if (paid > total) throw bad("To'lov summadan katta");
    if (paid < total && !customerId) throw bad('Qarzga sotish uchun mijozni tanlang');

    const saleId = Number(db.prepare('INSERT INTO sales (customer_id, total, paid, user_id) VALUES (?, ?, ?, ?)')
      .run(customerId, total, paid, user.id).lastInsertRowid);
    for (const { p, q, price } of lines) {
      db.prepare('INSERT INTO sale_items (sale_id, product_id, name, qty_m, price, cost) VALUES (?, ?, ?, ?, ?, ?)')
        .run(saleId, p.id, p.name, q, price, p.cost);
      if (p.kind === 'goods') {
        db.prepare('INSERT INTO stock_moves (product_id, qty_m, note, sale_id, user_id) VALUES (?, ?, ?, ?, ?)')
          .run(p.id, -q, 'Sotuv', saleId, user.id);
      }
    }
    if (paid) db.prepare('INSERT INTO payments (sale_id, amount, user_id) VALUES (?, ?, ?)').run(saleId, paid, user.id);
    return { id: saleId, total, paid };
  });
}

function dashboard(db, user) {
  const one = (sql) => db.prepare(sql).get();
  const today = "date(created, 'localtime') = date('now', 'localtime')";
  const month = "strftime('%Y-%m', created, 'localtime') = strftime('%Y-%m', 'now', 'localtime')";
  const out = {
    today: one(`SELECT COUNT(*) count, COALESCE(SUM(total), 0) total FROM sales WHERE status = 'done' AND ${today}`),
    month_total: one(`SELECT COALESCE(SUM(total), 0) v FROM sales WHERE status = 'done' AND ${month}`).v,
    debt: one("SELECT COALESCE(SUM(total - paid), 0) v FROM sales WHERE status = 'done'").v,
    low_stock: db.prepare(`SELECT name, unit, stock_m / 1000.0 stock FROM products
      WHERE active = 1 AND kind = 'goods' AND stock_m <= min_stock_m ORDER BY stock_m LIMIT 10`).all(),
  };
  if (user.role === 'cashier') return out;

  const gross = one(`SELECT COALESCE(SUM(CAST(ROUND((i.price - i.cost) * i.qty_m / 1000.0) AS INTEGER)), 0) v
    FROM sale_items i JOIN sales s ON s.id = i.sale_id
    WHERE s.status = 'done' AND ${month.replace('created', 's.created')}`).v;
  const expenses = one(`SELECT COALESCE(SUM(amount), 0) v FROM expenses WHERE ${month}`).v;
  return {
    ...out,
    gross_profit: gross,
    expenses,
    net_profit: gross - expenses,
    days: db.prepare(`WITH RECURSIVE d(day, n) AS (
        SELECT date('now', 'localtime', '-13 days'), 1
        UNION ALL SELECT date(day, '+1 day'), n + 1 FROM d WHERE n < 14)
      SELECT day, COALESCE(SUM(total), 0) total FROM d
      LEFT JOIN sales ON date(created, 'localtime') = day AND status = 'done'
      GROUP BY day ORDER BY day`).all(),
    top: db.prepare(`SELECT i.name, SUM(i.qty_m) / 1000.0 qty,
        SUM(CAST(ROUND(i.price * i.qty_m / 1000.0) AS INTEGER)) total
      FROM sale_items i JOIN sales s ON s.id = i.sale_id
      WHERE s.status = 'done' AND ${month.replace('created', 's.created')}
      GROUP BY i.product_id ORDER BY total DESC LIMIT 5`).all(),
  };
}

/** [metod, yo'l, ruxsat etilgan rollar (null = ochiq), handler] */
export const routes = [
  ['GET', '/api/status', null, ({ db, user }) => {
    const s = settings(db);
    return {
      needs_setup: !db.prepare('SELECT 1 FROM users LIMIT 1').get(),
      business_name: s.business_name ?? '', business_type: s.business_type ?? 'other',
      user: user && { username: user.username, role: user.role },
    };
  }],
  ['POST', '/api/setup', null, ({ db, body, setSession }) => {
    const business = businessInput(body);
    const { username, password } = userInput(body);
    const id = tx(db, () => {
      if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new HttpError(409, 'Tizim allaqachon sozlangan');
      setSetting(db, 'business_name', business.name);
      setSetting(db, 'business_type', business.type);
      return Number(db.prepare("INSERT INTO users (username, password, role) VALUES (?, ?, 'admin')")
        .run(username, hashPassword(password)).lastInsertRowid);
    });
    setSession(newSession(db, id));
    return { ok: true };
  }],
  ['POST', '/api/login', null, ({ db, body, setSession }) => {
    const user = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1')
      .get(str(body.username, 'Login').toLowerCase());
    if (!user || typeof body.password !== 'string' || !checkPassword(body.password, user.password))
      throw new HttpError(401, "Login yoki parol noto'g'ri");
    setSession(newSession(db, user.id));
    return { ok: true };
  }],
  ['POST', '/api/logout', ALL, ({ db, token, setSession }) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    setSession('');
    return { ok: true };
  }],

  ['GET', '/api/dashboard', ALL, ({ db, user }) => dashboard(db, user)],

  ['GET', '/api/products', ALL, ({ db, user }) =>
    db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY name').all().map((p) => productOut(p, user))],
  ['POST', '/api/products', BOSS, ({ db, body }) => {
    const r = db.prepare('INSERT INTO products (name, kind, unit, price, cost, min_stock_m) VALUES (?, ?, ?, ?, ?, ?)')
      .run(...productInput(body));
    return { id: Number(r.lastInsertRowid) };
  }],
  ['PUT', '/api/products/:id', BOSS, ({ db, body, params }) => {
    const p = find(db, 'products', params.id);
    db.prepare('UPDATE products SET name = ?, kind = ?, unit = ?, price = ?, cost = ?, min_stock_m = ? WHERE id = ?')
      .run(...productInput({ ...body, kind: p.kind }), p.id);
    return { ok: true };
  }],
  ['DELETE', '/api/products/:id', BOSS, ({ db, params }) => {
    db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(find(db, 'products', params.id).id);
    return { ok: true };
  }],
  ['POST', '/api/products/:id/stock', BOSS, ({ db, body, params, user }) => {
    const p = find(db, 'products', params.id);
    if (p.kind !== 'goods') throw bad("Xizmatda ombor qoldig'i bo'lmaydi");
    const q = qty(body.qty, 'Miqdor', { allowNegative: true });
    tx(db, () => {
      const r = db.prepare('UPDATE products SET stock_m = stock_m + ? WHERE id = ? AND stock_m + ? >= 0')
        .run(q, p.id, q);
      if (!r.changes) throw bad("Qoldiq manfiy bo'lib qoladi");
      db.prepare('INSERT INTO stock_moves (product_id, qty_m, note, user_id) VALUES (?, ?, ?, ?)')
        .run(p.id, q, str(body.note, 'Izoh', { required: false }), user.id);
    });
    return { ok: true };
  }],

  ['GET', '/api/customers', ALL, ({ db }) => db.prepare(`SELECT c.*,
      COALESCE(SUM(s.total - s.paid), 0) debt FROM customers c
      LEFT JOIN sales s ON s.customer_id = c.id AND s.status = 'done'
      GROUP BY c.id ORDER BY c.name`).all()],
  ['POST', '/api/customers', ALL, ({ db, body }) => {
    const r = db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)')
      .run(str(body.name, 'Ism'), str(body.phone, 'Telefon', { max: 30, required: false }));
    return { id: Number(r.lastInsertRowid) };
  }],

  ['GET', '/api/sales', ALL, ({ db }) => db.prepare(`SELECT s.id, s.total, s.paid, s.status, s.created,
      c.name customer, u.username seller,
      (SELECT group_concat(name || ' × ' || (qty_m / 1000.0), ', ') FROM sale_items WHERE sale_id = s.id) items
      FROM sales s LEFT JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.user_id
      ORDER BY s.id DESC LIMIT 200`).all()],
  ['POST', '/api/sales', ALL, ({ db, body, user }) => createSale(db, body, user)],
  ['POST', '/api/sales/:id/payments', ALL, ({ db, body, params, user }) => tx(db, () => {
    const sale = find(db, 'sales', params.id);
    const amount = money(body.amount, 'Summa', { min: 1 });
    if (sale.status !== 'done' || amount > sale.total - sale.paid) throw bad("Summa qarzdan katta yoki sotuv bekor qilingan");
    db.prepare('UPDATE sales SET paid = paid + ? WHERE id = ?').run(amount, sale.id);
    db.prepare('INSERT INTO payments (sale_id, amount, user_id) VALUES (?, ?, ?)').run(sale.id, amount, user.id);
    return { ok: true };
  })],
  ['POST', '/api/sales/:id/cancel', BOSS, ({ db, params, user }) => tx(db, () => {
    const sale = find(db, 'sales', params.id);
    if (sale.status !== 'done') throw bad('Sotuv allaqachon bekor qilingan');
    const moves = db.prepare('SELECT product_id, qty_m FROM stock_moves WHERE sale_id = ?').all(sale.id);
    for (const m of moves) {
      db.prepare('UPDATE products SET stock_m = stock_m - ? WHERE id = ?').run(m.qty_m, m.product_id);
      db.prepare('INSERT INTO stock_moves (product_id, qty_m, note, user_id) VALUES (?, ?, ?, ?)')
        .run(m.product_id, -m.qty_m, `Sotuv #${sale.id} bekor qilindi`, user.id);
    }
    db.prepare("UPDATE sales SET status = 'cancelled' WHERE id = ?").run(sale.id);
    return { ok: true };
  })],

  ['GET', '/api/expenses', BOSS, ({ db }) => db.prepare('SELECT * FROM expenses ORDER BY id DESC LIMIT 200').all()],
  ['POST', '/api/expenses', BOSS, ({ db, body, user }) => {
    db.prepare('INSERT INTO expenses (category, amount, note, user_id) VALUES (?, ?, ?, ?)').run(
      str(body.category, 'Turkum', { max: 60 }), money(body.amount, 'Summa', { min: 1 }),
      str(body.note, 'Izoh', { required: false }), user.id);
    return { ok: true };
  }],

  ['GET', '/api/users', ADMIN, ({ db }) => db.prepare('SELECT id, username, role, active FROM users').all()],
  ['POST', '/api/users', ADMIN, ({ db, body }) => {
    const { username, password } = userInput(body);
    if (!ALL.includes(body.role)) throw bad("Rol noto'g'ri");
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw bad('Bu login band');
    db.prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)')
      .run(username, hashPassword(password), body.role);
    return { ok: true };
  }],
  ['POST', '/api/users/:id/toggle', ADMIN, ({ db, params, user }) => {
    const target = find(db, 'users', params.id);
    if (target.id === user.id) throw bad("O'zingizni o'chira olmaysiz");
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(target.active ? 0 : 1, target.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    return { ok: true };
  }],
  ['PUT', '/api/settings', ADMIN, ({ db, body }) => {
    const b = businessInput(body);
    setSetting(db, 'business_name', b.name);
    setSetting(db, 'business_type', b.type);
    return { ok: true };
  }],
];
