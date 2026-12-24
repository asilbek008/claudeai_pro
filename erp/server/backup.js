import { mkdirSync, readdirSync, rmSync, existsSync, renameSync } from 'node:fs';
import { join } from 'node:path';

const NAME = /^erp-\d{4}-\d{2}-\d{2}(-\d{6})?\.db$/;

/** Bazaning to'liq nusxasini oladi va eng yangi `keep` tasini qoldiradi. */
export function backup(db, dir, { manual = false, keep = 30, now = new Date() } = {}) {
  mkdirSync(dir, { recursive: true });
  const iso = now.toISOString();
  const name = `erp-${iso.slice(0, 10)}${manual ? `-${iso.slice(11, 19).replaceAll(':', '')}` : ''}.db`;
  const path = join(dir, name);
  if (!existsSync(path)) {
    // Avval vaqtinchalik faylga yoziladi, yarim yozilgan nusxa zaxira deb hisoblanmaydi.
    const tmp = `${path}.tmp`;
    rmSync(tmp, { force: true });
    db.prepare('VACUUM INTO ?').run(tmp);
    renameSync(tmp, path);
  }
  const all = readdirSync(dir).filter((f) => NAME.test(f)).sort();
  for (const old of all.slice(0, Math.max(0, all.length - keep))) rmSync(join(dir, old));
  return name;
}
