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

function transaction(source, operations) {
  const builder = new TransactionBuilder(source, { fee: '10000', networkPassphrase: Networks.TESTNET });
  for (const op of operations) builder.addOperation(op);
  return builder.setTimeout(timeout).build();
}

export async function submit(key, operation, classic = false, beforeSend) {
  const account = await server.getAccount(key.publicKey());
  let tx = transaction(account, [operation].flat());
  if (!classic) tx = await server.prepareTransaction(tx);
  tx.sign(key);
  const hash = Buffer.from(tx.hash()).toString('hex');
  beforeSend?.(hash, Number(tx.timeBounds.maxTime));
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

export async function submitPayment(db, to, key, op) {
  const prior = db.prepare('SELECT * FROM pending_payments WHERE w_address = ?').get(to);
  if (prior) {
    const tx = await server.getTransaction(prior.tx_hash);
    // NOT_FOUND is inconclusive until the RPC covers the entire submission window.
    const expired = tx.status === 'NOT_FOUND' && tx.latestLedgerCloseTime > prior.max_time &&
      tx.oldestLedgerCloseTime <= prior.max_time - timeout;
    if (tx.status !== 'FAILED' && !expired) {
      throw new Error(`Previous payment ${prior.tx_hash} is awaiting reconciliation. Click Reconcile before retrying.`);
    }
    db.prepare('DELETE FROM pending_payments WHERE tx_hash = ?').run(prior.tx_hash);
  }
  return submit(key, op, false, (hash, maxTime) => {
    db.prepare('INSERT INTO pending_payments VALUES (?, ?, ?)').run(to, hash, maxTime);
  });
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
