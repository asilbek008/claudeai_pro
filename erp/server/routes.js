import { randomBytes } from 'node:crypto';
import { tx } from './db.js';
import { backup } from './backup.js';
import { PERMISSIONS, SUPER } from './perms.js';
import { HttpError, bad, str, money, qty, hashPassword, checkPassword } from './util.js';

export const BUSINESS_TYPES = ['shop', 'service', 'production', 'education', 'restaurant', 'other'];
// Marshrut ruxsati: ANY — kirgan har kim, ro'yxat — shulardan bittasi, [SUPER] — faqat super admin.
const ANY = [];
const can = (user, perm) => user.perms.includes(perm);
const seesCost = (user) => can(user, 'profit.view') || can(user, 'products.manage');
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

function passwordInput(value) {
  const password = typeof value === 'string' ? value : '';
  if (password.length < 8 || password.length > 200) throw bad("Parol kamida 8 belgidan iborat bo'lsin");
  return password;
}

function userInput(body) {
  const username = str(body.username, 'Login', { max: 50 }).toLowerCase();
  return { username, password: passwordInput(body.password) };
}

const rolePerms = (db, key) => {
  const role = db.prepare('SELECT perms FROM roles WHERE key = ?').get(String(key));
  return role ? JSON.parse(role.perms) : null;
};

// O'zida yo'q ruxsatni boshqaga berib bo'lmaydi; super adminga hech kim tegmaydi.
function assertCanGrant(db, user, roleKey) {
  if (roleKey === SUPER) throw new HttpError(403, "Super admin ustida amal bajarib bo'lmaydi");
  const perms = rolePerms(db, roleKey);
  if (!perms) throw bad("Lavozim topilmadi");
  if (user.role !== SUPER && !perms.every((p) => can(user, p)))
    throw new HttpError(403, "Bu lavozim sizning vakolatingizdan yuqori");
}

function staffTarget(db, user, id) {
  const target = find(db, 'users', id);
  if (target.id === user.id) throw bad("O'zingiz ustida bu amalni bajara olmaysiz");
  assertCanGrant(db, user, target.role);
  return target;
}

function roleInput(body) {
  const title = str(body.title, 'Lavozim nomi', { max: 60 });
  const perms = Array.isArray(body.perms) ? body.perms : [];
  if (!perms.every((p) => Object.hasOwn(PERMISSIONS, p))) throw bad("Noma'lum ruxsat");
  return [title, JSON.stringify([...new Set(perms)])];
}

function uniqueTitle(db, title, key = '') {
  if (db.prepare('SELECT 1 FROM roles WHERE title = ? AND key <> ?').get(title, key)) throw bad('Bu nomdagi lavozim bor');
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
  ...(seesCost(user) ? { cost: p.cost } : {}),
});

export const METHODS = ['cash', 'card', 'transfer'];

function methodInput(value) {
  const method = value ?? 'cash';
  if (!METHODS.includes(method)) throw bad("To'lov turi noto'g'ri");
  return method;
}

const openShift = (db, userId) =>
  db.prepare('SELECT * FROM shifts WHERE user_id = ? AND closed IS NULL').get(userId);

const shiftCash = (db, shift) => shift.opening_cash + db.prepare(
  "SELECT COALESCE(SUM(amount), 0) v FROM payments WHERE shift_id = ? AND method = 'cash'").get(shift.id).v;

// Pul harakati (manfiy summa — mijozga qaytarish). Naqd pul faqat ochiq smenada.
function addPayment(db, user, saleId, amount, method) {
  const shift = openShift(db, user.id);
  if (method === 'cash' && !shift) throw bad('Naqd pul uchun avval smenani oching');
  if (method === 'cash' && shiftCash(db, shift) + amount < 0) throw bad("Kassada yetarli naqd pul yo'q");
  db.prepare('INSERT INTO payments (sale_id, amount, method, shift_id, user_id) VALUES (?, ?, ?, ?, ?)')
    .run(saleId, amount, method, shift?.id ?? null, user.id);
}

const saleLines = (db, saleId) => db.prepare(`SELECT i.id, i.product_id, i.name, i.price, i.qty_m,
    COALESCE((SELECT SUM(qty_m) FROM returns r WHERE r.sale_item_id = i.id), 0) returned_m
    FROM sale_items i WHERE i.sale_id = ? ORDER BY i.id`).all(saleId);

