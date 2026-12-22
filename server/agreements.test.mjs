import assert from 'node:assert/strict';
import test from 'node:test';
import { readAgreements, replayAgreements } from './agreements.mjs';
import { UnsureError, confirm, passphrase, sdk, server } from '../web/chain.js';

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
