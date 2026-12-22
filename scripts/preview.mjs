import { readFileSync } from 'node:fs';
import { openDb, resolve } from '../server/ar.mjs';
import { recordEvents } from '../server/reconcile.mjs';
import { createApp } from '../server/index.mjs';
import { isMain } from '../server/main.mjs';
import { demoInvoices } from './demo.mjs';
import { receiptHash, verify } from './verify.mjs';

export async function replay() {
  const { receipt, created, events, resolutions } = JSON.parse(
    readFileSync(new URL('./testnet-example.json', import.meta.url), 'utf8'));
  const db = openDb(':memory:');
  demoInvoices(db, receipt.treasury);
  db.prepare('UPDATE invoices SET created_at = ?').run(created);
  recordEvents(db, receipt, events);
  for (const r of resolutions) resolve(db, r.event_id, r.invoice_id, r.note);
  db.prepare('INSERT INTO demo_receipt VALUES (1, ?)').run(receiptHash(receipt));
  await verify(db, receipt, true);
  db.exec('PRAGMA query_only = ON');
  return { db, receipt };
}

export async function start(port) {
  const { db, receipt } = await replay();
  const app = createApp(db, receipt, {
    readOnly: true,
    config: () => ({ version: 2, split: receipt.split, totalUnclaimed: 0n }),
    balance: () => BigInt(receipt.balance),
  });
  await new Promise((done, fail) => app.once('error', fail).listen(port, '127.0.0.1', done));
  return { app, root:'http://127.0.0.1:' + app.address().port };
}

if (isMain(import.meta.url)) console.log('Billet · ' + (await start(Number(process.env.PORT || 3000))).root);
