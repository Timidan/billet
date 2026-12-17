import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';
import { Address, StrKey, encodeMuxedContractAddress, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { importInvoices, openDb, resolve } from './ar.mjs';
import { reconcile } from './reconcile.mjs';

const treasury = StrKey.encodeContract(Buffer.alloc(32, 1));
const token = StrKey.encodeContract(Buffer.alloc(32, 2));
const payer = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 3));
const addr = a => new Address(a).toScVal();
const sym = s => nativeToScVal(s, { type: 'symbol' });
const i128 = n => nativeToScVal(n, { type: 'i128' });
const vec = items => xdr.ScVal.scvVec(items);
const xdr64 = v => v.toXdr('base64');

function event(n, contractId, topic, value, index = 0) {
  return { type: 'contract', contractId, ledger: 100, txHash: 'fixture-' + n,
    id: n + '-' + String(index).padStart(10, '0'), topic: topic.map(xdr64), value: xdr64(value) };
}

function transfer(n, amount, mux, from = payer, to = treasury) {
  const value = mux == null ? i128(amount) : nativeToScVal({ amount, to_muxed_id: mux }, {
    type: { amount: ['symbol', 'i128'], to_muxed_id: ['symbol', 'u64'] },
  });
  return event(n, token, [sym('transfer'), addr(from), addr(to), nativeToScVal('native')], value);
}

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'billet-'));
  const path = join(dir, 'ar.sqlite');
  const db = openDb(path);
  const pages = new Map();
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    const { id, method, params } = JSON.parse(body);
    const result = { oldestLedger: 90, latestLedger: 110 };
    if (method === 'getEvents') {
      const key = params.pagination?.cursor ?? params.startLedger;
      Object.assign(result, pages.get(key) ?? { events: [], cursor: params.pagination?.cursor ?? 'empty' });
    }
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ jsonrpc: '2.0', id, ...(result.error ? { error: result.error } : { result }) }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => {
    server.close();
    db.close();
    rmSync(dir, { recursive: true });
  });
  const url = 'http://127.0.0.1:' + server.address().port;
  const config = { url, treasury, token, startLedger: 100 };
  const run = (...flags) => promisify(execFile)(process.execPath, ['--experimental-sqlite', 'server/reconcile.mjs', ...flags], {
    env: { ...process.env, BILLET_DB: path, RPC_URL: url, TREASURY: treasury, TOKEN: token, START_LEDGER: '100' },
  });
  return { db, pages, run, config };
}

