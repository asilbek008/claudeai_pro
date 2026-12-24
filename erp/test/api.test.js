import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openDb } from '../server/db.js';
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
});
