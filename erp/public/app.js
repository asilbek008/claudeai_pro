const root = document.getElementById('root');
let state = {};
let page = 'dashboard';
let cart = [];

// Barcha matn textContent orqali qo'yiladi — HTML in'eksiyasi bo'lmaydi.
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k in el) el[k] = v;
    else el.setAttribute(k, v);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

function toast(message) {
  document.getElementById('toast')?.remove();
  const el = h('div', { id: 'toast', role: 'alert' }, message);
  document.body.append(el);
  setTimeout(() => el.remove(), 4000);
}

async function api(path, method = 'GET', body) {
  const res = await fetch(`/api${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body && JSON.stringify(body),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

const run = async (fn) => { try { await fn(); } catch (e) { toast(e.message); } };
const sum = (n) => `${Math.round(n).toLocaleString('ru-RU')} so'm`;
const when = (utc) => new Date(`${utc.replace(' ', 'T')}Z`).toLocaleString('ru-RU');

// Biznes turiga qarab atamalar.
const WORDS = {
  shop: ['Mahsulotlar', 'Mijozlar', 'Sotuv'],
  service: ['Xizmatlar va materiallar', 'Mijozlar', 'Buyurtma'],
  production: ['Mahsulot va xomashyo', 'Xaridorlar', 'Sotuv'],
  education: ['Kurslar va materiallar', "O'quvchilar", "To'lov"],
  restaurant: ['Taomlar va mahsulotlar', 'Mehmonlar', 'Buyurtma'],
  other: ['Mahsulot va xizmatlar', 'Mijozlar', 'Sotuv'],
};
const TYPE_NAMES = { shop: "Do'kon / savdo", service: 'Xizmat ko‘rsatish', production: 'Ishlab chiqarish', education: "O'quv markazi", restaurant: 'Restoran / kafe', other: 'Boshqa' };
const METHOD_OPTIONS = [['cash', 'Naqd'], ['card', 'Karta'], ['transfer', "O'tkazma"]];
let returning = null; // qaytarish oynasi ochilgan sotuv raqami
let buyer = ''; // savatdagi mijoz
let buy = []; // xarid savati
let editing = null; // tahrirlanayotgan mahsulot
let statement = null; // hisob varaqasi ochilgan mijoz
const words = () => WORDS[state.business_type] ?? WORDS.other;
const can = (perm) => state.user.perms.includes(perm);
const isSuper = () => state.user.role === 'superadmin';
const allowedPage = (p) => (!p.super || isSuper()) && (!p.perms || p.perms.some(can));

const field = (label, name, props = {}) => h('label', {}, label, h('input', { name, required: true, ...props }));
const select = (label, name, options, value) => {
  const el = h('select', { name }, options.map(([v, t]) => h('option', { value: v }, t)));
  if (value != null) el.value = value;
  return h('label', {}, label, el);
};
const form = (fields, submit, onSubmit) => h('form', {
  onsubmit: (e) => {
    e.preventDefault();
    const data = Object.fromEntries(new FormData(e.target));
    run(() => onSubmit(data));
  },
}, fields, h('button', {}, submit));
const card = (title, ...body) => h('div', { className: 'card' }, title && h('h3', {}, title), body);
const table = (heads, rows) => h('div', { className: 'scroll' }, rows.length
  ? h('table', {}, h('tr', {}, heads.map((t) => h('th', {}, t))), rows.map((r) => h('tr', {}, r.map((c) => h('td', {}, c)))))
  : h('p', {}, "Hozircha ma'lumot yo'q"));
const btn = (text, onClick) => h('button', { type: 'button', className: 'ghost', onclick: () => run(onClick) }, text);

// Jadval qatorlarini yozilgan matn bo'yicha saralaydi.
function searchable(content) {
  return [h('input', { type: 'search', placeholder: 'Qidirish…', className: 'search', oninput: (e) => {
    const q = e.target.value.toLowerCase();
    content.querySelectorAll('tr').forEach((tr, i) => { if (i) tr.hidden = !tr.textContent.toLowerCase().includes(q); });
  } }), content];
}

// Mahsulot tanlash: qidiruv, ro'yxat va birlik.
function picker(products, label, extra, submit, onSubmit) {
  const list = h('select', { name: 'id', required: true });
  const unit = h('select', { name: 'unit' });
  const units = () => {
    const p = products.find((x) => x.id === Number(list.value));
    unit.replaceChildren(...(!p ? [] : [h('option', { value: 'base' }, p.unit),
      p.alt_unit && h('option', { value: 'alt' }, `${p.alt_unit} (= ${p.alt_factor} ${p.unit})`)].filter(Boolean)));
  };
  const fill = (q) => {
    list.replaceChildren(...products.filter((p) => p.name.toLowerCase().includes(q.toLowerCase()))
      .map((p) => h('option', { value: p.id }, label(p))));
    units();
  };
  list.addEventListener('change', units);
  fill('');
  return form([
    h('label', {}, 'Qidirish', h('input', { type: 'search', placeholder: 'Nomi…', oninput: (e) => fill(e.target.value) })),
    h('label', {}, 'Mahsulot', list),
    h('label', {}, 'Birlik', unit),
    field('Miqdor', 'qty', { type: 'number', step: '0.001', min: '0.001', value: '1' }),
    extra,
  ], submit, (data) => onSubmit(products.find((p) => p.id === Number(data.id)), data));
}

const amountOf = (c) => Math.round(c.qty * (c.unit === 'alt' ? c.p.alt_factor : 1) * 1000) / 1000;
const unitName = (c) => (c.unit === 'alt' ? c.p.alt_unit : c.p.unit);

const PAGES = {
  dashboard: { title: () => 'Dashboard', async view() {
    const d = await api('/dashboard');
    const stat = (label, value) => h('div', { className: 'card' }, h('small', {}, label), h('b', {}, value));
    const profit = d.net_profit != null;
    const max = Math.max(1, ...(d.days ?? []).map((x) => x.total));
    return [
      h('div', { className: 'cards' },
        d.today && [
          stat(`Bugun (${d.today.count} ta)`, sum(d.today.total)),
          stat('Shu oy tushumi', sum(d.month_total)),
          stat('Mijozlar qarzi', sum(d.debt)),
        ],
        profit && [
          stat('Yalpi foyda (oy)', sum(d.gross_profit)),
          stat('Xarajat (oy)', sum(d.expenses)),
          stat('Sof foyda (oy)', sum(d.net_profit)),
        ]),
      d.days && card('Oxirgi 14 kun', h('div', { className: 'bars' }, d.days.map((x) => {
        const bar = h('div', { title: `${x.day}: ${sum(x.total)}` });
        bar.style.height = `${(x.total / max) * 100}%`;
        return bar;
      }))),
      d.top && card('Eng ko‘p tushum (oy)', table(['Nomi', 'Miqdor', 'Summa'], d.top.map((t) => [t.name, t.qty, sum(t.total)]))),
      d.low_stock && card('Tugayotgan mahsulotlar', table(['Nomi', 'Qoldiq'], d.low_stock.map((p) => [p.name, h('span', { className: 'low' }, `${p.stock} ${p.unit}`)]))),
    ];
  } },

  sale: { title: () => words()[2], perms: ['sales.create', 'sales.cancel'], async view() {
    const sells = can('sales.create');
    const [products, customers, sales] = await Promise.all(
      sells ? [api('/products'), api('/customers'), api('/sales')] : [[], [], api('/sales')]);
    const { current } = await api('/shifts').catch(() => ({ current: null }));
    const lines = returning ? await api(`/sales/${returning}`) : null;
    const who = customers.find((c) => c.id === Number(buyer));
    const priceOf = (p) => (who?.wholesale && p.wholesale_price) || p.price;
    const lineOf = (c) => Math.round(priceOf(c.p) * amountOf(c));
    const total = cart.reduce((s, c) => s + lineOf(c), 0);
    return [
      card(current ? `Smena ochiq — kassada ${sum(current.cash)}` : 'Smena yopiq (naqd savdo uchun oching)', current
        ? form([field('Kassada sanalgan pul', 'counted_cash', { type: 'number', min: '0' })], 'Smenani yopish', async (data) => {
          if (!confirm('Smena yopilsinmi?')) return;
          const res = await api('/shifts/close', 'POST', data);
          await render();
          toast(res.difference === 0 ? 'Kassa to‘g‘ri chiqdi' : `Farq: ${sum(res.difference)}`);
        })
        : form([field("Boshlang'ich pul", 'opening_cash', { type: 'number', min: '0', value: '0' })], 'Smenani ochish',
          async (data) => { await api('/shifts/open', 'POST', data); await render(); })),
      lines && card(`№${returning} sotuvdan qaytarish`,
        form([
          select('Mahsulot', 'item_id', lines.filter((l) => l.left > 0).map((l) => [l.id, `${l.name} — qolgan ${l.left}`])),
          field('Miqdor', 'qty', { type: 'number', step: '0.001', min: '0.001' }),
          select('Pul qaytarish turi', 'method', METHOD_OPTIONS),
        ], 'Qaytarish', async (data) => {
          const res = await api(`/sales/${returning}/return`, 'POST', data);
          returning = null;
          await render();
          toast(res.refund ? `Mijozga qaytaring: ${sum(res.refund)}` : 'Qarzdan ayirildi');
        }),
        btn('Yopish', async () => { returning = null; await render(); })),
      sells && card('Savatga qo‘shish', products.length
        ? picker(products, (p) => `${p.name} — ${sum(priceOf(p))}${p.kind === 'goods' ? ` (${p.stock} ${p.unit})` : ''}`,
          [], "Qo'shish", async (p, { qty, unit }) => { if (p) cart.push({ p, unit, qty: Number(qty) }); await render(); })
        : h('p', {}, `Avval "${words()[0]}" bo'limida qo'shing.`)),
      sells && card('Mijoz', form([
        h('label', {}, 'Tanlang', (() => {
          const el = h('select', { onchange: (e) => { buyer = e.target.value; run(render); } },
            h('option', { value: '' }, '— tanlanmagan —'),
            customers.map((c) => h('option', { value: c.id }, `${c.name}${c.wholesale ? ' (ulgurji)' : ''}`)));
          el.value = buyer;
          return el;
        })()),
      ], 'OK', async () => render()),
      who && h('p', {}, `Qarzi: ${sum(who.debt)}${who.credit_limit == null ? '' : ` · limit: ${sum(who.credit_limit)}`}`,
        who.overdue > 0 && h('span', { className: 'low' }, ` · muddati o'tgan: ${sum(who.overdue)}`))),
      cart.length > 0 && card(`Savat — ${sum(total)}`,
        table(['Nomi', 'Miqdor', 'Summa', ''], cart.map((c, i) => [c.p.name, `${c.qty} ${unitName(c)}`, sum(lineOf(c)),
          btn('✕', async () => { cart.splice(i, 1); await render(); })])),
        form([
          field("To'langan summa", 'paid', { type: 'number', min: '0', max: String(total), value: String(total) }),
          select("To'lov turi", 'method', METHOD_OPTIONS),
        ], 'Rasmiylashtirish', async ({ paid, method }) => {
          await api('/sales', 'POST', { customer_id: buyer, method, paid: Number(paid),
            items: cart.map((c) => ({ product_id: c.p.id, qty: c.qty, unit: c.unit })) });
          cart = [];
          buyer = '';
          await render();
        })),
      card('Tarix', table(['№', 'Vaqt', 'Tarkibi', 'Mijoz', 'Summa', 'Qarz', ''], sales.map((s) => {
        const debt = s.total - s.returned - s.paid;
        const done = s.status === 'done';
        const payDebt = async (method, label) => {
          const amount = prompt(`${label} orqali to'lov summasi`, String(debt));
          if (amount) { await api(`/sales/${s.id}/payments`, 'POST', { amount: Number(amount), method }); await render(); }
        };
        return [s.id, when(s.created), s.items, s.customer ?? '—',
          s.returned && done ? `${sum(s.total - s.returned)} (qaytdi: ${sum(s.returned)})` : sum(s.total),
          done ? (debt ? h('span', { className: 'low' }, sum(debt)) : '—') : 'Bekor qilingan',
          done && [
            sells && debt > 0 && METHOD_OPTIONS.map(([method, label]) => btn(`${label} to'lov`, () => payDebt(method, label))),
            can('sales.cancel') && s.total > s.returned && btn('Qaytarish', async () => {
              returning = s.id;
              await render();
              window.scrollTo(0, 0);
            }),
            can('sales.cancel') && btn('Bekor qilish', async () => {
              if (confirm(`№${s.id} sotuv bekor qilinsinmi? To'langan pul naqd qaytariladi.`)) {
                await api(`/sales/${s.id}/cancel`, 'POST', {});
                await render();
              }
            }),
          ]];
      }))),
    ];
  } },

  products: { title: () => words()[0], perms: ['sales.create', 'products.manage', 'stock.manage'], async view() {
    const products = await api('/products');
    const edit = products.find((p) => p.id === editing);
    const defaultKind = ['service', 'education'].includes(state.business_type) ? 'service' : 'goods';
    const num = (label, name, value, step = '1') => field(label, name, { type: 'number', min: '0', step, value: String(value ?? 0) });
    return [
      can('products.manage') && card(edit ? `Tahrirlash: ${edit.name}` : "Yangi qo'shish", form([
        field('Nomi', 'name', { value: edit?.name ?? '' }),
        !edit && select('Turi', 'kind', [['goods', 'Tovar (omborda)'], ['service', 'Xizmat']], defaultKind),
        field('Asosiy birlik', 'unit', { value: edit?.unit ?? 'dona' }),
        num('Sotuv narxi', 'price', edit?.price),
        num('Ulgurji narx (0 — yo‘q)', 'wholesale_price', edit?.wholesale_price),
        num('Tannarx', 'cost', edit?.cost),
        num('Minimal qoldiq', 'min_stock', edit?.min_stock, '0.001'),
        field("Qo'shimcha birlik (ixtiyoriy)", 'alt_unit', { required: false, value: edit?.alt_unit ?? '', placeholder: 'quti, tonna' }),
        field('1 qo‘shimcha = nechta asosiy', 'alt_factor', { required: false, type: 'number', min: '0.001', step: '0.001', value: String(edit?.alt_factor || '') }),
      ], 'Saqlash', async (data) => {
        await api(edit ? `/products/${edit.id}` : '/products', edit ? 'PUT' : 'POST', edit ? { ...data, kind: edit.kind } : data);
        editing = null;
        await render();
      }), edit && btn('Bekor', async () => { editing = null; await render(); })),
      card('Ro‘yxat', searchable(table(['Nomi', 'Narx', 'Qoldiq', ''], products.map((p) => [p.name,
        p.wholesale_price ? `${sum(p.price)} / ulgurji ${sum(p.wholesale_price)}` : sum(p.price),
        p.kind === 'service' ? 'Xizmat' : h('span', { className: p.stock <= p.min_stock ? 'low' : '' },
          `${p.stock} ${p.unit}${p.alt_unit ? ` (${Math.round((p.stock / p.alt_factor) * 100) / 100} ${p.alt_unit})` : ''}`),
        [
          can('stock.manage') && p.kind === 'goods' && btn('Kirim / chiqim', async () => {
            const qty = prompt("Miqdor (chiqim uchun manfiy son)");
            if (qty) { await api(`/products/${p.id}/stock`, 'POST', { qty: Number(qty.replace(',', '.')) }); await render(); }
          }),
          can('products.manage') && [
            btn('Tahrirlash', async () => { editing = p.id; await render(); window.scrollTo(0, 0); }),
            btn("O'chirish", async () => {
              if (confirm(`"${p.name}" ro'yxatdan olinsinmi?`)) { await api(`/products/${p.id}`, 'DELETE', {}); await render(); }
            }),
          ],
        ]])))),
    ];
  } },

  customers: { title: () => words()[1], perms: ['sales.create', 'customers.manage', 'customers.credit'], async view() {
    const customers = await api('/customers');
    const account = statement ? await api(`/customers/${statement}`) : null;
    let balance = 0;
    const credit = (c) => can('customers.credit') && [
      select('Narx turi', 'wholesale', [['', 'Chakana'], ['1', 'Ulgurji']], c?.wholesale ? '1' : ''),
      field("Qarz limiti (bo'sh — cheksiz)", 'credit_limit', { required: false, type: 'number', min: '0', value: String(c?.credit_limit ?? '') }),
      field('Qarz muddati (kun)', 'due_days', { type: 'number', min: '0', value: String(c?.due_days ?? 30) }),
    ];
    const target = can('customers.credit') && customers.find((c) => c.id === editing);
    return [
      account && card(`Hisob varaqasi: ${account.name} — qarz ${sum(account.debt)}`,
        table(['Vaqt', 'Amal', 'Summa', 'Qoldiq', 'Muddat'], account.rows.map((r) => {
          balance += r.amount;
          return [when(r.created), r.label, sum(r.amount), sum(balance), r.due ?? ''];
        })),
        btn('Chop etish', async () => window.print()),
        btn('Yopish', async () => { statement = null; await render(); })),
      target && card(`Shartlar: ${target.name}`, form(credit(target), 'Saqlash', async (data) => {
        await api(`/customers/${target.id}`, 'PUT', data);
        editing = null;
        await render();
      })),
      can('customers.manage') && card("Yangi qo'shish", form([field('Ism', 'name'), field('Telefon', 'phone', { required: false, type: 'tel' }), credit()],
        'Saqlash', async (data) => { await api('/customers', 'POST', data); await render(); })),
      card('Ro‘yxat', searchable(table(['Ism', 'Telefon', 'Qarz', 'Limit', ''], customers.map((c) => [
        `${c.name}${c.wholesale ? ' (ulgurji)' : ''}`, c.phone || '—',
        c.debt ? h('span', { className: 'low' }, sum(c.debt), c.overdue > 0 && ` (muddati o'tgan: ${sum(c.overdue)})`) : '—',
        c.credit_limit == null ? '—' : sum(c.credit_limit),
        [
          btn('Varaqa', async () => { statement = c.id; await render(); window.scrollTo(0, 0); }),
          can('customers.credit') && btn('Shartlar', async () => { editing = c.id; await render(); window.scrollTo(0, 0); }),
        ]])))),
    ];
  } },

  purchases: { title: () => 'Xaridlar', perms: ['purchases.manage'], async view() {
    const [products, suppliers, purchases] = await Promise.all([api('/products'), api('/suppliers'), api('/purchases')]);
    const goods = products.filter((p) => p.kind === 'goods');
    const total = buy.reduce((s, c) => s + Math.round(c.price * c.qty), 0);
    return [
      card('Yetkazib beruvchi qo‘shish', form([field('Nomi', 'name'), field('Telefon', 'phone', { required: false, type: 'tel' })],
        'Saqlash', async (data) => { await api('/suppliers', 'POST', data); await render(); })),
      card('Kirim qilinadigan tovar', goods.length
        ? picker(goods, (p) => `${p.name} (${p.stock} ${p.unit})`, field('1 birlik kirim narxi', 'price', { type: 'number', min: '0' }),
          "Qo'shish", async (p, { qty, unit, price }) => { if (p) buy.push({ p, unit, qty: Number(qty), price: Number(price) }); await render(); })
        : h('p', {}, `Avval "${words()[0]}" bo'limida tovar qo'shing.`)),
      buy.length > 0 && card(`Xarid — ${sum(total)}`,
        table(['Nomi', 'Miqdor', 'Summa', ''], buy.map((c, i) => [c.p.name, `${c.qty} ${unitName(c)}`, sum(c.price * c.qty),
          btn('✕', async () => { buy.splice(i, 1); await render(); })])),
        suppliers.length ? form([
          select('Yetkazib beruvchi', 'supplier_id', suppliers.map((x) => [x.id, x.name])),
          field("To'langan summa", 'paid', { type: 'number', min: '0', max: String(total), value: String(total) }),
          select("To'lov turi", 'method', METHOD_OPTIONS),
        ], 'Kirim qilish', async ({ supplier_id, paid, method }) => {
          await api('/purchases', 'POST', { supplier_id, paid: Number(paid), method,
            items: buy.map((c) => ({ product_id: c.p.id, qty: c.qty, unit: c.unit, price: c.price })) });
          buy = [];
          await render();
        }) : h('p', {}, 'Avval yetkazib beruvchi qo‘shing.')),
      card('Yetkazib beruvchilar', table(['Nomi', 'Telefon', 'Bizning qarz'],
        suppliers.map((x) => [x.name, x.phone || '—', x.debt ? h('span', { className: 'low' }, sum(x.debt)) : '—']))),
      card('Xaridlar tarixi', table(['№', 'Vaqt', 'Kimdan', 'Tarkibi', 'Summa', 'Qarz', ''], purchases.map((p) => {
        const debt = p.total - p.paid;
        const done = p.status === 'done';
        return [p.id, when(p.created), p.supplier, p.items, sum(p.total),
          done ? (debt ? h('span', { className: 'low' }, sum(debt)) : '—') : 'Bekor qilingan',
          done && [
            debt > 0 && btn("To'lash", async () => {
              const amount = prompt("Naqd to'lov summasi", String(debt));
              if (amount) { await api(`/purchases/${p.id}/payments`, 'POST', { amount: Number(amount) }); await render(); }
            }),
            btn('Bekor qilish', async () => {
              if (confirm(`№${p.id} xarid bekor qilinsinmi?`)) { await api(`/purchases/${p.id}/cancel`, 'POST', {}); await render(); }
            }),
          ]];
      }))),
    ];
  } },

  expenses: { title: () => 'Xarajatlar', perms: ['expenses.manage'], async view() {
    const rows = await api('/expenses');
    return [
      card('Yangi xarajat', form([
        select('Turkum', 'category', ['Ijara', 'Ish haqi', 'Kommunal', 'Transport', 'Soliq', 'Reklama', 'Boshqa'].map((x) => [x, x])),
        field('Summa', 'amount', { type: 'number', min: '1' }),
        field('Izoh', 'note', { required: false }),
      ], 'Saqlash', async (data) => { await api('/expenses', 'POST', data); await render(); })),
      card('Ro‘yxat', table(['Vaqt', 'Turkum', 'Summa', 'Izoh'], rows.map((r) => [when(r.created), r.category, sum(r.amount), r.note]))),
    ];
  } },

  staff: { title: () => 'Xodimlar', perms: ['users.manage'], async view() {
    const [users, { roles }] = await Promise.all([api('/users'), api('/roles')]);
    // Faqat o'z vakolati doirasidagi lavozimlarni berish mumkin.
    const grantable = roles.filter((r) => r.perms.every(can));
    const options = grantable.map((r) => [r.key, r.title]);
    const manageable = (u) => u.id !== state.user.id && grantable.some((r) => r.key === u.role);
    return [
      card('Yangi xodim', form([
        field('Login', 'username'),
        field('Parol (kamida 8 belgi)', 'password', { type: 'password', minLength: 8 }),
        select('Lavozim', 'role', options),
      ], "Qo'shish", async (data) => { await api('/users', 'POST', data); await render(); })),
      card('Xodimlar', table(['Login', 'Lavozim', 'Holat', ''], users.map((u) => {
        let role = u.role_title;
        if (manageable(u)) {
          role = h('select', { onchange: (e) => run(async () => { await api(`/users/${u.id}`, 'PUT', { role: e.target.value }); await render(); }) },
            options.map(([v, t]) => h('option', { value: v }, t)));
          role.value = u.role;
        }
        return [u.username, role, u.active ? 'Faol' : "O'chirilgan", manageable(u) && [
          btn(u.active ? "O'chirish" : 'Yoqish', async () => { await api(`/users/${u.id}/toggle`, 'POST', {}); await render(); }),
          btn('Yangi parol', async () => {
            const password = prompt(`${u.username} uchun yangi parol (kamida 8 belgi)`);
            if (password) await api(`/users/${u.id}`, 'PUT', { password });
          }),
        ]];
      }))),
    ];
  } },

  roles: { title: () => 'Lavozimlar', super: true, async view() {
    const { roles, permissions } = await api('/roles');
    const editor = (role) => h('form', { onsubmit: (e) => {
      e.preventDefault();
      const data = new FormData(e.target);
      run(async () => {
        const body = { title: data.get('title'), perms: data.getAll('perm') };
        await api(role ? `/roles/${role.key}` : '/roles', role ? 'PUT' : 'POST', body);
        await render();
      });
    } },
    field('Lavozim nomi', 'title', { value: role?.title ?? '' }),
    h('div', { className: 'checks' }, Object.entries(permissions).map(([key, title]) => h('label', {},
      h('input', { type: 'checkbox', name: 'perm', value: key, checked: role?.perms.includes(key) ?? false }), title))),
    h('button', {}, role ? 'Saqlash' : "Lavozim qo'shish"),
    role && btn("O'chirish", async () => {
      if (confirm(`"${role.title}" lavozimi o'chirilsinmi?`)) { await api(`/roles/${role.key}`, 'DELETE', {}); await render(); }
    }));
    return [card('Yangi lavozim', editor()), ...roles.map((r) => card(r.title, editor(r)))];
  } },

  settings: { title: () => 'Sozlamalar', perms: ['settings.manage'], async view() {
    return [card('Biznes', form([
      field('Nomi', 'business_name', { value: state.business_name }),
      select('Turi', 'business_type', Object.entries(TYPE_NAMES), state.business_type),
    ], 'Saqlash', async (data) => { await api('/settings', 'PUT', data); await start(); })),
    isSuper() && card('Zaxira nusxa', h('p', {}, 'Har kuni avtomatik olinadi.'), btn('Hozir zaxira olish', async () => {
      const { name } = await api('/backup', 'POST', {});
      toast(`Zaxira saqlandi: ${name}`);
    }))];
  } },

  shifts: { title: () => 'Smenalar', perms: ['sales.create', 'profit.view'], async view() {
    const { history } = await api('/shifts');
    return [card('Yopilgan smenalar', table(['Xodim', 'Ochilgan', 'Yopilgan', "Boshlang'ich", 'Kutilgan', 'Sanalgan', 'Farq'],
      history.map((x) => [x.username, when(x.opened), when(x.closed), sum(x.opening_cash), sum(x.expected_cash), sum(x.counted_cash),
        h('span', { className: x.counted_cash === x.expected_cash ? '' : 'low' }, sum(x.counted_cash - x.expected_cash))])))];
  } },

  profile: { title: () => 'Parolim', async view() {
    return [card(`${state.user.username} — ${state.user.role_title}`, form([
      field('Eski parol', 'old', { type: 'password', autocomplete: 'current-password' }),
      field('Yangi parol (kamida 8 belgi)', 'password', { type: 'password', minLength: 8, autocomplete: 'new-password' }),
    ], "O'zgartirish", async (data) => { await api('/password', 'POST', data); await render(); }))];
  } },
};

let renderId = 0;
async function render() {
  const id = ++renderId;
  const allowed = Object.entries(PAGES).filter(([, p]) => allowedPage(p));
  const current = allowed.some(([k]) => k === page) ? PAGES[page] : PAGES.dashboard;
  const content = await current.view();
  if (id !== renderId) return;
  root.replaceChildren(h('div', { className: 'layout' },
    h('nav', {}, h('h2', {}, state.business_name),
      allowed.map(([k, p]) => h('button', { className: k === page ? 'active' : '', onclick: () => { page = k; editing = null; statement = null; run(render); } }, p.title())),
      btn('Chiqish', async () => { await api('/logout', 'POST', {}); cart = []; buy = []; buyer = ''; editing = null; statement = null; returning = null; page = 'dashboard'; await start(); })),
    h('main', {}, h('h1', {}, current.title()), content.filter(Boolean))));
}

function authScreen() {
  const setup = state.needs_setup;
  root.replaceChildren(h('div', { className: 'auth' }, card(setup ? 'Tizimni birinchi sozlash' : 'Tizimga kirish', form([
    setup && field('Biznes nomi', 'business_name'),
    setup && select('Biznes turi', 'business_type', Object.entries(TYPE_NAMES)),
    field('Login', 'username', { autocomplete: 'username' }),
    field(setup ? 'Parol (kamida 8 belgi)' : 'Parol', 'password', { type: 'password', autocomplete: setup ? 'new-password' : 'current-password' }),
  ].filter(Boolean), setup ? 'Boshlash' : 'Kirish', async (data) => {
    await api(setup ? '/setup' : '/login', 'POST', data);
    await start();
  }))));
}

async function start() {
  state = await api('/status');
  if (state.user) await render();
  else authScreen();
}

run(start);
