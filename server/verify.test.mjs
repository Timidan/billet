import test from 'node:test';
import assert from 'node:assert/strict';
import { setTimeout as wait } from 'node:timers/promises';
import { Account, Asset, Keypair, Networks, StrKey, TransactionBuilder, nativeToScVal, xdr } from '@stellar/stellar-sdk';
import { importInvoices, openDb, resolve } from './ar.mjs';
import { createApp } from './index.mjs';
import { recordEvents } from './reconcile.mjs';
import { address, deposit, server } from './testnet.mjs';
import { walletCheckout } from './wallet.mjs';
import { checkTransaction, receiptHash, snapshot, verify } from '../scripts/verify.mjs';
import { replay } from '../scripts/preview.mjs';
import { statements } from './statements.mjs';
import { assetLabel } from '../web/common.js';
import { partnerStatement } from '../web/commission.js';

test('the qualifying sale raises earlier commissions and a full refund reverses the increase', () => {
  const terms = {target:1000n, base:1000n, bonus:2000n, paid:99n};
  const sales = [990n, 10n].map(amount => ({amount, status:'approved'}));
  const hit = partnerStatement(sales, terms);
  assert.equal(hit.increase, 99n);
  assert.equal(hit.due, 101n);
  assert.equal(hit.rows[1].commission, 101n);
  sales[1].status = 'refunded';
  const corrected = partnerStatement(sales, {...terms, paid:200n});
  assert.equal(corrected.due, -101n);
  assert.equal(corrected.reserve, 91n);
});

test('a matching ticker alone cannot identify Circle USDC on Stellar Testnet', () => {
  const asset = { symbol:'USDC', networkPassphrase:Networks.TESTNET };
  const issuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
  assert.match(assetLabel({ ...asset, assetIssuer:issuer }), /usdc\.svg/);
  assert.doesNotMatch(assetLabel({ ...asset, assetIssuer:payer }), /usdc\.svg/);
});

test('a claim settles its original allocation without counting the payout twice', async t => {
  const { db, receipt } = await replay();
  t.after(() => db.close());
  const [batch] = statements(db, receipt);
  assert.equal(batch.balanced, true);
  assert.deepEqual([batch.received, batch.paid, batch.reserved, batch.claimed, batch.outstanding],
    ['5200000003', '4160000003', '1040000000', '1040000000', '0']);
  assert.equal(batch.payouts.find(p => p.payee === receipt.payeeB).claim_hash,
    receipt.transactions.find(tx => tx.step === 'Claim former share').txHash);
  assert.deepEqual(batch.payments.slice(-2).map(p => p.status), ['RESOLVED', 'UNMATCHED']);
});

const treasury = StrKey.encodeContract(Buffer.alloc(32, 4));
const token = StrKey.encodeContract(Buffer.alloc(32, 5));
const payer = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 6));

test('only the reviewed invoice signed by its payer is broadcast', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  importInvoices(db, treasury, [{ref:'WALLET', amount_due:'100'}]);
  const bill = db.prepare('SELECT * FROM invoice_status').get();
  const key = Keypair.random(), network = Networks.TESTNET;
  const intent = { destination:bill.w_address, payer:key.publicKey(), expectedPaid:bill.paid };
  const checkout = walletCheckout(db, {network, token, treasury}, () => bill);
  t.mock.method(server, 'getAccount', async id => new Account(id, '1'));
  t.mock.method(server, 'prepareTransaction', async tx => tx);
  const sent = t.mock.method(server, 'sendTransaction', async tx => ({
    status:'SUCCESS', txHash:Buffer.from(tx.hash()).toString('hex'),
  }));
  const offer = await checkout('/api/wallet/prepare', intent);
  const submit = signer => {
    const tx = TransactionBuilder.fromXDR(offer.xdr, network);
    tx.sign(signer);
    return checkout('/api/wallet/submit', {...intent, signedXdr:tx.toXDR()});
  };
  await assert.rejects(submit(Keypair.random()), /signature/);
  assert.equal(sent.mock.callCount(), 0);
  assert.deepEqual(await submit(key), {hash:offer.hash});
  assert.equal(sent.mock.callCount(), 1);
});

test('a wallet without a trustline signs only the demo asset setup and leaves the invoice unpaid', async t => {
  const db = openDb(':memory:');
  t.after(() => db.close());
  importInvoices(db, treasury, [{ref:'SETUP', amount_due:'100'}]);
  const bill = db.prepare('SELECT * FROM invoice_status').get();
  const key = Keypair.random(), network = Networks.TESTNET;
  const asset = new Asset('USDC', payer);
  const config = {network, treasury, issuer:asset.issuer, symbol:asset.code, token:asset.contractId(network),
    transactions:[{step:'Issue USDC'}]};
  const intent = {destination:bill.w_address, payer:key.publicKey(), expectedPaid:bill.paid, wallet:true};
  const checkout = walletCheckout(db, config, () => bill, assert.fail);
  t.mock.method(server, 'getLedgerEntries', async () => ({entries:[{val:{type:'account'}}]}));
  t.mock.method(server, 'getAccount', async id => new Account(id, '1'));
  t.mock.method(server, 'prepareTransaction', assert.fail);
  const sent = t.mock.method(server, 'sendTransaction', async tx => ({
    status:'SUCCESS', txHash:Buffer.from(tx.hash()).toString('hex'),
  }));
  const offer = await checkout('/api/wallet/prepare', intent);
  assert.equal(offer.setup, 'trust');
  assert.ok(offer.expiry > Date.now() / 1000 + 120);
  const tx = TransactionBuilder.fromXDR(offer.xdr, network);
  assert.deepEqual(tx.operations.map(op => [op.type, op.line.code, op.line.issuer]),
    [['changeTrust', config.symbol, config.issuer]]);
  tx.sign(key);
  const result = await checkout('/api/wallet/submit', {...intent, signedXdr:tx.toXDR()});
  assert.equal(result.hash, offer.hash);
  assert.equal(sent.mock.callCount(), 1);
  assert.equal(db.prepare('SELECT 1 FROM pending_payments').get(), undefined);
});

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
  const { db, config, tx, transfer } = fixture(t);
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
  recordEvents(db, config, [{ ...transfer, id: '125-0', ledger: 12, txHash: 'later-deposit' }]);
  const later = await verify(db, config, true);
  assert.deepEqual([later.events, later.balanceEvents, later.remaining], [3, 2, 6n]);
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
