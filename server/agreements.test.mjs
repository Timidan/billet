import assert from 'node:assert/strict';
import test from 'node:test';
import { readAgreements, replayAgreements } from './agreements.mjs';
import { UnsureError, agreementId, approve, approved, confirm, namesSigned, passphrase, readAgreement, sdk, server, signNames } from '../web/chain.js';

test('recorded agreements follow the money rule and a changed amount is caught', () => {
  const proof = readAgreements();
  const last = Object.fromEntries(replayAgreements(proof).deals.map(d => [d.name, d.steps.at(-1).status]));
  const usdc = s => [s.sales, s.seller_total, s.held, s.partner_total].map(n => Number(n) / 1e7);
  assert.deepEqual(usdc(last.bonus), [1000, 800, 0, 200]);
  assert.deepEqual(usdc(last.missed), [990, 891, 0, 99]);
  assert.equal(last.refund.partner_total, 2_200_000_000n);
  assert.equal(last.waiting.partner_owed, 0n);

  const changed = structuredClone(proof);
  changed.deals[0].steps[1].amount = '110000000';
  assert.throws(() => replayAgreements(changed), /Invalid approval/);

  // True terms beside the list must not hide false ones in it.
  const { partner, levels, deadline, steps } = proof.deals[1], hidden = { ...proof.deals[1], partner:proof.seller, steps:[steps[1]] };
  assert.throws(() => replayAgreements({ ...proof, partner, levels, deadline, deals:[hidden] }), /Not at the address/);
  const claim = changed.deals.find(d => d.name === 'waiting');
  claim.steps.at(-1).events.pop();
  assert.throws(() => replayAgreements({ ...proof, deals:[claim] }), /No contract status/);
});

test('an agreement the factory didn’t create with Billet’s code is refused', async t => {
  const proof = readAgreements(), { wasmHash, deals:[deal, other] } = proof;
  // The same code and storage at whichever address is asked for.
  const instance = { executable:{ wasmHash:{ value:Buffer.from(wasmHash, 'hex') } }, storage:[
    { key:sdk.xdr.ScVal.scvVec([sdk.nativeToScVal('Status', { type:'symbol' })]), val:sdk.xdr.ScVal.fromXdr(deal.steps[0].events.at(-1).value, 'base64') }] };
  t.mock.method(server, 'getLedgerEntries', async () => ({ entries:[{ val:{ contractData:{ val:{ instance } } } }] }));
  assert.equal((await readAgreement(deal.id, wasmHash, false)).status.sales, 9_900_000_000n);
  await assert.rejects(readAgreement(other.id, wasmHash, false), /wasn’t made with this version of Billet/);
  assert.notEqual(agreementId(proof.seller, { ...proof, ...deal, wasmHash:'00'.repeat(32) }), deal.id);
});

test('a payment with a lost reply is checked, never assumed failed', async t => {
  const key = sdk.Keypair.random();
  const tx = new sdk.TransactionBuilder(new sdk.Account(key.publicKey(), '1'), { fee:'100', networkPassphrase:passphrase })
    .addOperation(sdk.Operation.bumpSequence({ bumpTo:'5' })).setTimeout(180).build();
  tx.sign(key);
  const signed = { envelope:tx.toXDR(), hash:tx.hash().toString('hex'), until:Number(tx.timeBounds.maxTime) };
  const replies = [() => { throw new Error('Network Error'); }, () => ({ status:'ERROR' })];
  t.mock.method(server, 'sendTransaction', async () => replies.shift()());
  const look = t.mock.method(server, 'getTransaction', async () => ({ status:'SUCCESS' }));
  assert.equal((await confirm(signed, true)).status, 'SUCCESS');
  replies.push(() => ({ status:'PENDING' }));
  look.mock.mockImplementation(async () => { throw new Error('Network Error'); });
  await assert.rejects(confirm(signed, true), UnsureError);
});

test('a changed name is refused, and names never approve a payment', () => {
  const key = sdk.Keypair.random(), signer = key.publicKey(), { id } = readAgreements().deals[0], deal = { id, deadline:1 };
  const names = ['Example Software', 'Pro plan'], signed = signNames(key.secret(), id, 1, names);
  const bill = approve(key.secret(), deal, { invoice:1, amount:1n, payer:null });
  assert.ok(namesSigned(signer, id, 1, names, signed));
  assert.ok(!namesSigned(signer, id, 1, ['Another seller', 'Pro plan'], signed));
  assert.ok(!namesSigned(signer, id, 2, names, signed));
  assert.ok(!namesSigned(signer, id, 1, names, bill.signature));
  assert.ok(!approved(signer, deal, { ...bill, signature:signed }));
});
