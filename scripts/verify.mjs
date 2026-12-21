import { isMain } from '../server/main.mjs';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { encodeMuxedContractAddress, StrKey, TransactionBuilder, Networks, xdr } from '@stellar/stellar-sdk';
import { openDb, resolve } from '../server/ar.mjs';
import { recordEvents } from '../server/reconcile.mjs';
import { balance, explorer, options, receipts, server } from '../server/testnet.mjs';

export function receiptHash(config) {
  return createHash('sha256').update(JSON.stringify(config)).digest('hex');
}

// Bind the original proof to the receipt while allowing later dashboard appends.
export function snapshot(db, baseline) {
  const result = {};
  for (const table of ['invoices', 'events', 'resolutions']) {
    const rows = db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid LIMIT ?').all(baseline?.[table]?.count ?? -1);
    // Keep the original receipt bytes for invoices issued before reconciliation.
    if (table === 'invoices') for (const row of rows) if (row.created_ledger === 0) delete row.created_ledger;
    result[table] = { count: rows.length, sha256: createHash('sha256').update(JSON.stringify(rows)).digest('hex') };
  }
  return result;
}

function rawEvent(row) {
  return { type: 'contract', id: row.event_id, txHash: row.tx_hash, ledger: row.ledger,
    contractId: row.contract, topic: JSON.parse(row.topic_xdr), value: row.value_xdr };
}

export function checkTransaction(tx, rows) {
  assert.equal(tx.status, 'SUCCESS', 'Transaction unavailable or unsuccessful ' + rows[0].tx_hash);
  const hash = TransactionBuilder.fromXDR(tx.envelopeXdr.toXdr('base64'), Networks.TESTNET).hash();
  assert.equal(Buffer.from(hash).toString('hex'), rows[0].tx_hash, 'Transaction hash mismatch');
  let events = tx.events.contractEventsXdr.flat();
  if (!events.length) events = tx.resultMetaXdr.value.operations.flatMap(op => op.events ?? []);
  if (!events.length) events = (tx.diagnosticEventsXdr ?? []).filter(e => e.inSuccessfulContractCall).map(e => e.event);
  const candidates = events.filter(e => e.type.value === xdr.ContractEventType.contract.value && e.contractId);
  for (const row of rows) {
    assert.equal(tx.ledger, row.ledger, 'Wrong ledger');
    const i = candidates.findIndex(e => StrKey.encodeContract(e.contractId.value) === row.contract &&
      e.body.v0.data.toXdr('base64') === row.value_xdr &&
      JSON.stringify(e.body.v0.topics.map(t => t.toXdr('base64'))) === row.topic_xdr);
    assert.ok(i >= 0, 'Missing or changed contract XDR ' + row.event_id);
    candidates.splice(i, 1);
  }
}

export async function verify(db, config, offline = false) {
  assert.equal(db.prepare('SELECT sha256 FROM demo_receipt WHERE id = 1').get()?.sha256,
    receiptHash(config), 'Receipt and database mismatch');
  assert.ok(config.snapshot?.events.count > 0, 'Missing receipt snapshot');
  assert.deepEqual(snapshot(db, config.snapshot), config.snapshot, 'Receipt snapshot mismatch');
  const rows = db.prepare('SELECT * FROM events ORDER BY event_id').all();
  const fresh = openDb(':memory:');
  try {
    // Replay pre-claim ledgers without migrating the original read-only database.
    if (!db.prepare("SELECT 1 FROM pragma_table_info('invoices') WHERE name='created_ledger'").get()) {
      const { sql } = fresh.prepare("SELECT sql FROM sqlite_schema WHERE name='invoice_status'").get();
      db.exec(sql.replace('CREATE VIEW', 'CREATE TEMP VIEW IF NOT EXISTS'));
      db.exec('CREATE TEMP TABLE IF NOT EXISTS claims(event_id TEXT, payee TEXT, amount TEXT)');
    }
    const add = fresh.prepare('INSERT INTO invoices VALUES (?, ?, ?, ?, ?, ?, ?)');
    for (const r of db.prepare('SELECT * FROM invoices').all()) {
      assert.equal(r.w_address, encodeMuxedContractAddress(config.treasury, String(r.id)));
      add.run(r.id, r.ref, r.customer, r.amount_due, r.w_address, r.created_at, r.created_ledger ?? 0);
    }
    recordEvents(fresh, config, rows.map(rawEvent));
    for (const r of db.prepare('SELECT * FROM resolutions').all()) {
      resolve(fresh, r.event_id, r.invoice_id, r.note);
    }
    for (const table of ['events', 'payments', 'distributions', 'claims', 'invoice_status']) {
      const columns = table === 'invoice_status' ? 'id, paid, status' : '*';
      const sql = 'SELECT ' + columns + ' FROM ' + table + ' ORDER BY 1';
      assert.deepEqual(fresh.prepare(sql).all(), db.prepare(sql).all(), table + ' replay mismatch');
    }
  } finally {
    fresh.close();
  }
  const groups = Map.groupBy(rows, row => row.tx_hash);
  if (!offline) {
    for (const [hash, events] of groups) checkTransaction(await server.getTransaction(hash), events);
  }
  // Replay every row, but compare a saved closing balance only to its original snapshot.
  const balanceEvents = offline ? config.snapshot.events.count : rows.length;
  const sum = sql => db.prepare(`SELECT amount FROM (${sql}) WHERE event_id IN
    (SELECT event_id FROM events ORDER BY rowid LIMIT ?)`).all(balanceEvents)
    .reduce((n, row) => n + BigInt(row.amount), 0n);
  const inbound = sum('SELECT event_id, amount FROM payments');
  const distributed = sum('SELECT event_id, total AS amount FROM distributions UNION ALL SELECT event_id, amount FROM claims');
  const remaining = offline ? BigInt(config.balance) : await balance(config);
  assert.equal(remaining + distributed, inbound, 'Treasury conservation mismatch');
  return { events: rows.length, transactions: groups.size, balanceEvents, inbound, distributed, remaining };
}

if (isMain(import.meta.url)) {
  const args = options();
  const config = receipts(args.file);
  const db = openDb(args.db, true);
  try {
    db.exec('BEGIN');
    const result = await verify(db, config, args.offline);
    console.log('Replay matched payments, distributions, claims and invoices for', result.events, 'events.');
    console.log(args.offline ? 'Offline · RPC checks skipped · receipt totals through event ' + result.balanceEvents :
      'Matched contract XDR for ' + result.transactions + ' Testnet transactions.');
    console.log('Stroops received', result.inbound.toString(), 'distributed', result.distributed.toString(),
      'remaining', result.remaining.toString());
    if (result.balanceEvents < result.events) console.log(result.events - result.balanceEvents,
      'later events replayed locally only. Run without --offline to verify the current balance.');
    for (const row of db.prepare(`SELECT p.status, p.from_addr, p.amount, p.mux_id, i.ref, e.tx_hash
      FROM payments p JOIN events e USING(event_id) LEFT JOIN invoices i ON i.id = p.invoice_id
      ORDER BY p.event_id`).all()) {
      console.log(row.status, row.amount, 'stroops from', row.from_addr, 'ID', row.mux_id ?? 'none',
        'invoice', row.ref ?? 'unassigned', explorer(row.tx_hash));
    }
    for (const row of db.prepare('SELECT payee, amount, tx_hash FROM claims JOIN events USING(event_id)').all()) {
      console.log('CLAIMED', row.amount, 'stroops by', row.payee, explorer(row.tx_hash));
    }
  } finally {
    db.close();
  }
}
