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

function fixture(t) {
  const db = openDb(':memory:');
  t.after(() => db.close());
  importInvoices(db, treasury, [{ ref: 'FIRST', amount_due: '100' }]);
  const tx = new TransactionBuilder(new Account(payer, '1'), { fee: '100', networkPassphrase: Networks.TESTNET })
    .addOperation(deposit({ token, treasury }, payer, treasury, 10n)).setTimeout(0).build();
  const topics = [nativeToScVal('transfer', { type: 'symbol' }), address(payer), address(treasury), nativeToScVal('native')];
  const data = nativeToScVal(10n, { type: 'i128' });
  const event = new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(), contractId: new xdr.ContractId(StrKey.decodeContract(token)),
    type: xdr.ContractEventType.contract, body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({ topics, data })),
  });
  const config = { treasury, token, payer, balance: '10' };
  recordEvents(db, config, [{ type: 'contract', id: '123-0', ledger: 10, contractId: token,
    txHash: Buffer.from(tx.hash()).toString('hex'), topic: topics.map(v => v.toXdr('base64')), value: data.toXdr('base64') }]);
  return { db, config, tx: { status: 'SUCCESS', ledger: 10, envelopeXdr: tx.toEnvelope(),
    events: { contractEventsXdr: [[xdr.ContractEvent.fromXdr(event.toXdr())]] } } };
}

test('fresh replay applies saved assignments and rejects derived and raw XDR tampering', async t => {
  const { db, config, tx } = fixture(t);
  resolve(db, '123-0', 1, 'customer confirmed');
  config.snapshot = snapshot(db);
  db.prepare('INSERT INTO demo_receipt VALUES (1, ?)').run(receiptHash(config));
  await assert.rejects(verify(db, { ...config, balance: '11' }, true), /Receipt and database mismatch/);
  assert.equal((await verify(db, config, true)).inbound, 10n);
  const row = db.prepare('SELECT * FROM events').get();
  checkTransaction(tx, [row]);
  assert.throws(() => checkTransaction(tx, [{ ...row, topic_xdr: '[]' }]), /changed contract XDR/);
  db.exec("UPDATE payments SET amount='11'");
  await assert.rejects(verify(db, config, true), /payments replay mismatch/);
  db.exec("UPDATE payments SET amount='10'; UPDATE events SET value_xdr='AAAA'");
  await assert.rejects(verify(db, config, true), /snapshot mismatch/);
});

test('ledger HTTP routes, assignment, serialized demo operations and IP limit', async t => {
  const { db, config } = fixture(t);
  const calls = [];
  let active = 0;
  const app = createApp(db, config, {
    balance: async () => 10n,
    reconcile: async () => calls.push('reconcile'),
    async send(to, amount) {
      assert.equal(++active, 1);
      calls.push(amount ?? 'distribute');
      await wait(5);
      active--;
      return 'local';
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
  assert.equal((await get('state')).balance, '10');
  assert.deepEqual(await get('distributions'), []);
  assert.equal((await get('payments'))[0].status, 'UNMATCHED');
  assert.equal((await api('invoices/import', { csv: 'ref,amount_due\nSECOND,100' })).status, 200);
  assert.equal((await get('invoices')).length, 2);
  assert.equal((await api('resolve', { ref: 'FIRST', eventId: '123-0' })).status, 200);
  assert.equal((await get('payments'))[0].status, 'RESOLVED');
  await api('reconcile', {});
  const payments = await Promise.all(['underpay', 'exact', 'overpay'].map(mode => api('demo/pay', { id: 2, mode })));
  assert.ok(payments.every(r => r.ok));
  await api('demo/distribute', {});
  assert.deepEqual(calls.slice(1, 4).sort(), [100n, 120n, 40n]);
  assert.equal(calls[0], 'reconcile');
  assert.equal(calls.at(-1), 'distribute');
  for (let i = 0; i < 6; i++) assert.ok((await api('demo/pay', { id: 2 })).ok);
  assert.equal((await api('demo/pay', { id: 2 })).status, 429);
});
