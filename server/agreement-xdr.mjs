import { createHash } from 'node:crypto';
import { Address, Contract, Networks, StrKey, encodeMuxedContractAddress, nativeToScVal, xdr } from '@stellar/stellar-sdk';

export function paymentOperation({ treasury }, payer, { invoice, amount, signature }) {
  return new Contract(treasury).call('pay', new Address(payer).toScVal(),
    new Address(encodeMuxedContractAddress(treasury, invoice)).toScVal(),
    nativeToScVal(BigInt(amount), { type:'i128' }), xdr.ScVal.scvBytes(Buffer.from(signature, 'base64')));
}

// Match RetroTreasury's exact signing domain, including the immutable agreement
// and Testnet network ID. The invoice number alone is reusable in another deal.
export function approvalBytes({ treasury, deadline }, invoice, payer, amount) {
  return xdr.ScVal.scvVec([
    nativeToScVal('billet_v1', { type: 'symbol' }),
    xdr.ScVal.scvBytes(createHash('sha256').update(Networks.TESTNET).digest()),
    new Address(treasury).toScVal(), nativeToScVal(BigInt(invoice), { type: 'u64' }),
    new Address(payer).toScVal(), nativeToScVal(BigInt(amount), { type: 'i128' }),
    nativeToScVal(BigInt(deadline), { type: 'u64' }),
  ]).toXdr();
}

export function contractEvents(tx) {
  if (tx.status !== 'SUCCESS') throw new Error('Missing or unsuccessful transaction');
  let events = tx.events.contractEventsXdr.flat();
  if (!events.length) events = tx.resultMetaXdr.value.operations.flatMap(op => op.events ?? []);
  if (!events.length) events = (tx.diagnosticEventsXdr ?? []).filter(e => e.inSuccessfulContractCall).map(e => e.event);
  return events.filter(e => e.type.value === xdr.ContractEventType.contract.value && e.contractId)
    .map(e => ({ contractId: StrKey.encodeContract(e.contractId.value),
      topic: e.body.v0.topics.map(t => t.toXdr('base64')), value: e.body.v0.data.toXdr('base64') }));
}
