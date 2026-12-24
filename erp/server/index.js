import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { backup } from './backup.js';
import { openDb } from './db.js';
import { createApp } from './app.js';

const dbPath = process.env.ERP_DB ?? fileURLToPath(new URL('../data/erp.db', import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';

const backupDir = process.env.ERP_BACKUP_DIR ?? join(dirname(dbPath), 'backups');
const db = openDb(dbPath);

// Kuniga bitta avtomatik zaxira: ishga tushganda va har soatda tekshiriladi.
const autoBackup = () => {
  try { backup(db, backupDir); } catch (e) { console.error('Zaxira olinmadi:', e.message); }
};
autoBackup();
setInterval(autoBackup, 3600 * 1000).unref();

createApp(db, { backupDir }).listen(port, host, () => console.log(`ERP ishga tushdi: http://${host}:${port}`));
