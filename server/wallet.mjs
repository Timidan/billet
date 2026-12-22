import { Asset, Keypair, Networks, Operation, StrKey, TransactionBuilder, xdr } from '@stellar/stellar-sdk';
import { broadcast, deposit, pendingPayment, prepare, sendPayment, server } from './testnet.mjs';

// Only the default demo's disposable issuer qualifies for free test tokens.
export function demoAsset(config) {
  if (config.symbol !== 'USDC' || !config.issuer || !config.transactions?.some(t => t.step === 'Issue USDC')) return null;
  const asset = new Asset(config.symbol, config.issuer);
  return asset.contractId(Networks.TESTNET) === config.token ? asset : null;
}

// Read both keys together so an RPC failure never looks like a missing account.
async function setupNeeded(config, payer, due) {
  const accountId = Keypair.fromPublicKey(payer).xdrAccountId();
  const keys = [xdr.LedgerKey.account(new xdr.LedgerKeyAccount({accountId}))];
  const asset = demoAsset(config);
  if (asset) {
    keys.push(xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({accountId, asset:asset.toTrustLineXdrObject()})));
  }
  const {entries} = await server.getLedgerEntries(...keys);
  if (!entries.some(e => e.val.type === 'account')) return {setup:'activate'};
  if (keys.length === 1) return {};
  const line = entries.find(e => e.val.type === 'trustline')?.val.value;
  if (!line) return {setup:'trust', asset};
  const missing = due - line.balance;
  if (missing > 100_0000000n) throw new Error('The demo supplies up to 100 Test USDC. Add funds from the invoice issuer.');
  return missing > 0n ? {setup:'fund', asset, missing} : {};
}

// Only relay the exact single-operation Testnet transaction reviewed by the wallet.
export function walletCheckout(db, config, readInvoice, topUp) {
  const offers = new Map();
  return async function checkout(path, input) {
    const { destination, payer, expectedPaid } = input;
    if (config.network !== Networks.TESTNET || !StrKey.isValidEd25519PublicKey(payer) ||
        !StrKey.isValidMuxedContract(destination)) throw new Error('Use a Stellar Testnet account and invoice.');
    const bill = await readInvoice(destination);
    if (!bill || bill.paid !== expectedPaid || BigInt(bill.paid) >= BigInt(bill.amount_due)) {
      throw new Error('This balance changed. Refresh the invoice before signing.');
    }
    if (bill.pending) throw new Error('Payment pending. Wait for the receipt before retrying.');
    for (const [hash, offer] of offers) if (offer.expiry <= Date.now() / 1000) offers.delete(hash);
    if (path === '/api/wallet/prepare' || path === '/api/wallet/setup') {
      const due = BigInt(bill.amount_due) - BigInt(bill.paid);
      const {setup, asset, missing} = input.wallet === true ? await setupNeeded(config, payer, due) : {};
      if (path === '/api/wallet/setup') {
        if (!setup || setup !== input.setup || setup === 'trust') throw new Error('Wallet balance changed. Reconnect to check it.');
        const result = setup === 'activate' ? await server.fundAddress(payer, 'https://friendbot.stellar.org') :
          await topUp(payer, asset, (Number(missing) / 1e7).toFixed(7));
        return {hash:result.txHash};
      }
      if (setup === 'activate' || setup === 'fund') return {setup, amount:missing?.toString()};
      const op = setup === 'trust' ? Operation.changeTrust({asset}) :
        deposit(config, payer, destination, due);
      let tx;
      // First-time wallet setup can take longer than an invoice quote.
      try { tx = setup === 'trust' ? await prepare(payer, op, true, 30 * 60) : await prepare(payer, op); }
      catch { throw new Error('Could not prepare payment. Check Testnet funds, the asset issuer and your XLM fee balance.'); }
      const hash = Buffer.from(tx.hash()).toString('hex'), expiry = Number(tx.timeBounds.maxTime);
      offers.set(hash, { destination, payer, expectedPaid, expiry, setup });
      return { xdr:tx.toXDR(), hash, expiry, fee:String(tx.fee), setup };
    }
    const tx = TransactionBuilder.fromXDR(input.signedXdr, Networks.TESTNET);
    const hash = Buffer.from(tx.hash()).toString('hex'), offer = offers.get(hash);
    if (!offer || offer.destination !== destination || offer.payer !== payer || offer.expectedPaid !== expectedPaid ||
        tx.source !== payer || tx.signatures.length !== 1 ||
        !Keypair.fromPublicKey(payer).verify(tx.hash(), tx.signatures[0].signature)) {
      throw new Error('The signature or payment differs from the review, or it expired. Prepare it again.');
    }
    offers.delete(hash);
    if (offer.setup === 'trust') {
      // A trustline enables receipt of the asset. It never settles or locks an invoice.
      await broadcast(tx);
      return { hash };
    }
    try {
      const result = await sendPayment(db, destination, tx);
      if (result.txHash !== hash) throw new Error('Payment hash mismatch');
    } catch {
      // A lost response is not a failed payment. The durable pending row gates a fresh attempt.
      if (await pendingPayment(db, destination) !== hash) throw new Error('Payment failed. Refresh before retrying.');
    }
    return { hash };
  };
}
