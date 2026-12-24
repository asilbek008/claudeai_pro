import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { routes } from './routes.js';
import { SUPER, PERMISSIONS } from './perms.js';
import { HttpError, bad } from './util.js';

const STATIC = {
  '/': ['index.html', 'text/html'],
  '/app.js': ['app.js', 'text/javascript'],
  '/style.css': ['style.css', 'text/css'],
};

const compiled = routes.map(([method, path, roles, handler]) => ({
  method, roles, handler,
  pattern: new RegExp(`^${path.replace(/:(\w+)/g, '(?<$1>\\w+)')}$`),
}));

async function readBody(req) {
  // Faqat JSON qabul qilinadi (boshqa saytdan forma yuborishning oldini oladi).
  if (!req.headers['content-type']?.startsWith('application/json')) throw new HttpError(415, 'JSON kerak');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 100_000) throw new HttpError(413, "So'rov juda katta");
    chunks.push(chunk);
  }
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
    if (body && typeof body === 'object') return body;
  } catch { /* pastda */ }
  throw bad("JSON noto'g'ri");
}

export function createApp(db, { backupDir } = {}) {
  return createServer(async (req, res) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Content-Security-Policy', "default-src 'self'");
    const send = (status, data) => {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(JSON.stringify(data));
    };
    try {
      const path = req.url.split('?')[0];
      if (req.method === 'GET' && Object.hasOwn(STATIC, path)) {
        const [file, type] = STATIC[path];
        const content = await readFile(new URL(`../public/${file}`, import.meta.url));
        res.writeHead(200, { 'Content-Type': `${type}; charset=utf-8` });
        return res.end(content);
      }
      let params;
      const route = compiled.find((r) => r.method === req.method && (params = path.match(r.pattern)));
      if (!route) throw new HttpError(404, 'Topilmadi');

      const token = /(?:^|;\s*)sid=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1] ?? '';
      const row = db.prepare(`SELECT u.id, u.username, u.role, r.title, r.perms FROM sessions s
        JOIN users u ON u.id = s.user_id LEFT JOIN roles r ON r.key = u.role
        WHERE s.token = ? AND s.expires > ? AND u.active = 1`).get(token, Date.now());
      const isSuper = row?.role === SUPER;
      const user = row ? {
        id: row.id, username: row.username, role: row.role,
        role_title: isSuper ? 'Super admin' : row.title,
        perms: isSuper ? Object.keys(PERMISSIONS) : JSON.parse(row.perms ?? '[]'),
      } : null;
      if (route.roles) {
        if (!user) throw new HttpError(401, 'Avval tizimga kiring');
        const allowed = isSuper || !route.roles.length || route.roles.some((p) => user.perms.includes(p));
        if (!allowed) throw new HttpError(403, "Ruxsat yo'q");
      }
      const body = req.method === 'GET' ? {} : await readBody(req);
      const setSession = (value) => res.setHeader('Set-Cookie',
        `sid=${value}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${value ? 43200 : 0}`);
      send(200, route.handler({ db, backupDir, body, user, token, setSession, params: params.groups ?? {} }));
    } catch (e) {
      if (e instanceof HttpError) return send(e.status, { error: e.message });
      console.error(e);
      send(500, { error: 'Serverda xatolik' });
    }
  });
}