test('1,000 invoices from CSV and JSON, muxed payments, resolution and distribution', async t => {
  const { db, pages, config } = await fixture(t);
  const due = 9007199254740993n;
  const rows = Array.from({ length: 1000 }, (_, i) => ({ ref: 'INV-' + i, amount_due: String(due) }));
  const csv = 'ref,amount_due\n' + rows.slice(0, 500).map(r => r.ref + ',' + r.amount_due).join('\n');
  assert.equal(importInvoices(db, treasury, csv, 'csv'), 500);
  assert.equal(importInvoices(db, treasury, JSON.stringify(rows.slice(500))), 500);
  const invoices = db.prepare('SELECT * FROM invoice_status ORDER BY id').all();
  assert.equal(invoices.length, 1000);
  for (const { id, w_address, status } of invoices) {
    assert.equal(w_address, encodeMuxedContractAddress(treasury, String(id)));
    assert.equal(status, 'OPEN');
  }
  const plain = transfer(6, due, null);
  const unknown = transfer(7, due, 18446744073709551615n);
  const outbound = transfer(8, due, null, treasury, payer);
  const distributed = event(8, treasury, [sym('distributed'), nativeToScVal(1, { type: 'u32' })],
    vec([i128(due), vec([vec([addr(payer), i128(due)])])]), 1);
  const wrongTopics = transfer(9, due, 1n);
  wrongTopics.topic.pop();
  pages.set(100, { cursor: 'first', events: [
    transfer(1, due, 1n), transfer(2, due, 2n), transfer(3, due, 3n),
    transfer(4, due - 1n, 4n), transfer(5, due + 1n, 5n), plain, unknown, outbound, distributed, wrongTopics,
    transfer(11, 0n, 6n), transfer(12, 0n, null),
  ] });
  await reconcile(db, config);
  const statuses = () => db.prepare('SELECT status FROM invoice_status WHERE id <= 7 ORDER BY id').all().map(r => r.status);
  assert.deepEqual(statuses(), ['PAID', 'PAID', 'PAID', 'PARTIAL', 'OVERPAID', 'OPEN', 'OPEN']);
  assert.equal(db.prepare('SELECT count(*) n FROM payments').get().n, 7);
  assert.deepEqual(db.prepare("SELECT mux_id FROM payments WHERE status='UNMATCHED' ORDER BY event_id").all()
    .map(r => r.mux_id), [null, '18446744073709551615']);
  assert.deepEqual({ ...db.prepare('SELECT * FROM distributions').get() }, {
    event_id: distributed.id, version: 1, total: String(due), legs_json: JSON.stringify([[payer, String(due)]]),
  });

  // pay() produces only the SAC transfer, just like the direct deposit.
  pages.set('first', { cursor: 'second', events: [transfer(10, 1n, 4n)] });
  await reconcile(db, config);
  resolve(db, plain.id, 6, 'plain deposit');
  resolve(db, unknown.id, 7, 'customer confirmed');
  assert.equal(db.prepare("SELECT count(*) n FROM payments WHERE status='RESOLVED'").get().n, 2);
  assert.deepEqual(statuses(), ['PAID', 'PAID', 'PAID', 'PAID', 'OVERPAID', 'PAID', 'PAID']);
});

test('WAL crash before cursor commit, restart and overlapping page replay', async t => {
  const { db, pages, run } = await fixture(t);
  assert.equal(db.prepare('PRAGMA journal_mode').get().journal_mode, 'wal');
  importInvoices(db, treasury, [{ ref: 'A', amount_due: '10' }]);
  const first = transfer(1, 4n, 1n);
  pages.set(100, { events: [], cursor: 'quiet' });
  await run();
  assert.equal(db.prepare('SELECT paging_token FROM cursor').get().paging_token, 'quiet');
  pages.set('quiet', { events: [first], cursor: 'one' });
  await run();
  pages.set('one', { events: [first, transfer(2, 6n, 1n)], cursor: 'two' });
  db.exec("INSERT INTO pending_payments SELECT w_address, 'fixture-2', 120 FROM invoices");
  const state = () => ({ ...db.prepare(`SELECT paging_token, paid,
    (SELECT count(*) FROM pending_payments) AS pending,
    (SELECT count(*) FROM events) AS events, (SELECT count(*) FROM payments) AS payments
    FROM cursor, invoice_status`).get() });
  await assert.rejects(run('--crash-after-events'), { code: 2 });
  assert.deepEqual(state(), { paging_token: 'one', paid: '4', events: 1, payments: 1, pending: 1 });
  await run();
  await run();
  assert.deepEqual(state(), { paging_token: 'two', paid: '10', events: 2, payments: 2, pending: 0 });
});

test('retention gap from getEvents exits 3 without advancing', async t => {
  const { db, pages, run } = await fixture(t);
  pages.set(100, { oldestLedger: 104, events: [], cursor: 'lost' });
  await assert.rejects(run(), { code: 3, stderr: /GAP: ledgers 100\.\.103 unrecoverable from this RPC/ });
  assert.equal(db.prepare('SELECT paging_token FROM cursor').get().paging_token, null);
  db.exec("UPDATE cursor SET paging_token = 'old'");
  pages.set('old', { error: { message: 'Cursor expired outside retention window' } });
  await assert.rejects(run(), { code: 3, stderr: /GAP: saved cursor/ });
  assert.equal(db.prepare('SELECT paging_token FROM cursor').get().paging_token, 'old');
});
