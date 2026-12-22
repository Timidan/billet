// Record a fresh set of agreements on Stellar Testnet with throwaway accounts.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Address, Keypair, Operation, StrKey, encodeMuxedContractAddress, nativeToScVal, Contract, xdr } from '@stellar/stellar-sdk';
import { approve, ensureCode, friendbot, localWallet, native, operations, passphrase, server, submit, tokenOf, unit, usdc } from '../web/chain.js';
import { replayAgreements, wasm } from '../server/agreements.mjs';

const file = process.argv[2] ?? 'data/agreement-run.json';
assert(!existsSync(file), 'Choose a new filename to keep the previous run');
mkdirSync(dirname(file), { recursive:true });

const keys = {}, by = {};
for (const role of ['seller', 'signer', 'partner', 'latePartner', 'payer', 'issuer']) {
  keys[role] = Keypair.random();
  by[role] = localWallet(keys[role].secret());
}
const id = role => keys[role].publicKey();
const asset = usdc(id('issuer')), token = tokenOf(id('issuer'));
await friendbot(id('seller'));
await submit(by.seller, [
  ...['partner', 'latePartner', 'payer', 'issuer'].map(role => Operation.createAccount({ destination:id(role), startingBalance:'500' })),
  ...['seller', 'partner', 'payer'].map(role => Operation.changeTrust({ asset, source:id(role) })),
  ...['seller', 'payer'].map(role => Operation.payment({ destination:id(role), asset, amount:'20000', source:id('issuer') })),
], ['partner', 'payer', 'issuer'].map(role => by[role]));
await submit(by.issuer, Operation.createStellarAssetContract({ asset }));
const proof = { network:passphrase, issuer:id('issuer'), token, seller:id('seller'), signer:id('signer'),
  wasmHash:await ensureCode(by.seller, wasm), deals:[] };
const now = async () => Number((await server.getLatestLedger()).closeTime);

function contractEvents(tx) {
  let events = tx.events.contractEventsXdr.flat();
  if (!events.length) events = tx.resultMetaXdr.value.operations.flatMap(op => op.events ?? []);
  return events.filter(e => e.type.value === xdr.ContractEventType.contract.value && e.contractId)
    .map(e => ({ contractId:StrKey.encodeContract(e.contractId.value),
      topic:e.body.v0.topics.map(t => t.toXdr('base64')), value:e.body.v0.data.toXdr('base64') }));
}

async function open(name, levels, seconds = 30 * 86400, partner = 'partner') {
  const terms = { levels:levels.map(([min, percent]) => ({ min:String(BigInt(min) * unit), bps:percent * 100 })),
    partner:id(partner), deadline:await now() + seconds };
  const tx = await submit(by.seller, operations.deploy(id('seller'), { ...proof, ...terms }));
  const deal = { name, id:native(tx.returnValue), ...terms, deployment:tx.hash, steps:[] };
  proof.deals.push(deal);
  console.log(name, deal.id);
  const record = (tx, step) => {
    deal.steps.push({ ...step, amount:String(step.amount), hash:tx.hash, ledger:tx.ledger, at:Number(tx.createdAt), events:contractEvents(tx) });
    console.log(' ', step.kind, step.invoice ?? '', Number(step.amount) / 1e7);
  };
  return {
    deal,
    async sale(invoice, amount, payer = 'payer', only = false) {
      const bill = approve(keys.signer.secret(), deal, { invoice, amount:BigInt(amount) * unit, payer:only ? id(payer) : null });
      const tx = await submit(by[payer], operations.pay(deal.id, id(payer), bill));
      record(tx, { kind:'sale', invoice, amount:bill.amount, payer:id(payer), only, signature:bill.signature });
    },
    async refund(invoice) {
      const sale = deal.steps.find(s => s.kind === 'sale' && s.invoice === invoice);
      record(await submit(by.seller, operations.refund(deal.id, invoice)), { kind:'refund', invoice, amount:sale.amount, payer:sale.payer });
    },
    // The right address and amount, but no approval.
    async direct(invoice, amount) {
      const tx = await submit(by.payer, new Contract(token).call('transfer', new Address(id('payer')).toScVal(),
        new Address(encodeMuxedContractAddress(deal.id, String(invoice))).toScVal(), nativeToScVal(BigInt(amount) * unit, { type:'i128' })));
      record(tx, { kind:'direct', invoice, amount:BigInt(amount) * unit, payer:id('payer') });
    },
    async close(amount) {
      while (await now() < deal.deadline) await wait(3000);
      record(await submit(by.payer, operations.settle(deal.id)), { kind:'close', amount:BigInt(amount) * unit });
    },
    async claim(amount) {
      record(await submit(by[partner], operations.claim(deal.id, id(partner))), { kind:'claim', amount:BigInt(amount) * unit, payer:id(partner) });
    },
  };
}

const twoLevels = [[0, 10], [1000, 20]];
const bonus = await open('bonus', twoLevels);
await bonus.sale(1, 990);
await bonus.sale(2, 10, 'payer', true);

const missed = await open('missed', twoLevels, 60);
await missed.sale(1, 990);
await missed.direct(2, 10);
await missed.close(91);

const refunded = await open('refund', twoLevels);
await refunded.sale(1, 990);
await refunded.sale(2, 10);
await refunded.refund(1);
await refunded.sale(3, 990);
await refunded.sale(4, 100);

const card = await open('card', twoLevels);
await card.sale(1, 990, 'seller');
await card.sale(2, 10);

// Rates published at https://pixomi.ai/affiliate-program/
const levels = await open('levels', [[0, 20], [1000, 30], [3000, 40], [5000, 50]]);
for (const [i, amount] of [900, 100, 1900, 100, 1900, 100].entries()) await levels.sale(i + 1, amount);

const waiting = await open('waiting', twoLevels, 30 * 86400, 'latePartner');
await waiting.sale(1, 1000);
await submit(by.latePartner, operations.trust(asset));
await waiting.claim(200);

replayAgreements(proof);
writeFileSync(file, JSON.stringify(proof, null, 1) + '\n', { flag:'wx' });
console.log('Recorded and checked', file);
