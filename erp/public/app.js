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
  el.append(...children.flat().filter((c) => c != null && c !== false));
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
    const total = cart.reduce((s, c) => s + Math.round(c.price * c.qty), 0);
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
      sells && card('Savatga qo‘shish', products.length ? form([
        select('Nomi', 'id', products.map((p) => [p.id, `${p.name} — ${sum(p.price)}${p.kind === 'goods' ? ` (${p.stock} ${p.unit})` : ''}`])),
        field('Miqdor', 'qty', { type: 'number', step: '0.001', min: '0.001', value: '1' }),
      ], "Qo'shish", async ({ id, qty }) => {
        const p = products.find((x) => x.id === Number(id));
        cart.push({ product_id: p.id, name: p.name, price: p.price, qty: Number(qty) });
        await render();
      }) : h('p', {}, `Avval "${words()[0]}" bo'limida qo'shing.`)),
      cart.length > 0 && card(`Savat — ${sum(total)}`,
        table(['Nomi', 'Miqdor', 'Summa', ''], cart.map((c, i) => [c.name, c.qty, sum(c.price * c.qty),
          btn('✕', async () => { cart.splice(i, 1); await render(); })])),
        form([
          select('Mijoz', 'customer_id', [['', '— tanlanmagan —'], ...customers.map((c) => [c.id, c.name])]),
          field("To'langan summa", 'paid', { type: 'number', min: '0', max: String(total), value: String(total) }),
          select("To'lov turi", 'method', METHOD_OPTIONS),
        ], 'Rasmiylashtirish', async ({ customer_id, paid, method }) => {
          await api('/sales', 'POST', { customer_id, method, paid: Number(paid), items: cart.map(({ product_id, qty }) => ({ product_id, qty })) });
          cart = [];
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
    return [
      can('products.manage') && card("Yangi qo'shish", form([
        field('Nomi', 'name'),
        select('Turi', 'kind', [['goods', 'Tovar (omborda)'], ['service', 'Xizmat']], state.business_type === 'service' || state.business_type === 'education' ? 'service' : 'goods'),
        field('Birlik', 'unit', { value: 'dona' }),
        field('Sotuv narxi', 'price', { type: 'number', min: '0' }),
        field('Tannarx', 'cost', { type: 'number', min: '0', value: '0' }),
        field('Minimal qoldiq', 'min_stock', { type: 'number', min: '0', step: '0.001', value: '0' }),
      ], 'Saqlash', async (data) => { await api('/products', 'POST', data); await render(); })),
      card('Ro‘yxat', table(['Nomi', 'Narx', 'Qoldiq', ''], products.map((p) => [p.name, sum(p.price),
        p.kind === 'service' ? 'Xizmat' : h('span', { className: p.stock <= p.min_stock ? 'low' : '' }, `${p.stock} ${p.unit}`),
        [
          can('stock.manage') && p.kind === 'goods' && btn('Kirim / chiqim', async () => {
            const qty = prompt("Miqdor (chiqim uchun manfiy son)");
            if (qty) { await api(`/products/${p.id}/stock`, 'POST', { qty: Number(qty.replace(',', '.')) }); await render(); }
          }),
          can('products.manage') && [
            btn('Narx', async () => {
              const price = prompt('Yangi narx', String(p.price));
              if (price) { await api(`/products/${p.id}`, 'PUT', { ...p, price: Number(price) }); await render(); }
            }),
            btn("O'chirish", async () => {
              if (confirm(`"${p.name}" ro'yxatdan olinsinmi?`)) { await api(`/products/${p.id}`, 'DELETE', {}); await render(); }
            }),
          ],
        ]]))),
    ];
  } },

  customers: { title: () => words()[1], perms: ['sales.create', 'customers.manage'], async view() {
    const customers = await api('/customers');
    return [
      can('customers.manage') && card("Yangi qo'shish", form([field('Ism', 'name'), field('Telefon', 'phone', { required: false, type: 'tel' })],
        'Saqlash', async (data) => { await api('/customers', 'POST', data); await render(); })),
      card('Ro‘yxat', table(['Ism', 'Telefon', 'Qarz'], customers.map((c) => [c.name, c.phone || '—', c.debt ? h('span', { className: 'low' }, sum(c.debt)) : '—']))),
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
      allowed.map(([k, p]) => h('button', { className: k === page ? 'active' : '', onclick: () => { page = k; run(render); } }, p.title())),
      btn('Chiqish', async () => { await api('/logout', 'POST', {}); cart = []; returning = null; page = 'dashboard'; await start(); })),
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
