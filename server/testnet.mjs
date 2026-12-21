import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { setTimeout as wait } from 'node:timers/promises';
import {
  Account, Address, Contract, Networks, TransactionBuilder, nativeToScVal, rpc, scValToNative,
} from '@stellar/stellar-sdk';
import { reconcile } from './reconcile.mjs';
import { retryTransient } from './stellar.mjs';

export const url = 'https://soroban-testnet.stellar.org';
export const server = new rpc.Server(url, { timeout: 20_000 });
// Retry this client's reads before getAccount can turn a failed request into "not found".
const { adapter } = server.httpClient.defaults;
server.httpClient.defaults.adapter = request => /^(get|simulate)/.test(request.data?.method)
  ? retryTransient(() => adapter(request)) : adapter(request);
const timeout = 120;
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

function transaction(source, operations, validFor = timeout) {
  const builder = new TransactionBuilder(source, { fee: '10000', networkPassphrase: Networks.TESTNET });
  for (const op of operations) builder.addOperation(op);
  return builder.setTimeout(validFor).build();
}

export async function prepare(source, operation, classic = false, validFor) {
  const account = await server.getAccount(source);
  const tx = transaction(account, [operation].flat(), validFor);
  return classic ? tx : server.prepareTransaction(tx);
}

export async function submit(key, operation, classic = false) {
  const tx = await prepare(key.publicKey(), operation, classic);
  tx.sign(key);
  return broadcast(tx);
}

export async function broadcast(tx) {
  const hash = Buffer.from(tx.hash()).toString('hex');
  const sent = await retryTransient(async attempt => {
    // The original response may have been lost after inclusion. Only reuse this signed envelope.
    if (attempt) {
      const known = await server.getTransaction(hash);
      if (known.status !== 'NOT_FOUND') return known;
    }
    return server.sendTransaction(tx);
  });
  if (sent.status === 'SUCCESS') return sent;
  if (!['PENDING', 'DUPLICATE'].includes(sent.status)) {
    throw new Error(`Submission ${sent.status} ${hash} ${sent.errorResult?.toXdr('base64') ?? ''}`);
  }
  const result = await server.pollTransaction(hash, { attempts: 60, sleepStrategy: () => 1000 });
  assert.equal(result.status, 'SUCCESS', hash + ' ' + result.status);
  return result;
}

export async function pendingPayment(db, to) {
  const prior = db.prepare('SELECT * FROM pending_payments WHERE w_address = ?').get(to);
  if (prior) {
    const tx = await server.getTransaction(prior.tx_hash);
    // NOT_FOUND is inconclusive until the RPC covers the entire submission window.
    const expired = tx.status === 'NOT_FOUND' && tx.latestLedgerCloseTime > prior.max_time &&
      tx.oldestLedgerCloseTime <= prior.max_time - timeout;
    if (tx.status !== 'FAILED' && !expired) return prior.tx_hash;
    db.prepare('DELETE FROM pending_payments WHERE tx_hash = ?').run(prior.tx_hash);
  }
}

export async function submitPayment(db, to, key, op) {
  const prior = await pendingPayment(db, to);
  if (prior) throw new Error(`Previous payment ${prior} is awaiting reconciliation. Click Reconcile before retrying.`);
  const tx = await prepare(key.publicKey(), op);
  tx.sign(key);
  return sendPayment(db, to, tx);
}

export function sendPayment(db, to, tx) {
  db.prepare('INSERT INTO pending_payments VALUES (?, ?, ?)').run(
    to, Buffer.from(tx.hash()).toString('hex'), Number(tx.timeBounds.maxTime));
  return broadcast(tx);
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
