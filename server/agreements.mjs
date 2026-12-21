import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Address, Asset, Keypair, Networks, StrKey, TransactionBuilder, encodeMuxedContractAddress, scValToNative, xdr } from '@stellar/stellar-sdk';
import { approvalBytes } from './agreement-xdr.mjs';
import { allocation } from '../web/commission.js';
import { isMain } from './main.mjs';
import { retryTransient } from './stellar.mjs';

const bundled = new URL('../scripts/agreement-example.json', import.meta.url);
const decode = raw => scValToNative(xdr.ScVal.fromXdr(raw, 'base64'));
const hashPattern = /^[a-f0-9]{64}$/;

export function readAgreements(file = process.env.BILLET_AGREEMENTS || bundled) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

// Reconstruct both recorded runs from SAC transfers and signed invoice terms.
// No calls to the treasury's status() and no dependence on the merchant database.
export function replayAgreements(proof) {
  const { network, issuer, token, publisher, partner, payer, deals } = proof;
  assert.ok(proof.simulation === undefined || typeof proof.simulation === 'boolean');
  assert.equal(network, Networks.TESTNET);
  assert.equal(new Asset('USDC', issuer).contractId(network), token);
  const wasm = readFileSync(new URL('../contracts/retro/prebuilt/retro.wasm', import.meta.url));
  assert.equal(createHash('sha256').update(wasm).digest('hex'), proof.wasmHash);
  const signer = Keypair.fromPublicKey(publisher);
  assert.equal(new Set([payer, partner, publisher]).size, 3);
  assert.equal(deals.length, 2);
  assert.notEqual(deals[0].treasury, deals[1].treasury);
  const hashes = new Set();
  const results = deals.map(deal => {
    const { treasury, deadline, deployment } = deal, target = BigInt(deal.target);
    if (proof.simulation) assert.equal(deployment, undefined);
    else assert.match(deployment, hashPattern);
    assert.ok(Number.isSafeInteger(deadline) && target > 0n);
    const invoices = new Set();
    let volume = 0n, publisherPaid = 0n, partnerPaid = 0n, reserve = 0n, surplus = 0n;
    let expired = false, ledger = 0;
    const rows = deal.steps.map(step => {
      const { kind, invoice, hash, at, events } = step, amount = BigInt(step.amount);
      if (proof.simulation) assert.equal(hash, undefined);
      else {
        assert.match(hash, hashPattern);
        assert.ok(!hashes.has(hash), 'Repeated transaction');
        hashes.add(hash);
      }
      assert.ok(!expired && Number.isSafeInteger(at) && Number.isSafeInteger(step.ledger) && step.ledger > ledger);
      ledger = step.ledger;
      const transfers = [], records = [];
      for (const event of events) {
        const [name, from, to] = event.topic.map(decode), data = decode(event.value);
        if (event.contractId === token && name === 'transfer') {
          transfers.push({ from, to, amount: data.amount ?? data, id: data.to_muxed_id });
        } else if (event.contractId === treasury) records.push([name, from, to, data]);
      }
      const expected = [];
      if (kind === 'expiry') {
        assert.ok(at >= deadline && volume < target && amount === 0n && invoice == null);
        expected.push(['expired', undefined, undefined, reserve]);
        expired = true;
      } else {
        assert.ok(amount > 0n && typeof invoice === 'string' && String(BigInt(invoice)) === invoice);
        const id = BigInt(invoice);
        assert.deepEqual(transfers.shift(), { from: payer, to: treasury, amount, id });
        if (kind === 'payment') {
          assert.ok(at < deadline && !invoices.has(id), 'Invoice expired or already credited');
          assert.ok(signer.verify(approvalBytes(deal, invoice, payer, amount), Buffer.from(step.signature, 'base64')),
            'Invalid publisher approval');
          invoices.add(id);
          expected.push(['eligible', id, payer, amount]);
          if (volume < target && volume + amount >= target) expected.push(['threshold', undefined, undefined, volume + amount]);
          volume += amount;
        } else {
          assert.equal(kind, 'direct');
          surplus += amount;
        }
      }
      const totals = allocation(volume, target, expired);
      const { partner: distributor, publisher: merchant } = totals;
      reserve = totals.reserve;
      const paidPublisher = merchant - publisherPaid, paidPartner = distributor - partnerPaid;
      if (kind !== 'direct') expected.push(['settled', undefined, undefined, {
        publisher, partner, token, deadline: BigInt(deadline), target, volume, expired, reserve,
        publisher_due: merchant, partner_due: distributor, publisher_owed: 0n, partner_owed: 0n,
      }]);
      assert.deepEqual(records, expected, 'Agreement events differ from signed sales');
      const payouts = [[partner, paidPartner], [publisher, paidPublisher]].filter(([, n]) => n > 0n);
      assert.deepEqual(transfers, payouts.map(([to, amount]) => ({ from: treasury, to, amount, id: undefined })),
        'SAC payouts differ from the agreement');
      publisherPaid = merchant;
      partnerPaid = distributor;
      const destination = invoice == null ? '' : encodeMuxedContractAddress(treasury, invoice);
      return { kind, invoice, destination, hash, ledger, at, amount: String(amount), volume: String(volume), reserve: String(reserve),
        publisher: String(paidPublisher), partner: String(paidPartner), publisherPaid: String(merchant),
        partnerPaid: String(distributor), surplus: String(surplus) };
    });
    assert.ok(expired || volume >= target, 'Unfinished agreement');
    return { treasury, deployment, deadline, target: String(target), expired, rows };
  });
  assert.ok(!results[0].expired && results[1].expired, 'Expected both settlement outcomes');
  // The comparison needs the same first two sales and the same final amount.
  const [hit, miss] = results;
  assert.equal(hit.target, miss.target);
  assert.deepEqual(hit.rows.map(r => r.kind), ['payment', 'payment', 'payment']);
  assert.deepEqual(miss.rows.map(r => r.kind), ['payment', 'payment', 'direct', 'expiry']);
  assert.deepEqual(hit.rows.map(r => [r.invoice, r.amount]), miss.rows.slice(0, 3).map(r => [r.invoice, r.amount]));
  assert.equal(hit.rows[2].volume, hit.target);
  assert.ok(BigInt(hit.rows[1].reserve) > 0n);
  return { publisher, partner, payer, token, symbol:'USDC', assetIssuer:issuer, networkPassphrase:network,
    deals: results, simulation: proof.simulation === true };
}

