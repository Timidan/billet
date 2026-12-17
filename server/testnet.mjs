import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import {
  Account, Address, Contract, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative,
} from '@stellar/stellar-sdk';
import { reconcile } from './reconcile.mjs';

export const url = 'https://soroban-testnet.stellar.org';
export const server = new rpc.Server(url);
export const explorer = hash => 'https://stellar.expert/explorer/testnet/tx/' + hash;
export const address = id => new Address(id).toScVal();

export function options() {
  return parseArgs({ options: {
    db: { type: 'string', default: process.env.BILLET_DB || 'data/billet.sqlite' },
    file: { type: 'string', default: process.env.BILLET_FILE || 'demo-receipts.json' },
    offline: { type: 'boolean' },
  } }).values;
}

export function receipts(file) {
  const data = JSON.parse(readFileSync(file, 'utf8'));
  assert.equal(data.network, Networks.TESTNET);
  assert.equal(data.url, url);
  return data;
}

function transaction(source, operations) {
  const builder = new TransactionBuilder(source, { fee: '10000', networkPassphrase: Networks.TESTNET });
  for (const op of operations) builder.addOperation(op);
  return builder.setTimeout(120).build();
}

export async function submit(key, operation, classic = false) {
  const account = await server.getAccount(key.publicKey());
  let tx = transaction(account, [operation].flat());
  if (!classic) tx = await server.prepareTransaction(tx);
  tx.sign(key);
  const sent = await server.sendTransaction(tx);
  if (!['PENDING', 'DUPLICATE'].includes(sent.status)) {
    throw new Error(`Submission ${sent.status} ${sent.hash} ${sent.errorResult?.toXdr('base64') ?? ''}`);
  }
  const result = await server.pollTransaction(sent.hash, { attempts: 60, sleepStrategy: () => 1000 });
  assert.equal(result.status, 'SUCCESS', sent.hash + ' ' + result.status);
  return result;
}

export function deposit({ token, treasury }, payer, dest, amount, viaPay = false) {
  return new Contract(viaPay ? treasury : token).call(viaPay ? 'pay' : 'transfer',
    address(payer), address(dest), nativeToScVal(amount, { type: 'i128' }));
}

export async function simulate(source, id, method, ...args) {
  const tx = transaction(new Account(source, '0'), [new Contract(id).call(method, ...args)]);
  const sim = await server.simulateTransaction(tx);
  if (!sim.result) throw new Error(sim.error || 'Simulation failed for ' + method);
  return scValToNative(sim.result.retval);
}

export const balance = (config, owner = config.treasury) =>
  simulate(config.payer, config.token, 'balance', address(owner));

export async function syncThrough(db, config, hash) {
  const found = db.prepare('SELECT 1 FROM events WHERE tx_hash = ?');
  for (let i = 0; i < 12; i++) {
    await reconcile(db, config);
    if (found.get(hash)) return;
    await wait(1000);
  }
  throw new Error('RPC has not indexed ' + hash + ' yet. Reconcile again.');
}
