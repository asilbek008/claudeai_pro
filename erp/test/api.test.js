import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../server/db.js';
import { backup } from '../server/backup.js';
import { createApp } from '../server/app.js';

test("to'liq oqim: sozlash, ombor, qarzga sotuv, bekor qilish, rollar", async (t) => {
  const server = createApp(openDb(':memory:'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;

  const client = () => {
    let cookie = '';
    return async (path, method = 'GET', body) => {
      const res = await fetch(`${base}/api${path}`, {
        method, headers: { cookie, ...(method !== 'GET' && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body),
      });
      cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
      return { status: res.status, data: await res.json() };
    };
  };

  const admin = client();
  assert.equal((await admin('/dashboard')).status, 401);
  const setup = { business_name: 'Test', business_type: 'shop', username: 'boss', password: 'sinov-paroli' };
  assert.equal((await admin('/setup', 'POST', setup)).status, 200);
  assert.equal((await client()('/setup', 'POST', setup)).status, 409);

  const { data: { id } } = await admin('/products', 'POST', { name: 'Un', unit: 'kg', price: 8000, cost: 6000 });
  await admin(`/products/${id}/stock`, 'POST', { qty: 10 });

  const tooMuch = { items: [{ product_id: id, qty: 6 }, { product_id: id, qty: 6 }] };
  assert.equal((await admin('/sales', 'POST', tooMuch)).status, 400);
  assert.equal((await admin('/products')).data[0].stock, 10, 'xato sotuv omborni o‘zgartirmaydi');

  const items = [{ product_id: id, qty: 1.5 }];
  assert.match((await admin('/sales', 'POST', { items })).data.error, /smenani oching/);
  assert.equal((await admin('/products')).data[0].stock, 10);
  await admin('/shifts/open', 'POST', { opening_cash: 50000 });
  assert.equal((await admin('/shifts/open', 'POST', { opening_cash: 0 })).status, 400);
  assert.equal((await admin('/sales', 'POST', { items, paid: 0 })).status, 400, 'mijozsiz qarz yo‘q');
  const customer = (await admin('/customers', 'POST', { name: 'Ali' })).data.id;
  const sale = (await admin('/sales', 'POST', { items, paid: 2000, customer_id: customer })).data;
  assert.equal(sale.total, 12000);

  let dash = (await admin('/dashboard')).data;
  assert.equal(dash.debt, 10000);
  assert.equal(dash.gross_profit, 3000);
  assert.equal(dash.days.length, 14);

  assert.equal((await admin(`/sales/${sale.id}/payments`, 'POST', { amount: 20000 })).status, 400);
  assert.equal((await admin(`/sales/${sale.id}/payments`, 'POST', { amount: 4000 })).status, 200);
  assert.equal((await admin('/customers')).data[0].debt, 6000);

  await admin('/users', 'POST', { username: 'kassa', password: 'kassa-paroli', role: 'cashier' });
  const cashier = client();
  await cashier('/login', 'POST', { username: 'kassa', password: 'kassa-paroli' });
  await cashier('/shifts/open', 'POST', { opening_cash: 0 });
  assert.equal((await cashier('/expenses')).status, 403);
  assert.equal((await cashier('/products')).data[0].cost, undefined);
  assert.equal((await cashier('/dashboard')).data.net_profit, undefined);
  const cheap = (await cashier('/sales', 'POST', { items: [{ product_id: id, qty: 1, price: 1 }] })).data;
  assert.equal(cheap.total, 8000, 'kassir narxni o‘zgartira olmaydi');

  assert.equal((await admin(`/sales/${sale.id}/cancel`, 'POST', {})).status, 200);
  assert.equal((await admin(`/sales/${sale.id}/cancel`, 'POST', {})).status, 400);
  assert.equal((await admin('/products')).data[0].stock, 9);
  dash = (await admin('/dashboard')).data;
  assert.equal(dash.debt, 0);

  // Qisman qaytarish: avval qarz kamayadi, keyin pul qaytadi
  const credit = (await admin('/sales', 'POST', { items: [{ product_id: id, qty: 3 }], paid: 16000, method: 'card', customer_id: customer })).data;
  const [line] = (await admin(`/sales/${credit.id}`)).data;
  const back = (q) => admin(`/sales/${credit.id}/return`, 'POST', { item_id: line.id, qty: q });
  assert.equal((await back(4)).status, 400);
  assert.deepEqual((await back(1)).data, { total: 8000, refund: 0 });
  assert.equal((await admin('/dashboard')).data.debt, 0);
  const cashBefore = (await admin('/shifts')).data.current.cash;
  assert.deepEqual((await back(1)).data, { total: 8000, refund: 8000 });
  assert.equal((await admin('/shifts')).data.current.cash, cashBefore - 8000);
  assert.equal((await back(2)).status, 400, 'qolgani 1 ta');
  assert.equal((await admin('/dashboard')).data.top[0].qty, 2);
  const closed = (await admin('/shifts/close', 'POST', { counted_cash: cashBefore - 9000 })).data;
  assert.equal(closed.difference, -1000);
  assert.equal((await admin('/shifts')).data.history.length, 1);
  assert.equal((await back(1)).status, 400, 'smenasiz naqd qaytarib bo‘lmaydi');
  assert.equal((await cashier('/backup', 'POST', {})).status, 403);

  // Lavozimlar va super admin
  const users = (await admin('/users')).data;
  const boss = users.find((u) => u.role === 'superadmin');
  await admin('/users', 'POST', { username: 'adm', password: 'adm-paroli', role: 'admin' });
  await admin('/users', 'POST', { username: 'ombor', password: 'ombor-paroli', role: 'warehouse' });
  const adm = client();
  await adm('/login', 'POST', { username: 'adm', password: 'adm-paroli' });
  assert.equal((await adm('/users', 'POST', { username: 'x', password: 'x-parol-123', role: 'superadmin' })).status, 403);
  assert.equal((await adm(`/users/${boss.id}/toggle`, 'POST', {})).status, 403);
  assert.equal((await adm(`/users/${boss.id}`, 'PUT', { password: 'yangi-parol-1' })).status, 403);
  assert.equal((await adm('/roles', 'POST', { title: 'Y', perms: [] })).status, 403);

  const store = client();
  await store('/login', 'POST', { username: 'ombor', password: 'ombor-paroli' });
  assert.equal((await store(`/products/${id}/stock`, 'POST', { qty: 1 })).status, 200);
  assert.equal((await store('/sales', 'POST', { items })).status, 403);
  assert.equal((await store('/dashboard')).data.today, undefined);

  // Xodim boshqaradigan cheklangan lavozim o'zidan yuqorisini bera olmaydi
  assert.equal((await admin('/roles', 'POST', { title: 'HR', perms: ['users.manage'] })).status, 200);
  const hrKey = (await admin('/roles')).data.roles.find((r) => r.title === 'HR').key;
  await admin('/users', 'POST', { username: 'hr', password: 'hr-paroli-1', role: hrKey });
  const hr = client();
  await hr('/login', 'POST', { username: 'hr', password: 'hr-paroli-1' });
  assert.equal((await hr('/users', 'POST', { username: 'z', password: 'z-parol-123', role: 'admin' })).status, 403);
  assert.equal((await admin(`/roles/${hrKey}`, 'DELETE', {})).status, 400);

  // Lavozim o'zgarsa, ruxsat darhol o'zgaradi
  await admin('/roles/warehouse', 'PUT', { title: 'Omborchi', perms: [] });
  assert.equal((await store(`/products/${id}/stock`, 'POST', { qty: 1 })).status, 403);
});

test("eski bazadagi birinchi admin super adminga aylanadi", (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'erp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'erp.db');
  const old = new DatabaseSync(path);
  old.exec(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL UNIQUE, password TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('admin','manager','cashier')), active INTEGER NOT NULL DEFAULT 1);
    INSERT INTO users VALUES (1, 'a', 'x', 'admin', 1), (2, 'b', 'x', 'admin', 1);`);
  old.close();
  const db = openDb(path);
  assert.deepEqual(db.prepare('SELECT role FROM users ORDER BY id').all().map((u) => u.role), ['superadmin', 'admin']);
  db.close();
});

test("zaxira nusxa olinadi va eskilari o'chiriladi", (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'erp-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const db = openDb(':memory:');
  for (const day of [1, 2, 3]) backup(db, dir, { keep: 2, now: new Date(Date.UTC(2026, 0, day)) });
  assert.deepEqual(readdirSync(dir).sort(), ['erp-2026-01-02.db', 'erp-2026-01-03.db']);
  const copy = new DatabaseSync(join(dir, 'erp-2026-01-03.db'), { readOnly: true });
  assert.equal(copy.prepare('SELECT COUNT(*) n FROM roles').get().n, 6);
  copy.close();
});

test('birliklar, xarid, ulgurji narx va qarz limiti', async (t) => {
  const server = createApp(openDb(':memory:'));
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  let cookie = '';
  const call = async (path, method = 'GET', body) => {
    const res = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
      method, headers: { cookie, ...(method !== 'GET' && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify(body),
    });
    cookie = res.headers.get('set-cookie')?.split(';')[0] ?? cookie;
    return { status: res.status, data: await res.json() };
  };
  await call('/setup', 'POST', { business_name: 'Q', business_type: 'shop', username: 'boss', password: 'sinov-paroli' });
  const tile = (await call('/products', 'POST', { name: 'Kafel', unit: 'm2', price: 100000, cost: 0,
    wholesale_price: 90000, alt_unit: 'quti', alt_factor: 1.44 })).data.id;
  const supplier = (await call('/suppliers', 'POST', { name: 'Zavod' })).data.id;
  const buy = (qty, price, paid) => call('/purchases', 'POST',
    { supplier_id: supplier, paid, method: 'transfer', items: [{ product_id: tile, qty, unit: 'alt', price }] });
  assert.deepEqual((await buy(10, 86400, 0)).data, { id: 1, total: 864000, paid: 0 });
  let [p] = (await call('/products')).data;
  assert.equal(p.stock, 14.4);
  assert.equal(p.cost, 60000);
  await buy(10, 115200, 1152000);
  [p] = (await call('/products')).data;
  assert.equal(p.cost, 70000, "o'rtacha tannarx");
  assert.equal((await call('/suppliers')).data[0].debt, 864000);
  assert.equal((await call('/purchases/1/payments', 'POST', { amount: 864000, method: 'transfer' })).status, 200);

  const usta = (await call('/customers', 'POST', { name: 'Usta', wholesale: '1', credit_limit: 200000, due_days: 10 })).data.id;
  const sell = (qty) => call('/sales', 'POST', { customer_id: usta, paid: 0, items: [{ product_id: tile, qty, unit: 'alt' }] });
  assert.equal((await sell(1)).data.total, 129600, 'ulgurji narx × 1.44');
  assert.equal((await sell(1)).status, 400, 'limitdan oshadi');
  assert.equal((await call('/products')).data[0].stock, 27.36, 'rad etilgan sotuv omborni o‘zgartirmaydi');
  const account = (await call(`/customers/${usta}`)).data;
  assert.equal(account.debt, 129600);
  assert.ok(account.rows[0].due);
  assert.equal((await call('/purchases/2/cancel', 'POST', {})).status, 200);
  assert.equal((await call('/purchases/1/cancel', 'POST', {})).status, 400, 'bir qismi sotilgan');
});