/** items: [{ line, q }]. Avval qarz kamayadi, ortig'i pul qilib qaytariladi. Tranzaksiya ichida chaqiriladi. */
function returnLines(db, user, sale, items, method) {
  let total = 0;
  for (const { line, q } of items) {
    if (q > line.qty_m - line.returned_m) throw bad(`${line.name}: qaytarish miqdori sotilgandan ko'p`);
    // Yaxlitlash qoldig'i to'planib qolmasligi uchun farq sifatida hisoblanadi.
    const sumOf = (m) => Math.round((line.price * m) / 1000);
    const amount = sumOf(line.returned_m + q) - sumOf(line.returned_m);
    total += amount;
    db.prepare('INSERT INTO returns (sale_id, sale_item_id, qty_m, amount, user_id) VALUES (?, ?, ?, ?, ?)')
      .run(sale.id, line.id, q, amount, user.id);
    if (find(db, 'products', line.product_id).kind === 'goods') {
      db.prepare('UPDATE products SET stock_m = stock_m + ? WHERE id = ?').run(q, line.product_id);
      db.prepare('INSERT INTO stock_moves (product_id, qty_m, note, user_id) VALUES (?, ?, ?, ?)')
        .run(line.product_id, q, `Sotuv #${sale.id} dan qaytdi`, user.id);
    }
  }
  const debt = sale.total - sale.returned - sale.paid;
  const refund = Math.max(0, total - debt);
  if (refund) addPayment(db, user, sale.id, -refund, method);
  db.prepare('UPDATE sales SET returned = returned + ?, paid = paid - ? WHERE id = ?').run(total, refund, sale.id);
  return { total, refund };
}

function doneSale(db, id) {
  const sale = find(db, 'sales', id);
  if (sale.status !== 'done') throw bad('Sotuv bekor qilingan');
  return sale;
}

