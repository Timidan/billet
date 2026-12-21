// Stage a payable Testnet invoice for an external wallet, separate from replay.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Asset, Keypair, Networks, Operation, StrKey, encodeMuxedContractAddress, scValToNative } from '@stellar/stellar-sdk';
import { approveInvoice, deployAgreement, paymentOperation } from './agreements.mjs';
import { fund } from './demo.mjs';
import { demoAsset } from '../server/wallet.mjs';
import { balance, options, receipts, server, submit } from '../server/testnet.mjs';

const args = options(), run = receipts(args.file);
const file = args.db + '.bonus.json', payer = process.env.BILLET_BUYER;
assert(!existsSync(file), 'Use a fresh demo database to preserve the existing bonus invoice');
assert(StrKey.isValidEd25519PublicKey(payer ?? ''), 'Set BILLET_BUYER to a public G address');
assert.equal((await server.getNetwork()).passphrase, Networks.TESTNET);
const seedPayer = Keypair.fromSecret(readFileSync(args.db + '.payer', 'utf8'));
assert.equal(seedPayer.publicKey(), run.payer);
const asset = run.issuer ? new Asset(run.symbol, run.issuer) : Asset.native();
assert.equal(asset.contractId(Networks.TESTNET), run.token);
// The default issuer can fund a new buyer in checkout after they sign the trustline.
if (!demoAsset(run)) {
  assert(await balance(run, payer) >= 10_0000000n, 'Fund the buyer with 10 units of the demo asset and XLM for fees');
}
const path = 'contracts/retro/prebuilt/retro.wasm', wasm = readFileSync(path);
const wasmHash = createHash('sha256').update(wasm).digest('hex');
assert.equal(wasmHash, readFileSync(path + '.sha256', 'utf8').split(/\s/)[0]);
const publisher = Keypair.random();
const deal = { publisher:publisher.publicKey(), partner:run.payeeA, payer, token:run.token, wasmHash };
assert.notEqual(deal.partner, payer);
await fund(deal.publisher);
if (!asset.isNative()) await submit(publisher, Operation.changeTrust({ asset }), true);
await submit(publisher, Operation.uploadContractWasm({ wasm }));
deal.deadline = Number((await server.getLatestLedger()).closeTime) + 86400;
const tx = await submit(publisher, deployAgreement(deal, publisher, '10000000000', deal.deadline));
deal.treasury = scValToNative(tx.returnValue);
deal.deployment = tx.txHash;
const first = approveInvoice(publisher, deal, 1, run.payer, 990_0000000n);
const sale = await submit(seedPayer, paymentOperation(deal, run.payer, first));
assert.equal(await balance(run, deal.treasury), 91_0000000n);
const order = approveInvoice(publisher, deal, 2, payer, 10_0000000n);
writeFileSync(file, JSON.stringify({ ...deal, ...order, startLedger:sale.ledger, previous:sale.txHash }, null, 2) + '\n', {flag:'wx'});
console.log('Testnet bonus contract', deal.treasury, 'deployment', tx.txHash);
console.log('Restart pnpm web and open /pay/' + encodeMuxedContractAddress(deal.treasury, order.invoice));
