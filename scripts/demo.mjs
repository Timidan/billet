import { isMain } from '../server/main.mjs';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve as absolute } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { setTimeout as wait } from 'node:timers/promises';
import {
  Address, Asset, Contract, Keypair, Networks, Operation, encodeMuxedContractAddress,
  nativeToScVal, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { importInvoices, openDb, resolve } from '../server/ar.mjs';
import { address, balance, deposit, explorer, options, server, simulate, submit, syncThrough, url } from '../server/testnet.mjs';
import { getEvents, retryTransient } from '../server/stellar.mjs';
import { checkedWasm } from './check-wasm.mjs';
import { receiptHash, snapshot } from './verify.mjs';

function splitValue(partner, seller) {
  const vec = items => xdr.ScVal.scvVec(items);
  const leg = (id, bps) => vec([address(id), nativeToScVal(bps, { type: 'u32' })]);
  return vec([leg(partner, 2000), leg(seller, 8000)]);
}

export function deployOperation(wasm, { merchant, token, payeeA, payeeB }) {
  return Operation.createCustomContract({
    address: new Address(merchant), wasmHash: createHash('sha256').update(wasm).digest(),
    constructorArgs: [address(merchant), address(token), splitValue(payeeB, payeeA)],
  });
}

async function storageKeys(treasury) {
  const { entries } = await server.getLedgerEntries(new Contract(treasury).getFootprint());
  assert.equal(entries.length, 1);
  return entries[0].val.contractData.val.instance.storage.length;
}

export async function fund(id) {
  const response = await retryTransient(async attempt => {
    // A lost response can leave a funded account without a receipt. Never invent a hash.
    if (attempt && await server.getAccount(id).catch(() => null)) return null;
    return fetch('https://friendbot.stellar.org/?addr=' + id, { signal: AbortSignal.timeout(60_000) });
  });
  if (!response) return null;
  if (!response.ok) {
    const detail = await response.text();
    if (response.status === 400 && detail.includes('createAccountAlreadyExist') && await server.getAccount(id)) return null;
    throw new Error('Friendbot ' + response.status + ' ' + detail);
  }
  const { hash } = await response.json();
  const result = await server.pollTransaction(hash, { attempts: 30, sleepStrategy: () => 1000 });
  assert.equal(result.status, 'SUCCESS', 'Friendbot funding ' + id);
  return result;
}

function checkClosed(path) {
  if (!existsSync(path + '-wal')) return;
  // A read-only verifier can leave empty WAL sidecars. Let SQLite clean
  // them up on last close, never detach a WAL from an active connection.
  const prior = new DatabaseSync(path);
  try {
    prior.prepare('PRAGMA schema_version').get();
  } finally {
    prior.close();
  }
  assert.ok(!existsSync(path + '-wal'), 'Close pnpm web before starting a new run');
}

export function demoInvoices(db, treasury) {
  const customers = ['Harbor Tools', 'Kora Textiles', 'Maple Freight', 'Onyx Foods', 'Cedar Print', 'Field Supply'];
  return importInvoices(db, treasury, Array.from({ length: 1000 }, (_, i) => ({
    ref: 'INV-' + String(i + 1).padStart(4, '0'), customer: customers[i % customers.length],
    amount_due: '1000000000',
  })));
}

async function demo() {
  const { db: path, file, offline } = options();
  assert.ok(!offline, 'Use pnpm test for an offline run');
  const wasm = checkedWasm();
  assert.equal(new Set([absolute(path), absolute(file), absolute(path + '.payer')]).size, 3,
    'Database, receipts and payer paths must be distinct');
  for (const dest of [path, file]) mkdirSync(dirname(dest), { recursive: true });
  const temp = path + '.' + process.pid + '.sqlite';
  assert.ok(!existsSync(temp), 'Temporary database already exists');
  checkClosed(path);
  assert.equal((await server.getNetwork()).passphrase, Networks.TESTNET);
  const config = { network: Networks.TESTNET, url, transactions: [] };
  const keys = {};
  function record(step, result) {
    const { ledger, txHash } = result;
    assert.match(txHash, /^[a-f0-9]{64}$/);
    config.transactions.push({ step, ledger, txHash, link: explorer(txHash) });
    console.log(step.padEnd(22), explorer(txHash));
    return result;
  }
  const send = async (step, key, op, classic) => record(step, await submit(key, op, classic));
  for (const name of ['issuer', 'merchant', 'payeeA', 'payeeB', 'payer']) {
    keys[name] = Keypair.random();
    config[name] = keys[name].publicKey();
    const funded = await fund(config[name]);
    if (funded) record('Fund ' + name, funded);
    else console.log('Confirmed funded account', name, config[name]);
  }

  let asset = new Asset('USDC', config.issuer);
  config.token = process.env.BILLET_TOKEN || asset.contractId(Networks.TESTNET);
  if (!process.env.BILLET_TOKEN) {
    await send('Deploy SAC', keys.issuer, Operation.createStellarAssetContract({ asset }));
  } else {
    const name = await simulate(config.payer, config.token, 'name');
    asset = name === 'native' ? Asset.native() : new Asset(...name.split(':'));
    assert.equal(asset.contractId(Networks.TESTNET), config.token, 'BILLET_TOKEN must be a Testnet SAC');
    config.issuer = asset.getIssuer() ?? null;
  }
  config.symbol = asset.getCode();
  if (!asset.isNative()) {
    // The original partner B deliberately opens its trustline only after rotation.
    for (const name of ['payer', 'payeeA', 'merchant']) {
      await send('Trust ' + name, keys[name], Operation.changeTrust({ asset }), true);
    }
    if (!process.env.BILLET_TOKEN) {
      await send('Issue USDC', keys.issuer, Operation.payment({
        destination: config.payer, asset, amount: '1000000',
      }), true);
    } else {
      console.log('Fund', config.payer, 'with at least 521', config.symbol, 'from the selected Testnet issuer.');
      for (let i = 0; i < 60 && await balance(config, config.payer) < 521_0000000n; i++) await wait(5000);
    }
  }
  assert.ok(await balance(config, config.payer) >= 521_0000000n, 'Insufficient Testnet payer balance');
  await send('Upload WASM', keys.merchant, Operation.uploadContractWasm({ wasm }));
  const deployed = await send('Deploy treasury', keys.merchant, deployOperation(wasm, config));
  config.treasury = scValToNative(deployed.returnValue);
  config.startLedger = deployed.ledger;
  const treasury = new Contract(config.treasury);
  const [admin, token, version, split] = await simulate(config.payer, config.treasury, 'config');
  assert.deepEqual([admin, token, version, split], [config.merchant, config.token, 1,
    [[config.payeeB, 2000], [config.payeeA, 8000]]]);
  config.split = split;
  const before = await storageKeys(config.treasury);
  const db = openDb(temp);
  const count = demoInvoices(db, config.treasury);
  const after = await storageKeys(config.treasury);
  assert.deepEqual([count, before, after], [1000, 3, 3]);
  config.storage = { count, before, after };

  const invoice = id => db.prepare('SELECT * FROM invoice_status WHERE id = ?').get(id);
  const pay = (label, to, amount, viaPay) => send(label, keys.payer,
    deposit(config, config.payer, to, amount, viaPay));
  const exact = [];
  for (const id of [1, 2, 3]) exact.push(await pay('Invoice ' + id, invoice(id).w_address, 100_0000000n));
  // Wait for indexing without committing any events before the crash probe.
  for (let attempt = 0; ; attempt++) {
    const { events } = await getEvents(config, { start_ledger: config.startLedger });
    if (events?.some(event => exact.some(tx => tx.txHash === event.txHash))) break;
    if (attempt >= 29) throw new Error('RPC has not indexed the exact payments for the crash probe');
    await wait(1000);
  }
  const crashed = spawnSync(process.execPath, ['--experimental-sqlite', 'server/reconcile.mjs', '--crash-after-events'], {
    env: { ...process.env, BILLET_DB: temp, RPC_URL: url, TREASURY: config.treasury,
      TOKEN: config.token, START_LEDGER: String(config.startLedger) }, encoding: 'utf8',
  });
  assert.equal(crashed.status, 2, crashed.stderr);
  assert.equal(db.prepare('SELECT count(*) n FROM events').get().n, 0);
  await syncThrough(db, config, exact.at(-1).txHash);
  assert.deepEqual([1, 2, 3].map(i => invoice(i).status), ['PAID', 'PAID', 'PAID']);
  assert.deepEqual(db.prepare('SELECT from_addr, amount, mux_id FROM payments ORDER BY invoice_id').all()
    .map(p => [p.from_addr, p.amount, p.mux_id]), [1, 2, 3].map(id => [config.payer, '1000000000', String(id)]));
  console.log('Restarted after forced exit · 3 payments · 3 paid invoices · 0 duplicate credits');
  const partial = await pay('INV-0004 transfer 40', invoice(4).w_address, 40_0000000n);
  await syncThrough(db, config, partial.txHash);
  assert.equal(invoice(4).status, 'PARTIAL');
  const completed = await pay('INV-0004 pay() 60', invoice(4).w_address, 60_0000000n, true);
  await syncThrough(db, config, completed.txHash);
  assert.equal(invoice(4).status, 'PAID');
  await pay('Overpay', invoice(5).w_address, 120_0000000n);
  const plain = await pay('Plain deposit', config.treasury, 1n);
  const unknown = await pay('Unknown ID', encodeMuxedContractAddress(config.treasury, '999999'), 2n);
  await syncThrough(db, config, unknown.txHash);
  assert.equal(invoice(5).status, 'OVERPAID');
  assert.equal(BigInt(invoice(5).paid) - BigInt(invoice(5).amount_due), 20_0000000n);
  const unmatched = db.prepare("SELECT * FROM payments JOIN events USING(event_id) WHERE status='UNMATCHED'").all();
  assert.equal(unmatched.length, 2);
  const untagged = unmatched.find(p => p.tx_hash === plain.txHash);
  assert.equal(untagged.mux_id, null);
  assert.equal(unmatched.find(p => p.tx_hash === unknown.txHash).mux_id, '999999');
  resolve(db, untagged.event_id, 6, 'Confirmed by demo payer');
  assert.equal(db.prepare("SELECT count(*) n FROM payments WHERE status='RESOLVED'").get().n, 1);

  config.storage.afterPayments = await storageKeys(config.treasury);
  assert.equal(config.storage.afterPayments, 3);
  const total = await balance(config);
  assert.equal(total, 520_0000003n);
  const a = await balance(config, config.payeeA);
  const b = asset.isNative() ? await balance(config, config.payeeB) : 0n;
  const distributed = await send('Distribute', keys.merchant, treasury.call('distribute'));
  await syncThrough(db, config, distributed.txHash);
  config.storage.afterDistribution = await storageKeys(config.treasury);
  const shareB = total / 5n;
  const held = asset.isNative() ? 0n : shareB;
  assert.equal(config.storage.afterDistribution, held ? 4 : 3);
  assert.equal(await balance(config, config.payeeA) - a, total - shareB);
  if (held) {
    const owed = () => simulate(config.payer, config.treasury, 'claimable', address(config.payeeB));
    assert.equal(await balance(config), held);
    assert.equal(await owed(), held);
    console.log('Split v1 · reserved', String(held), 'stroops for the partner without a trustline');
    await send('Rotate split', keys.merchant, treasury.call('set_split', splitValue(config.merchant, config.payeeA)));
    const next = await simulate(config.payer, config.treasury, 'config');
    assert.deepEqual(next, [config.merchant, config.token, 2, [[config.merchant, 2000], [config.payeeA, 8000]]]);
    config.initialSplit = split;
    config.split = next[3];
    assert.equal(await owed(), held);
    await send('Trust payeeB', keys.payeeB, Operation.changeTrust({ asset }), true);
    const claim = await send('Claim former share', keys.payeeB, treasury.call('claim', address(config.payeeB)));
    await syncThrough(db, config, claim.txHash);
    const redeemed = db.prepare('SELECT payee, amount FROM claims JOIN events USING(event_id) WHERE tx_hash = ?').get(claim.txHash);
    assert.deepEqual([redeemed.payee, redeemed.amount], [config.payeeB, String(held)]);
    assert.equal(await owed(), 0n);
    config.storage.afterClaim = await storageKeys(config.treasury);
    assert.equal(config.storage.afterClaim, 3);
    console.log('Split v2 · former partner claimed', String(held), 'stroops · no outstanding claim');
  }
  assert.equal(await balance(config, config.payeeB) - b, shareB);
  const remaining = await balance(config);
  assert.equal(remaining, 0n);
  const dist = db.prepare('SELECT * FROM distributions JOIN events USING(event_id)').all();
  assert.equal(dist.length, 1);
  assert.equal(dist[0].tx_hash, distributed.txHash);
  assert.equal(dist[0].total, String(total - held));
  const legs = [[config.payeeA, String(total - shareB)]];
  if (!held) legs.unshift([config.payeeB, String(shareB)]);
  assert.deepEqual(JSON.parse(dist[0].legs_json), legs);
  assert.equal(db.prepare('SELECT count(*) n FROM payments').get().n, 8);
  config.balance = String(remaining);
  config.snapshot = snapshot(db);
  db.prepare('INSERT INTO demo_receipt VALUES (1, ?)').run(receiptHash(config));
  const summary = db.prepare('SELECT ref, paid, amount_due, status FROM invoice_status WHERE id <= 6 ORDER BY id').all();
  db.close();
  // Publish only completed runs. Preserve any previous local run.
  const stamp = Date.now();
  const payerFile = path + '.payer';
  checkClosed(path);
  for (const dest of [path, file, payerFile, path + '.bonus.json']) {
    const suffix = dest === payerFile ? '.payer' : '.bak';
    if (existsSync(dest)) renameSync(dest, dest + '.' + stamp + suffix);
  }
  renameSync(temp, path);
  writeFileSync(payerFile, keys.payer.secret(), { mode: 0o600, flag: 'wx' });
  writeFileSync(file, JSON.stringify(config, null, 2) + '\n', { flag: 'wx' });
  console.table(summary);
  console.log('Treasury', config.treasury, '\nSAC', config.token);
  console.log('1,000 invoices · 0 additional instance keys · 8 credits · 0 duplicates');
  console.log('Paid out', String(total), 'stroops · treasury balance 0 · receipts', file);
}

if (isMain(import.meta.url)) await demo();