function createSale(db, body, user) {
  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length || items.length > 200) throw bad("Savatda mahsulot yo'q yoki juda ko'p");
  const customerId = body.customer_id ? find(db, 'customers', body.customer_id).id : null;

  return tx(db, () => {
    const lines = items.map((item) => {
      const p = find(db, 'products', item?.product_id);
      if (!p.active) throw bad(`${p.name} sotuvdan olingan`);
      const q = qty(item.qty, p.name);
      // Narxni faqat ruxsati borlar o'zgartiradi.
      const price = can(user, 'sales.price') && item.price != null ? money(item.price, 'Narx') : p.price;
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
    if (paid) addPayment(db, user, saleId, paid, methodInput(body.method));
    return { id: saleId, total, paid };
  });
}

function dashboard(db, user) {
  const one = (sql) => db.prepare(sql).get();
  const today = "date(created, 'localtime') = date('now', 'localtime')";
  const month = "strftime('%Y-%m', created, 'localtime') = strftime('%Y-%m', 'now', 'localtime')";
  const out = {};
  const sells = can(user, 'sales.create') || can(user, 'profit.view');
  if (sells) {
    out.today = one(`SELECT COUNT(*) count, COALESCE(SUM(total - returned), 0) total FROM sales WHERE status = 'done' AND ${today}`);
    out.month_total = one(`SELECT COALESCE(SUM(total - returned), 0) v FROM sales WHERE status = 'done' AND ${month}`).v;
    out.debt = one("SELECT COALESCE(SUM(total - returned - paid), 0) v FROM sales WHERE status = 'done'").v;
  }
  if (sells || can(user, 'products.manage') || can(user, 'stock.manage')) {
    out.low_stock = db.prepare(`SELECT name, unit, stock_m / 1000.0 stock FROM products
      WHERE active = 1 AND kind = 'goods' AND stock_m <= min_stock_m ORDER BY stock_m LIMIT 10`).all();
  }
  if (!can(user, 'profit.view')) return out;

  const gross = one(`SELECT COALESCE(SUM(CAST(ROUND((price - cost) * qty_m / 1000.0) AS INTEGER)), 0) v
    FROM sold_lines WHERE ${month}`).v;
  const expenses = one(`SELECT COALESCE(SUM(amount), 0) v FROM expenses WHERE ${month}`).v;
  return {
    ...out,
    gross_profit: gross,
    expenses,
    net_profit: gross - expenses,
    days: db.prepare(`WITH RECURSIVE d(day, n) AS (
        SELECT date('now', 'localtime', '-13 days'), 1
        UNION ALL SELECT date(day, '+1 day'), n + 1 FROM d WHERE n < 14)
      SELECT day, COALESCE(SUM(total - returned), 0) total FROM d
      LEFT JOIN sales ON date(created, 'localtime') = day AND status = 'done'
      GROUP BY day ORDER BY day`).all(),
    top: db.prepare(`SELECT name, SUM(qty_m) / 1000.0 qty,
        SUM(CAST(ROUND(price * qty_m / 1000.0) AS INTEGER)) total
      FROM sold_lines WHERE ${month}
      GROUP BY product_id HAVING SUM(qty_m) > 0 ORDER BY total DESC LIMIT 5`).all(),
  };
}

/** [metod, yo'l, kerakli ruxsatlardan biri (null = ochiq), handler] */
export const routes = [
  ['GET', '/api/status', null, ({ db, user }) => {
    const s = settings(db);
    return {
      needs_setup: !db.prepare('SELECT 1 FROM users LIMIT 1').get(),
      business_name: s.business_name ?? '', business_type: s.business_type ?? 'other',
      user: user && { id: user.id, username: user.username, role: user.role, role_title: user.role_title, perms: user.perms },
    };
  }],
  ['POST', '/api/setup', null, ({ db, body, setSession }) => {
    const business = businessInput(body);
    const { username, password } = userInput(body);
    const id = tx(db, () => {
      if (db.prepare('SELECT 1 FROM users LIMIT 1').get()) throw new HttpError(409, 'Tizim allaqachon sozlangan');
      setSetting(db, 'business_name', business.name);
      setSetting(db, 'business_type', business.type);
      return Number(db.prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)')
        .run(username, hashPassword(password), SUPER).lastInsertRowid);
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
  ['POST', '/api/logout', ANY, ({ db, token, setSession }) => {
    db.prepare('DELETE FROM sessions WHERE token = ?').run(token);
    setSession('');
    return { ok: true };
  }],

  ['GET', '/api/dashboard', ANY, ({ db, user }) => dashboard(db, user)],

  ['GET', '/api/products', ['sales.create', 'products.manage', 'stock.manage'], ({ db, user }) =>
    db.prepare('SELECT * FROM products WHERE active = 1 ORDER BY name').all().map((p) => productOut(p, user))],
  ['POST', '/api/products', ['products.manage'], ({ db, body }) => {
    const r = db.prepare('INSERT INTO products (name, kind, unit, price, cost, min_stock_m) VALUES (?, ?, ?, ?, ?, ?)')
      .run(...productInput(body));
    return { id: Number(r.lastInsertRowid) };
  }],
  ['PUT', '/api/products/:id', ['products.manage'], ({ db, body, params }) => {
    const p = find(db, 'products', params.id);
    db.prepare('UPDATE products SET name = ?, kind = ?, unit = ?, price = ?, cost = ?, min_stock_m = ? WHERE id = ?')
      .run(...productInput({ ...body, kind: p.kind }), p.id);
    return { ok: true };
  }],
  ['DELETE', '/api/products/:id', ['products.manage'], ({ db, params }) => {
    db.prepare('UPDATE products SET active = 0 WHERE id = ?').run(find(db, 'products', params.id).id);
    return { ok: true };
  }],
  ['POST', '/api/products/:id/stock', ['stock.manage'], ({ db, body, params, user }) => {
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

  ['GET', '/api/customers', ['sales.create', 'customers.manage'], ({ db }) => db.prepare(`SELECT c.*,
      COALESCE(SUM(s.total - s.returned - s.paid), 0) debt FROM customers c
      LEFT JOIN sales s ON s.customer_id = c.id AND s.status = 'done'
      GROUP BY c.id ORDER BY c.name`).all()],
  ['POST', '/api/customers', ['customers.manage'], ({ db, body }) => {
    const r = db.prepare('INSERT INTO customers (name, phone) VALUES (?, ?)')
      .run(str(body.name, 'Ism'), str(body.phone, 'Telefon', { max: 30, required: false }));
    return { id: Number(r.lastInsertRowid) };
  }],

  ['GET', '/api/sales', ['sales.create', 'sales.cancel'], ({ db }) => db.prepare(`SELECT s.id, s.total, s.returned, s.paid, s.status, s.created,
      c.name customer, u.username seller,
      (SELECT group_concat(name || ' × ' || (qty_m / 1000.0), ', ') FROM sale_items WHERE sale_id = s.id) items
      FROM sales s LEFT JOIN customers c ON c.id = s.customer_id JOIN users u ON u.id = s.user_id
      ORDER BY s.id DESC LIMIT 200`).all()],
  ['POST', '/api/sales', ['sales.create'], ({ db, body, user }) => createSale(db, body, user)],
  ['GET', '/api/sales/:id', ['sales.cancel'], ({ db, params }) =>
    saleLines(db, find(db, 'sales', params.id).id).map((l) => ({
      id: l.id, name: l.name, price: l.price, left: (l.qty_m - l.returned_m) / 1000 }))],
  ['POST', '/api/sales/:id/payments', ['sales.create'], ({ db, body, params, user }) => tx(db, () => {
    const sale = doneSale(db, params.id);
    const amount = money(body.amount, 'Summa', { min: 1 });
    if (amount > sale.total - sale.returned - sale.paid) throw bad('Summa qarzdan katta');
    db.prepare('UPDATE sales SET paid = paid + ? WHERE id = ?').run(amount, sale.id);
    addPayment(db, user, sale.id, amount, methodInput(body.method));
    return { ok: true };
  })],
  ['POST', '/api/sales/:id/return', ['sales.cancel'], ({ db, body, params, user }) => tx(db, () => {
    const sale = doneSale(db, params.id);
    const lines = saleLines(db, sale.id);
    const line = lines.find((l) => l.id === Number(body.item_id));
    if (!line) throw new HttpError(404, 'Topilmadi');
    return returnLines(db, user, sale, [{ line, q: qty(body.qty, line.name) }], methodInput(body.method));
  })],
  ['POST', '/api/sales/:id/cancel', ['sales.cancel'], ({ db, body, params, user }) => tx(db, () => {
    const sale = doneSale(db, params.id);
    const items = saleLines(db, sale.id).map((line) => ({ line, q: line.qty_m - line.returned_m })).filter((i) => i.q);
    const result = returnLines(db, user, sale, items, methodInput(body.method));
    db.prepare("UPDATE sales SET status = 'cancelled' WHERE id = ?").run(sale.id);
    return result;
  })],

  ['GET', '/api/shifts', ['sales.create', 'sales.cancel', 'profit.view'], ({ db, user }) => {
    const current = openShift(db, user.id);
    const all = can(user, 'profit.view') ? 1 : 0;
    return {
      current: current ? { id: current.id, opening_cash: current.opening_cash, cash: shiftCash(db, current) } : null,
      history: db.prepare(`SELECT s.*, u.username FROM shifts s JOIN users u ON u.id = s.user_id
        WHERE s.closed IS NOT NULL AND (? OR s.user_id = ?) ORDER BY s.id DESC LIMIT 50`).all(all, user.id),
    };
  }],
  ['POST', '/api/shifts/open', ['sales.create', 'sales.cancel'], ({ db, body, user }) => {
    if (openShift(db, user.id)) throw bad('Smena allaqachon ochiq');
    db.prepare('INSERT INTO shifts (user_id, opening_cash) VALUES (?, ?)')
      .run(user.id, money(body.opening_cash, "Boshlang'ich pul"));
    return { ok: true };
  }],
  ['POST', '/api/shifts/close', ['sales.create', 'sales.cancel'], ({ db, body, user }) => tx(db, () => {
    const shift = openShift(db, user.id);
    if (!shift) throw bad("Ochiq smena yo'q");
    const counted = money(body.counted_cash, 'Sanalgan pul');
    const expected = shiftCash(db, shift);
    db.prepare("UPDATE shifts SET expected_cash = ?, counted_cash = ?, closed = datetime('now') WHERE id = ?")
      .run(expected, counted, shift.id);
    return { expected, counted, difference: counted - expected };
  })],

  ['POST', '/api/backup', [SUPER], ({ db, backupDir }) => {
    if (!backupDir) throw bad("Zaxira papkasi sozlanmagan");
    return { name: backup(db, backupDir, { manual: true }) };
  }],

  ['GET', '/api/expenses', ['expenses.manage'], ({ db }) => db.prepare('SELECT * FROM expenses ORDER BY id DESC LIMIT 200').all()],
  ['POST', '/api/expenses', ['expenses.manage'], ({ db, body, user }) => {
    db.prepare('INSERT INTO expenses (category, amount, note, user_id) VALUES (?, ?, ?, ?)').run(
      str(body.category, 'Turkum', { max: 60 }), money(body.amount, 'Summa', { min: 1 }),
      str(body.note, 'Izoh', { required: false }), user.id);
    return { ok: true };
  }],

  ['POST', '/api/password', ANY, ({ db, body, user, token }) => {
    const row = find(db, 'users', user.id);
    if (typeof body.old !== 'string' || !checkPassword(body.old, row.password)) throw bad("Eski parol noto'g'ri");
    db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashPassword(passwordInput(body.password)), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token <> ?').run(user.id, token);
    return { ok: true };
  }],

  ['GET', '/api/users', ['users.manage'], ({ db }) => db.prepare(`SELECT u.id, u.username, u.role, u.active,
      COALESCE(r.title, 'Super admin') role_title FROM users u LEFT JOIN roles r ON r.key = u.role ORDER BY u.id`).all()],
  ['POST', '/api/users', ['users.manage'], ({ db, body, user }) => {
    const { username, password } = userInput(body);
    assertCanGrant(db, user, body.role);
    if (db.prepare('SELECT 1 FROM users WHERE username = ?').get(username)) throw bad('Bu login band');
    db.prepare('INSERT INTO users (username, password, role) VALUES (?, ?, ?)')
      .run(username, hashPassword(password), body.role);
    return { ok: true };
  }],
  ['PUT', '/api/users/:id', ['users.manage'], ({ db, body, params, user }) => {
    const target = staffTarget(db, user, params.id);
    if (body.role != null) {
      assertCanGrant(db, user, body.role);
      db.prepare('UPDATE users SET role = ? WHERE id = ?').run(body.role, target.id);
    }
    if (body.password != null) {
      db.prepare('UPDATE users SET password = ? WHERE id = ?').run(hashPassword(passwordInput(body.password)), target.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    }
    return { ok: true };
  }],
  ['POST', '/api/users/:id/toggle', ['users.manage'], ({ db, params, user }) => {
    const target = staffTarget(db, user, params.id);
    db.prepare('UPDATE users SET active = ? WHERE id = ?').run(target.active ? 0 : 1, target.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    return { ok: true };
  }],

  ['GET', '/api/roles', ['users.manage'], ({ db }) => ({
    permissions: PERMISSIONS,
    roles: db.prepare('SELECT * FROM roles ORDER BY rowid').all().map((r) => ({ ...r, perms: JSON.parse(r.perms) })),
  })],
  ['POST', '/api/roles', [SUPER], ({ db, body }) => {
    const [title, perms] = roleInput(body);
    uniqueTitle(db, title);
    db.prepare('INSERT INTO roles VALUES (?, ?, ?)').run(`r${randomBytes(6).toString('hex')}`, title, perms);
    return { ok: true };
  }],
  ['PUT', '/api/roles/:key', [SUPER], ({ db, body, params }) => {
    if (!rolePerms(db, params.key)) throw new HttpError(404, 'Topilmadi');
    const [title, perms] = roleInput(body);
    uniqueTitle(db, title, params.key);
    db.prepare('UPDATE roles SET title = ?, perms = ? WHERE key = ?').run(title, perms, params.key);
    return { ok: true };
  }],
  ['DELETE', '/api/roles/:key', [SUPER], ({ db, params }) => {
    if (db.prepare('SELECT 1 FROM users WHERE role = ?').get(params.key)) throw bad('Bu lavozimda xodim bor');
    db.prepare('DELETE FROM roles WHERE key = ?').run(params.key);
    return { ok: true };
  }],

  ['PUT', '/api/settings', ['settings.manage'], ({ db, body }) => {
    const b = businessInput(body);
    setSetting(db, 'business_name', b.name);
    setSetting(db, 'business_type', b.type);
    return { ok: true };
  }],
];
