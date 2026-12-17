import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { parse } from 'csv-parse/sync';
import { encodeMuxedContractAddress } from '@stellar/stellar-sdk';

export function openDb(path, readOnly = false) {
  const db = new DatabaseSync(path, { readOnly });
  if (readOnly) return db;
  const columns = db.prepare('PRAGMA table_info(invoices)').all();
  if (columns.length && !columns.some(c => c.name === 'created_ledger')) {
    db.exec(`BEGIN IMMEDIATE;
      ALTER TABLE invoices ADD COLUMN created_ledger INTEGER NOT NULL DEFAULT 0;
      DROP VIEW IF EXISTS invoice_status;
      COMMIT;`);
  }
  db.exec(readFileSync(new URL('./schema.sql', import.meta.url), 'utf8'));
  return db;
}

export function immediate(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function importInvoices(db, treasury, input, format = 'json', createdLedger = 0) {
  const rows = format === 'csv'
    ? parse(input, { columns: true, skip_empty_lines: true, bom: true })
    : typeof input === 'string' ? JSON.parse(input) : input;
  if (!Array.isArray(rows)) throw new TypeError('Expected invoice rows');
  return immediate(db, () => {
    const next = db.prepare('SELECT COALESCE(MAX(id), 0) + 1 AS id FROM invoices');
    next.setReadBigInts(true);
    let { id } = next.get();
    const insert = db.prepare(`INSERT INTO invoices (id, ref, customer, amount_due, w_address, created_at, created_ledger)
      VALUES (?, ?, ?, ?, ?, unixepoch(), ?)`);
    for (const { ref, customer, amount_due: due } of rows) {
      if (typeof ref !== 'string' || !ref.trim() || typeof due !== 'string' ||
          !/^[1-9]\d*$/.test(due) || BigInt(due) >= (1n << 127n)) {
        throw new TypeError('Expected a reference and a positive decimal i128 stroop string');
      }
      const address = encodeMuxedContractAddress(treasury, id.toString());
      insert.run(id++, ref.trim(), customer ?? null, due, address, createdLedger);
    }
    return rows.length;
  });
}

export function resolve(db, eventId, invoiceId, note) {
  return immediate(db, () => {
    const result = db.prepare(`UPDATE payments SET invoice_id = ?, status = 'RESOLVED', resolved_note = ?
      WHERE event_id = ? AND status = 'UNMATCHED'`).run(invoiceId, note, eventId);
    if (!result.changes) throw new Error('Expected an unmatched payment');
    db.prepare('INSERT INTO resolutions VALUES (?, ?, ?)').run(eventId, invoiceId, note);
  });
}
