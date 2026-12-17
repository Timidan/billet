import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { Account, Networks, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { importInvoices, openDb, resolve } from './ar.mjs';
import { createApp } from './index.mjs';
import { recordEvents } from './reconcile.mjs';
import { address, deposit } from './testnet.mjs';
import { checkTransaction, receiptHash, snapshot, verify } from '../scripts/verify.mjs';

const treasury = StrKey.encodeContract(Buffer.alloc(32, 4));
const token = StrKey.encodeContract(Buffer.alloc(32, 5));
const payer = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 6));

function fixture(t, mux) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  importInvoices(db, treasury, [{ ref: 'FIRST', amount_due: '100' }]);
  const tx = new TransactionBuilder(new Account(payer, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(deposit({ token, treasury }, payer, treasury, 10n)).setTimeout(0).build();
  const topics = [nativeToScVal('transfer', { type: 'symbol' }), address(payer), address(treasury), nativeToScVal('native')];
  const data = mux === undefined ? nativeToScVal(10n, { type: 'i128' }) :
    nativeToScVal({ amount: 10n, to_muxed_id: mux }, { type: { amount: ['symbol','i128'], to_muxed_id: ['symbol','u64'] } });
  const event = new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(), contractId: new xdr.ContractId(StrKey.decodeContract(token)),
    type: xdr.ContractEventType.contract, body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
  });
  const config = { treasury, token, payer, balance: '10' };
  const transfer = { type: 'contract', id: '123-0', ledger: 10, contractId: token,
    txHash: Buffer.from(tx.hash()).toString('hex'), topic: topics.map(v => v.toXdr('base64')), value: data.toXdr('base64') };
  recordEvents(db, config, [transfer]);
  return { db, config, transfer, tx: { status: 'SUCCESS', ledger: 10, envelopeXdr: tx.toEnvelope(),
    events: { contractEventsXdr: [[xdr.ContractEvent.fromXdr(event.toXdr())]] } } };
}

test('fresh replay applies saved assignments and rejects derived and raw XDR tampering', async t => {
  const { db, config, tx } = fixture(t);
  resolve(db, '123-0', 1, 'customer confirmed');
  recordEvents(db, config, [{
    type: 'contract', id: '124-0', ledger: 11, contractId: treasury, txHash: 'fixture-claim',
    topic: [nativeToScVal('claimed', { type: 'symbol' }), address(payer)].map(v => v.toXdr('base64')),
    value: nativeToScVal(4n, { type: 'i128' }).toXdr('base64'),
  }]);
  config.balance = '6';
  config.snapshot = snapshot(db);
  db.prepare('INSERT INTO demo_receipt VALUES (1, ?)').run(receiptHash(config));
  await assert.rejects(verify(db, { ...config, balance: '11' }, true), /Receipt and database mismatch/);
  const { inbound, distributed, remaining } = await verify(db, config, true);
  assert.deepEqual([inbound, distributed, remaining], [10n, 4n, 6n]);
  const row = db.prepare("SELECT * FROM events WHERE event_id = '123-0'").get();
  checkTransaction(tx, [row]);
  assert.throws(() => checkTransaction(tx, [{ ...row, topic_xdr: '[]' }]), /changed contract XDR/);
  db.exec("UPDATE payments SET amount='11'");
  await assert.rejects(verify(db, config, true), /payments replay mismatch/);
  db.exec("UPDATE payments SET amount='10'; UPDATE events SET value_xdr='AAAA'");
  await assert.rejects(verify(db, config, true), /snapshot mismatch/);
});

test('a later invoice cannot capture an earlier unmatched deposit during replay', async t => {
  const { db, config } = fixture(t, 2n);
  assert.equal(db.prepare('SELECT status FROM payments').get().status, 'UNMATCHED');
  importInvoices(db, treasury, [{ ref: 'SECOND', amount_due: '10' }], 'json', 11);
  assert.equal(db.prepare('SELECT id FROM invoices WHERE created_ledger = 11').get().id, 2);
  config.snapshot = snapshot(db);
  db.prepare('INSERT INTO demo_receipt VALUES (1, ?)').run(receiptHash(config));
  await verify(db, config, true);
  resolve(db, '123-0', 2, 'confirmed separately');
  await verify(db, config, true);
});

test('ledger HTTP routes, assignment, serialized demo operations and IP limit', async t => {
  const { db, config, transfer } = fixture(t, 2n);
  const calls = [];
  const external = [];
  let active = 0;
  let reserved = 4n;
  const app = createApp(db, config, {
    balance: async () => 10n,
    config: async () => ({ version: 2, split: [[payer, 10000]], totalUnclaimed: reserved }),
    latestLedger: async () => 12,
    reconcile: async () => recordEvents(db, config, external),
    async send(to, amount) {
      assert.equal(++active, 1);
      calls.push(amount ?? 'distribute');
      await wait(5);
      active--;
      return { synced: true };
    },
  });
  await new Promise(done => app.listen(0, '127.0.0.1', done));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.address().port;
  const api = (route, data) => fetch(base + '/api/' + route, data && {
    method: 'POST', body: JSON.stringify(data), headers: { 'content-type': 'application/json' },
  });
  const get = async path => (await api(path)).json();
  assert.match(await (await fetch(base)).text(), /Billet/);
  const state = await get('state');
  assert.equal(state.balance, '10');
  assert.deepEqual([state.totalUnclaimed, state.available], ['4', '6']);
  assert.equal(state.version, 2);
  assert.deepEqual(state.split, [[payer, 10000]]);
  assert.deepEqual(await get('distributions'), []);
  db.prepare("INSERT INTO events VALUES ('124-0', 'claim-tx', 0, 11, ?, '[]', '')").run(treasury);
  db.prepare("INSERT INTO claims VALUES ('124-0', ?, '4')").run(payer);
  const [claim] = await get('distributions');
  assert.deepEqual([claim.kind, claim.total, JSON.parse(claim.legs_json)], ['claim', '4', [[payer, '4']]]);
  assert.equal((await get('payments'))[0].status, 'UNMATCHED');
  assert.equal((await api('invoices/import', { csv: 'ref,amount_due\nSECOND,100' })).status, 200);
  assert.equal((await get('invoices'))[1].created_ledger, 13);
  assert.equal((await api('resolve', { ref: 'FIRST', eventId: '123-0' })).status, 200);
  assert.equal((await get('payments'))[0].status, 'RESOLVED');
  await api('reconcile', {});
  // The payer sent 10 externally after the last refresh. Each quote must use the remaining 90.
  external.push({ ...transfer, id: '125-0', txHash: 'external', ledger: 13 });
  const stale = await api('demo/pay', { id: 2, mode: 'underpay', expectedPaid: '0' });
  assert.match((await stale.json()).error, /Payment history changed/);
  assert.equal(calls.length, 0);
  const payments = await Promise.all(['underpay', 'exact', 'overpay'].map(mode =>
    api('demo/pay', { id: 2, mode, expectedPaid: '10' })));
  assert.ok(payments.every(r => r.ok));
  await api('demo/distribute', {});
  assert.deepEqual(calls.slice(0, 3).sort((a, b) => Number(a - b)), [36n, 90n, 108n]);
  assert.equal(calls.at(-1), 'distribute');
  reserved = 10n;
  assert.equal((await api('demo/distribute', {})).status, 400);
  assert.equal(calls.filter(c => c === 'distribute').length, 1);
  for (let i = 0; i < 4; i++) assert.ok((await api('demo/pay', { id: 2, expectedPaid: '10' })).ok);
  assert.equal((await api('demo/pay', { id: 2 })).status, 429);
});