// Horizon retains transaction results beyond the RPC event window. Stellar's
// InvokeHostFunctionResult commits to the return value and ordered events.
function resultHash(returnValue, rows) {
  const unpack = value => xdr.ScVal.fromXdr(value, 'base64');
  const events = rows.map(row => new xdr.ContractEvent({
    ext: xdr.ExtensionPoint.v0(), contractId: new xdr.ContractId(StrKey.decodeContract(row.contractId)),
    type: xdr.ContractEventType.contract, body: xdr.ContractEventBody.v0(new xdr.ContractEventV0({
      topics: row.topic.map(unpack), data: unpack(row.value),
    })),
  }));
  const output = new xdr.InvokeHostFunctionSuccessPreImage({ returnValue, events });
  return createHash('sha256').update(output.toXdr()).digest('hex');
}

async function checkHistory(proof) {
  assert.ok(!proof.simulation, 'Local simulation only. Pass --offline or provide Testnet receipts from pnpm demo:agreements.');
  for (const deal of proof.deals) {
    for (const step of [null, ...deal.steps]) {
      const hash = step?.hash ?? deal.deployment;
      const response = await retryTransient(() => fetch('https://horizon-testnet.stellar.org/transactions/' + hash,
        { signal: AbortSignal.timeout(20000) }));
      assert.ok(response.ok, 'Testnet history unavailable for ' + hash + '. Use --offline for the saved replay.');
      const tx = await response.json();
      const envelope = TransactionBuilder.fromXDR(tx.envelope_xdr, Networks.TESTNET);
      assert.equal(Buffer.from(envelope.hash()).toString('hex'), hash);
      assert.equal(tx.successful, true);
      assert.equal(envelope.operations.length, 1);
      const result = xdr.TransactionResult.fromXdr(tx.result_xdr, 'base64').result;
      assert.equal(result.type, 'txSuccess');
      const call = result.value[0].tr.value;
      assert.equal(call.type, 'invokeHostFunctionSuccess');
      if (step) {
        assert.equal(tx.ledger, step.ledger);
        assert.equal(Date.parse(tx.created_at) / 1000, step.at);
      } else {
        const creation = envelope.operations[0].func.value;
        assert.equal(Buffer.from(creation.executable.wasmHash.value).toString('hex'), proof.wasmHash);
      }
      const value = step ? xdr.ScVal.scvVoid() : new Address(deal.treasury).toScVal();
      assert.equal(Buffer.from(call.value.value).toString('hex'), resultHash(value, step?.events ?? []),
        'Contract output differs from the Testnet result for ' + hash);
    }
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const proof = readAgreements(args.find(s => s !== '--offline'));
  const { deals } = replayAgreements(proof);
  if (proof.simulation) console.log('Local Soroban simulation with mocked account authorization. No Testnet transactions.');
  for (const deal of deals) {
    console.log(deal.treasury, deal.expired ? 'Deadline passed' : 'Target reached', deal.rows.length, 'steps');
  }
  if (!args.includes('--offline')) await checkHistory(proof);
  console.log(args.includes('--offline') ? 'Offline replay matched approvals, allocation math and saved events.'
    : 'Testnet history matched both deployments, WASM and all recorded payment and settlement events.');
}
