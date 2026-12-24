import { fileURLToPath } from 'node:url';
import { openDb } from './db.js';
import { createApp } from './app.js';

const dbPath = process.env.ERP_DB ?? fileURLToPath(new URL('../data/erp.db', import.meta.url));
const port = Number(process.env.PORT ?? 3000);
const host = process.env.HOST ?? '127.0.0.1';

createApp(openDb(dbPath)).listen(port, host, () => console.log(`ERP ishga tushdi: http://${host}:${port}`));
