import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import {
  Address, Asset, Contract, Keypair, Networks, Operation, encodeMuxedContractAddress,
  nativeToScVal, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { approvalBytes, contractEvents, paymentOperation } from '../server/agreement-xdr.mjs';
import { isMain } from '../server/main.mjs';
import { address, balance, deposit, explorer, server, simulate, submit } from '../server/testnet.mjs';
import { fund } from './demo.mjs';

const units = dollars => BigInt(dollars) * 10_000_000n;
const i128 = amount => nativeToScVal(BigInt(amount), { type: 'i128' });
const ledgerTime = async () => Number((await server.getLatestLedger()).closeTime);

// Only the public invoice travels from the publisher to the payer.
export function approveInvoice(publisher, deal, invoice, payer, amount) {
  const sig = publisher.sign(approvalBytes(deal, invoice, payer, amount));
  return { invoice: String(invoice), amount: String(amount), signature: Buffer.from(sig).toString('base64') };
}

export { paymentOperation };

export function deployAgreement(run, key, target, deadline) {
  return Operation.createCustomContract({
    address: new Address(run.publisher), wasmHash: Buffer.from(run.wasmHash, 'hex'),
    constructorArgs: [xdr.ScVal.scvBytes(key.rawPublicKey()), address(run.partner),
      address(run.token), i128(target), nativeToScVal(BigInt(deadline), { type: 'u64' })],
  });
}

async function run(file) {
  assert(!existsSync(file), 'Choose a new proof filename to preserve the previous run');
  mkdirSync(dirname(file), { recursive: true });
  const path = 'contracts/retro/prebuilt/retro.wasm';
  const wasm = readFileSync(path);
  const wasmHash = createHash('sha256').update(wasm).digest('hex');
  assert.equal(wasmHash, readFileSync(path + '.sha256', 'utf8').split(/\s/)[0], 'Retro WASM checksum mismatch');
  assert.equal((await server.getNetwork()).passphrase, Networks.TESTNET);
  const run = { network: Networks.TESTNET, wasmHash, deals: [] };
  const keys = {};
  for (const role of ['issuer', 'publisher', 'partner', 'payer']) {
    keys[role] = Keypair.random();
    run[role] = keys[role].publicKey();
    await fund(run[role]);
    console.log('Funded Testnet', role, run[role]);
  }
  const asset = new Asset('USDC', run.issuer);
  run.token = asset.contractId(run.network);
  await submit(keys.issuer, Operation.createStellarAssetContract({ asset }));
  for (const role of ['publisher', 'partner', 'payer']) {
    await submit(keys[role], Operation.changeTrust({ asset }), true);
  }
  await submit(keys.issuer, Operation.payment({ destination: run.payer, asset, amount: '2000' }), true);
  await submit(keys.publisher, Operation.uploadContractWasm({ wasm }));

  async function deploy(seconds) {
    const deadline = await ledgerTime() + seconds;
    const target = String(units(1000));
    const tx = await submit(keys.publisher, deployAgreement(run, keys.publisher, target, deadline));
    const deal = { treasury: scValToNative(tx.returnValue), deadline, target, deployment: tx.txHash, steps: [] };
    console.log('Deployed', deal.treasury, explorer(tx.txHash));
    run.deals.push(deal);
    return deal;
  }

  // These two contracts share recipients. Check their combined SAC balances
  // independently from the contractual entitlement reported by each treasury.
  const paid = new Map();
  async function record(deal, tx, input, publisher, partner, reserve) {
    const { treasury, deadline } = deal;
    const at = Number(tx.createdAt);
    assert(input.kind === 'expiry' ? at >= deadline : at < deadline, 'Unexpected ledger time');
    const events = contractEvents(tx);
    assert(events.length, 'Missing contract events');
    deal.steps.push({ ...input, hash: tx.txHash, ledger: tx.ledger, at, events });
    console.log(input.kind, input.invoice || '', explorer(tx.txHash));
    const [status, held, pub, dist] = await Promise.all([simulate(run.payer, treasury, 'status'),
      balance(run, treasury), balance(run, run.publisher), balance(run, run.partner)]);
    assert.deepEqual(status, { publisher: run.publisher, partner: run.partner, token: run.token,
      deadline: BigInt(deadline), target: BigInt(deal.target), expired: input.kind === 'expiry',
      volume: units(publisher + partner + reserve), publisher_due: units(publisher), partner_due: units(partner),
      reserve: units(reserve), publisher_owed: 0n, partner_owed: 0n });
    paid.set(treasury, [publisher, partner]);
    const sum = i => units([...paid.values()].reduce((n, pair) => n + pair[i], 0));
    const surplus = deal.steps.filter(s => s.kind === 'direct').reduce((n, s) => n + BigInt(s.amount), 0n);
    assert.deepEqual([pub, dist, held], [sum(0), sum(1), units(reserve) + surplus]);
  }

  const approve = (deal, id, dollars) => approveInvoice(keys.publisher, deal, id, run.payer, units(dollars));
  async function pay(deal, invoice, ...expected) {
    const tx = await submit(keys.payer, paymentOperation(deal, run.payer, invoice));
    await record(deal, tx, { kind: 'payment', ...invoice }, ...expected);
  }

  const reached = await deploy(900);
  const late = approve(reached, 2, 190);
  await pay(reached, approve(reached, 1, 800), 720, 80, 0);
  const missed = await deploy(100);
  await pay(missed, approve(missed, 1, 800), 720, 80, 0);
  await pay(missed, approve(missed, 2, 190), 800, 99, 91);
  // Even the right W address and amount cannot create eligible sales by themselves.
  const direct = await submit(keys.payer, deposit(run, run.payer,
    encodeMuxedContractAddress(missed.treasury, '3'), units(10)));
  await record(missed, direct, { kind: 'direct', invoice: '3', amount: String(units(10)) }, 800, 99, 91);
  await pay(reached, late, 800, 99, 91);
  await pay(reached, approve(reached, 3, 10), 800, 200, 0);

  console.log('Waiting for Testnet cutoff', new Date(missed.deadline * 1000).toISOString());
  for (let attempt = 0; await ledgerTime() < missed.deadline; attempt++) {
    assert(attempt < 60, 'Testnet ledger did not advance to the cutoff');
    await wait(3000);
  }
  const closed = await submit(keys.payer, new Contract(missed.treasury).call('settle'));
  await record(missed, closed, { kind: 'expiry', invoice: null, amount: '0' }, 891, 99, 0);
  assert.equal(await balance(run, run.payer), 0n);
  writeFileSync(file, JSON.stringify(run, null, 2) + '\n', { flag: 'wx' });
  console.log('Confirmed 101 USDC to partner on target, 91 to publisher on expiry, 10 excluded.', file);
}

if (isMain(import.meta.url)) await run(process.argv[2] ?? 'data/agreement-run.json');
