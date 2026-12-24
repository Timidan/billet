import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Networks, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { agreementId, approved, factory, native, operations, readStatus, sha256, tokenOf } from '../web/chain.js';
import { close, none, refund, sell } from '../web/commission.js';
import { isMain } from './main.mjs';
import { retryTransient } from './stellar.mjs';

const bundled = new URL('../scripts/agreement-example.json', import.meta.url);
const hashPattern = /^[a-f0-9]{64}$/;
export const wasm = readFileSync(new URL('../contracts/retro/prebuilt/retro.wasm', import.meta.url));
export const bigints = (_, value) => typeof value === 'bigint' ? String(value) : value;

export function readAgreements(file = process.env.BILLET_AGREEMENTS || bundled) {
  return JSON.parse(readFileSync(file, 'utf8'));
}

// Rebuild every agreement from its terms, signed invoices and the token's own
// transfers, then compare each result with what the contract recorded.
export function replayAgreements(proof) {
  const { network, issuer, token, seller, signer, wasmHash } = proof;
  assert.equal(network, Networks.TESTNET);
  assert.equal(tokenOf(issuer), token);
  assert.equal(createHash('sha256').update(wasm).digest('hex'), wasmHash, 'Recorded with a different contract');
  const hashes = new Set();
  const once = hash => {
    assert.match(hash, hashPattern);
    assert.ok(!hashes.has(hash), 'Repeated transaction');
    hashes.add(hash);
  };
  const deals = proof.deals.map(deal => {
    const { name, id, partner, deadline, deployment } = deal;
    const levels = deal.levels.map(({ min, bps }) => ({ min:BigInt(min), bps }));
    once(deployment);
    assert.equal(agreementId(seller, { signer, partner, token, levels, deadline, wasmHash }), id, 'Not at the address its code and terms give');
    let totals = none, seller_owed = 0n, partner_owed = 0n, last_invoice = 0, closed = false, ledger = 0, surplus = 0n;
    const sales = new Map();
    const steps = deal.steps.map(step => {
      const { kind, invoice, payer, hash, at, events } = step, amount = BigInt(step.amount);
      once(hash);
      assert.ok(!closed && step.ledger > ledger && Number.isSafeInteger(at));
      ledger = step.ledger;
      const transfers = [], records = [];
      for (const event of events) {
        const [type, from, to] = event.topic.map(native), data = native(event.value);
        if (event.contractId === token && type === 'transfer') {
          transfers.push({ from, to, amount:data.amount ?? data, id:data.to_muxed_id });
        } else if (event.contractId === id) records.push([type, from, to, data]);
      }
      const expected = [], before = totals;
      const move = (from, to, amount, id) => assert.deepEqual(transfers.shift(), { from, to, amount, id }, 'Unexpected transfer');
      // A share the recipient could not take stays owed to them.
      const payout = (to, amount) => {
        if (amount <= 0n) return 0n;
        if (transfers[0]?.to !== to) return amount;
        move(id, to, amount);
        return 0n;
      };
      let partnerGot = 0n;
      if (kind === 'sale') {
        assert.ok(at < deadline && amount > 0n && !sales.has(invoice) && payer !== partner);
        assert.ok(approved(signer, deal, { invoice, amount, payer:step.only ? payer : null, signature:step.signature }), 'Invalid approval');
        move(payer, id, amount, BigInt(invoice));
        sales.set(invoice, { payer, amount });
        expected.push(['sale', BigInt(invoice), payer, amount]);
        totals = sell(levels, before, amount);
        last_invoice = Math.max(last_invoice, invoice);
        partnerGot = totals.partner_total - before.partner_total;
        partner_owed += payout(partner, partnerGot);
        seller_owed += payout(seller, totals.seller_total - before.seller_total);
      } else if (kind === 'refund') {
        const sale = sales.get(invoice);
        assert.ok(at < deadline && sale && !sale.refunded && sale.amount === amount && sale.payer === payer);
        sale.refunded = true;
        if (payer !== seller) move(seller, payer, amount);
        expected.push(['refund', BigInt(invoice), payer, amount]);
        totals = refund(before, amount);
      } else if (kind === 'close') {
        assert.ok(at >= deadline && amount === before.held && payer === undefined && invoice === undefined);
        closed = true;
        totals = close(before);
        seller_owed += payout(seller, amount);
        expected.push(['closed', undefined, undefined, amount]);
      } else if (kind === 'claim') {
        assert.ok(payer === partner && amount === partner_owed && amount > 0n && invoice === undefined);
        move(id, partner, amount);
        partner_owed = 0n;
      } else {
        assert.equal(kind, 'direct');
        move(payer, id, amount, BigInt(invoice));
        surplus += amount;
      }
      assert.deepEqual(transfers, [], 'Transfers differ from the agreement');
      const status = { seller, signer, partner, token, levels, deadline, ...totals, seller_owed, partner_owed, last_invoice, closed };
      if (kind !== 'direct') {
        const last = records.pop();
        assert.equal(last?.[0], 'status', 'No contract status for this step');
        assert.deepEqual(readStatus(last[3]), status, 'Contract status differs from the money rule');
      }
      assert.deepEqual(records, expected, 'Contract events differ from the signed sales');
      return { kind, invoice, payer, hash, at, ledger, amount, partner:partnerGot, surplus, status };
    });
    return { name, id, deployment, steps };
  });
  return { token:{ symbol:'USDC', assetIssuer:issuer, networkPassphrase:network }, deals };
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

async function fromHistory(hash, returnValue, events = []) {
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
  assert.equal(Buffer.from(call.value.value).toString('hex'), resultHash(returnValue, events),
    'Contract output differs from the Testnet result for ' + hash);
  return { tx, func:envelope.operations[0].func };
}

async function checkHistory(proof) {
  const contract = id => xdr.ScVal.scvAddress(xdr.ScAddress.scAddressTypeContract(new xdr.ContractId(StrKey.decodeContract(id))));
  // The factory was created with this repository's code, which has no way to replace itself.
  const { func } = await fromHistory(factory.created, contract(factory.id));
  assert.equal(Buffer.from(func.value.executable.wasmHash.value).toString('hex'),
    sha256(readFileSync(new URL('../contracts/factory/prebuilt/factory.wasm', import.meta.url))), 'The factory runs different code');
  const { seller, signer, token, wasmHash } = proof;
  for (const deal of proof.deals) {
    // The deployed code and terms are the ones this repository describes.
    const { func } = await fromHistory(deal.deployment, contract(deal.id)), { partner, levels, deadline } = deal;
    const expected = operations.deploy(seller, { signer, partner, token, levels, deadline, wasmHash }).body.value.hostFunction;
    assert.equal(func.toXdr('base64'), expected.toXdr('base64'), 'Deployed code or terms differ');
    for (const step of deal.steps) {
      const { tx } = await fromHistory(step.hash, xdr.ScVal.scvVoid(), step.events);
      assert.equal(tx.ledger, step.ledger);
      assert.equal(Date.parse(tx.created_at) / 1000, step.at);
    }
  }
}

if (isMain(import.meta.url)) {
  const args = process.argv.slice(2);
  const proof = readAgreements(args.find(s => s !== '--offline'));
  const { deals } = replayAgreements(proof);
  for (const { name, id, steps } of deals) {
    const { sales, partner_total, held, closed } = steps.at(-1).status;
    const whole = n => Number(n) / 1e7;
    console.log(`${name.padEnd(8)} ${id} ${steps.length} steps · sales ${whole(sales)}, partner ${whole(partner_total)}, set aside ${whole(held)}${closed ? ', closed' : ''}`);
  }
  if (!args.includes('--offline')) await checkHistory(proof);
  console.log(args.includes('--offline') ? 'Saved approvals, transfers and contract events all match the money rule.'
    : 'Matched Testnet history too: the factory, deployed code, terms and the result of every recorded transaction.');
}
