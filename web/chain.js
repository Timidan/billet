// Everything Billet reads from or writes to Stellar Testnet. The browser loads
// the SDK bundle as a script. Node scripts and tests import the same version.
const sdk = globalThis.StellarSdk ?? await import('@stellar/stellar-sdk');
const { Address, Asset, Contract, Keypair, Operation, StrKey, TransactionBuilder, nativeToScVal, scValToNative, xdr } = sdk;
export { sdk };

export const passphrase = 'Test SDF Network ; September 2015';
// https://developers.circle.com/stablecoins/usdc-contract-addresses
export const circleIssuer = 'GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5';
export const usdc = issuer => new Asset('USDC', issuer);
export const tokenOf = issuer => usdc(issuer).contractId(passphrase);
export const server = new sdk.rpc.Server('https://soroban-testnet.stellar.org', { timeout:15000 });
export const unit = 10_000_000n;
// This contract creates every agreement. AGENTS.md says how to put it back after a Testnet reset.
export const factory = { id:'CBEIQWM7FCQQTEIX7P6TO4PT75REQ46NRECM4HL4OUDQ4O5IABRKAVI4', created:'c6da6762443d02d15b436bb6cc0a5deb4a6825c337f7e5264811981ae08d3dc3' };

const wait = ms => new Promise(done => setTimeout(done, ms));
const hex = bytes => [...bytes].map(b => b.toString(16).padStart(2, '0')).join('');
const unhex = text => Uint8Array.from(text.match(/../g), b => parseInt(b, 16));
export const sha256 = bytes => hex(sdk.hash(bytes));
const networkId = sdk.hash(new TextEncoder().encode(passphrase));
const base64 = bytes => btoa(String.fromCharCode(...bytes));
const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
const address = id => new Address(id).toScVal();
const i128 = value => nativeToScVal(BigInt(value), { type:'i128' });
const u64 = value => nativeToScVal(BigInt(value), { type:'u64' });
const struct = fields => xdr.ScVal.scvMap(Object.entries(fields).map(([name, val]) =>
  new xdr.ScMapEntry({ key:nativeToScVal(name, { type:'symbol' }), val })));

export class ChainError extends Error {}
export class BusyError extends ChainError {}
// Sent, but nobody knows yet whether it went through.
export class UnsureError extends ChainError {}
const busy = 'Stellar Testnet is busy or out of reach. Try again in a moment.';
const unsure = 'Stellar stopped answering before confirming this, so it may still go through.';
const reasons = {
  2:'This wallet can’t pay this invoice.', 3:'This invoice is already paid.', 4:'The deadline has passed, so this agreement no longer takes payments.',
  5:'The deadline hasn’t passed yet.', 6:'There’s nothing left to claim. Refresh the page.', 8:'This sale was already refunded or doesn’t exist.',
  10:'There isn’t enough USDC in the wallet.', 11:'The USDC issuer has frozen this wallet.', 13:'The wallet being paid isn’t set up for this USDC yet. Its owner can add USDC in their wallet app.',
};
function explain(error) {
  if (error instanceof ChainError) return error;
  const text = String(error?.message ?? error);
  const code = /Error\(Contract, #(\d+)\)/.exec(text)?.[1];
  const reason = reasons[code] ?? (/Error\((Auth|Crypto)|InvalidAction/.test(text) ? 'The contract refused this. Check that the link and wallet belong to this agreement.' :
    /MissingValue/.test(text) ? 'Stellar can’t find Billet’s contract. Try again in a moment. If that doesn’t help, Testnet was reset and this site has to be set up again.' : null);
  return reason ? new ChainError(reason, { cause:error }) : new BusyError(busy, { cause:error });
}

// Reads and signed envelopes are safe to repeat. Stellar accepts an envelope only once.
async function again(request) {
  const started = Date.now();
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await request();
      if (result?.status !== 'TRY_AGAIN_LATER' || attempt === 3) return result;
    } catch (error) {
      const text = String(error?.message ?? error);
      if (attempt === 3 || Date.now() - started > 14000 || /Error\(|not found/i.test(text)) throw error;
    }
    await wait(700 * 2 ** attempt);
  }
}

// A wallet is { address, sign }. `sign` returns the signed transaction.
export const localWallet = secret => {
  const key = Keypair.fromSecret(secret);
  return { address:key.publicKey(), sign:async tx => { tx.sign(key); return tx; } };
};

// `keep` receives the signed transaction before it is sent, so an unknown result can be checked later.
export async function submit(wallet, operations, others = [], keep = () => {}) {
  let signed;
  try {
    const list = [operations].flat();
    const { entries } = await again(() => server.getLedgerEntries(accountKey(wallet.address)));
    if (!entries.length) throw new ChainError('This wallet isn’t active on Stellar Testnet yet.');
    const builder = new TransactionBuilder(new sdk.Account(wallet.address, String(entries[0].val.value.seqNum)),
      { fee:'10000', networkPassphrase:passphrase });
    for (const op of list) builder.addOperation(op);
    let tx = builder.setTimeout(180).build();
    if (tx.operations[0].type === 'invokeHostFunction') {
      const trial = await again(async () => {
        const reply = await server.simulateTransaction(tx);
        if (reply.error) throw new Error(reply.error);
        return reply;
      });
      // Stellar's trial run doesn't count everything a payout writes when the wallet can't receive it.
      // Without this extra room, nobody could close an agreement while its seller's wallet can't take USDC.
      const { instructions, diskReadBytes, writeBytes } = trial.transactionData.build().resources;
      trial.transactionData.setResources(instructions, diskReadBytes, writeBytes + 400).setResourceFee(BigInt(trial.minResourceFee) + 20000n);
      tx = sdk.rpc.assembleTransaction(tx, trial).build();
    }
    for (const other of others) await other.sign(tx);
    tx = await wallet.sign(tx);
    signed = { envelope:tx.toXDR(), hash:hex(tx.hash()), until:Number(tx.timeBounds.maxTime) };
  } catch (error) { throw explain(error); }
  keep(signed);
  return confirm(signed, true);
}

// Send a signed transaction, or send the same one again, and wait for its result.
// Stellar runs it at most once, so this can't pay twice.
export async function confirm({ envelope, hash, until }, first = false) {
  try {
    let lost = 0;
    const sent = await again(async () => {
      lost++;
      const reply = await server.sendTransaction(TransactionBuilder.fromXDR(envelope, passphrase));
      lost--;
      return reply;
    });
    // After a lost reply, a refusal can just mean that the first copy went through.
    if (first && !lost && sent.status === 'ERROR') {
      const type = sent.errorResult?.result?.type;
      throw new ChainError(type === 'txInsufficientBalance' ? 'This wallet needs more Test XLM for network fees.' :
        `Stellar refused this transaction (${type}). No money moved. Refresh the page and try again.`, { cause:type });
    }
    for (let i = 0; i < 90; i++) {
      const result = await again(() => server.getTransaction(hash));
      if (result.status === 'SUCCESS') return { ...result, hash };
      if (result.status === 'FAILED') throw new ChainError('Stellar rejected this transaction, so no money moved. Try again.', { cause:result });
      if (Number(result.latestLedgerCloseTime) > until) {
        throw new ChainError(Number(result.oldestLedgerCloseTime) < until - 180 ? 'That transaction never reached Stellar, so no money moved. You can try again.' :
          'That transaction is too old to look up. Check the sales below before you try again.');
      }
      await wait(1000);
    }
  } catch (error) {
    if (error instanceof ChainError) throw error;
    throw new UnsureError(unsure, { cause:error });
  }
  throw new UnsureError(unsure);
}

export async function friendbot(id) {
  const started = Date.now();
  let problem;
  for (let attempt = 0; attempt < 4 && Date.now() - started < 30000; attempt++) {
    if (attempt) await wait(1500 * attempt);
    try {
      const response = await fetch('https://friendbot.stellar.org/?addr=' + id, { signal:AbortSignal.timeout(20000) });
      problem = null;
      // A lost reply may still have funded the account, so ask the ledger.
      for (let i = 0; i < (response.ok ? 15 : 1); i++) {
        if ((await wallets([id]))[0].active) return;
        await wait(1000);
      }
    } catch (error) { problem = error instanceof ChainError ? error : null; }
  }
  throw problem ?? new ChainError('Stellar’s free Testnet faucet is busy. Wait a minute, then try again.');
}

const accountKey = id => xdr.LedgerKey.account(new xdr.LedgerKeyAccount({ accountId:Keypair.fromPublicKey(id).xdrAccountId() }));
const lineKey = (id, asset) => xdr.LedgerKey.trustline(new xdr.LedgerKeyTrustLine({
  accountId:Keypair.fromPublicKey(id).xdrAccountId(), asset:asset.toTrustLineXdrObject() }));

// Whether each account exists and what it holds. `usdc` is null until it can receive the asset.
export async function wallets(ids, asset) {
  try {
    return await Promise.all(ids.map(async id => {
      const { entries } = await again(() => server.getLedgerEntries(accountKey(id), ...asset ? [lineKey(id, asset)] : []));
      const line = entries.find(e => e.val.type === 'trustline')?.val.value;
      return { active:entries.some(e => e.val.type === 'account'), usdc:line ? line.balance : null };
    }));
  } catch (error) { throw explain(error); }
}

// The approval binds the network, agreement, invoice number, payer (or anyone), amount and deadline.
function approvalBytes({ id, deadline }, { invoice, amount, payer }) {
  return xdr.ScVal.scvVec([
    nativeToScVal('billet_v2', { type:'symbol' }), xdr.ScVal.scvBytes(networkId),
    address(id), u64(invoice), payer ? address(payer) : xdr.ScVal.scvVoid(), i128(amount), u64(deadline),
  ]).toXdr();
}
export const approve = (secret, deal, bill) => ({ ...bill, signature:base64(Keypair.fromSecret(secret).sign(approvalBytes(deal, bill))) });
export function approved(signer, deal, bill) {
  try { return Keypair.fromPublicKey(signer).verify(approvalBytes(deal, bill), bytes(bill.signature)); }
  catch { return false; }
}

// Names and what a sale is for aren't on Stellar. The approval key signs them under a tag of
// their own, so a changed name is caught and this signature can never approve a payment.
function nameBytes(id, invoice, names) {
  return xdr.ScVal.scvVec([
    nativeToScVal('billet_names', { type:'symbol' }), xdr.ScVal.scvBytes(networkId),
    address(id), u64(invoice), ...names.map(name => nativeToScVal(name, { type:'string' })),
  ]).toXdr();
}
export const signNames = (secret, id, invoice, names) => base64(Keypair.fromSecret(secret).sign(nameBytes(id, invoice, names)));
export function namesSigned(signer, id, invoice, names, signature) {
  try { return Keypair.fromPublicKey(signer).verify(nameBytes(id, invoice, names), bytes(signature)); }
  catch { return false; }
}

export const operations = {
  deploy: (seller, { signer, partner, token, levels, deadline, wasmHash }) => new Contract(factory.id).call('create',
    xdr.ScVal.scvBytes(unhex(wasmHash)), address(seller), address(partner), address(token),
    xdr.ScVal.scvVec(levels.map(({ min, bps }) => struct({ bps:nativeToScVal(Number(bps), { type:'u32' }), min:i128(min) }))), u64(deadline),
    xdr.ScVal.scvBytes(StrKey.decodeEd25519PublicKey(signer))),
  pay: (id, payer, { invoice, amount, payer:only, signature }) => new Contract(id).call('pay', address(payer),
    address(sdk.encodeMuxedContractAddress(id, String(invoice))), i128(amount), xdr.ScVal.scvBool(Boolean(only)), xdr.ScVal.scvBytes(bytes(signature))),
  refund: (id, invoice) => new Contract(id).call('refund', u64(invoice)),
  settle: id => new Contract(id).call('settle'),
  claim: (id, payee) => new Contract(id).call('claim', address(payee)),
  setSigner: (id, signer) => new Contract(id).call('set_signer', xdr.ScVal.scvBytes(StrKey.decodeEd25519PublicKey(signer))),
  trust: asset => Operation.changeTrust({ asset }),
};

// An agreement's address comes from its code and terms, but not the approval key, which can change.
// Only the factory can create a contract there, so whatever is there has run that code from the start.
export function agreementId(seller, terms) {
  const { args } = operations.deploy(seller, terms).body.value.hostFunction.value;
  const contractIdPreimage = xdr.ContractIdPreimage.contractIdPreimageFromAddress(new xdr.ContractIdPreimageFromAddress({
    address:new Address(factory.id).toScAddress(), salt:sdk.hash(xdr.ScVal.scvVec(args.slice(0, -1)).toXdr()) }));
  return StrKey.encodeContract(sdk.hash(xdr.HashIdPreimage.envelopeTypeContractId(new xdr.HashIdPreimageContractId({ networkId, contractIdPreimage })).toXdr()));
}

// Contract code is shared. Only the first agreement after a Testnet reset has to upload it.
export async function ensureCode(wallet, wasm, note = () => {}) {
  const wasmHash = sha256(wasm);
  const key = xdr.LedgerKey.contractCode(new xdr.LedgerKeyContractCode({ hash:new xdr.Hash(unhex(wasmHash)) }));
  const { entries, latestLedger } = await again(() => server.getLedgerEntries(key)).catch(error => { throw explain(error); });
  if (!(entries[0]?.liveUntilLedgerSeq > latestLedger + 1000)) {
    note();
    await submit(wallet, Operation.uploadContractWasm({ wasm }));
  }
  return wasmHash;
}

export const native = raw => scValToNative(typeof raw === 'string' ? xdr.ScVal.fromXdr(raw, 'base64') : raw);
// Contract values with plain field types: numbers for time, a G address for the approval key.
export const readStatus = s => ({ ...s, signer:StrKey.encodeEd25519PublicKey(s.signer), deadline:Number(s.deadline), last_invoice:Number(s.last_invoice) });
const recordKey = (id, name, of) => xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({ contract:new Address(id).toScAddress(),
  key:xdr.ScVal.scvVec([nativeToScVal(name, { type:'symbol' }), of]), durability:xdr.ContractDataDurability.persistent }));

// Read the agreement straight from the contract's storage. It must run Billet's code. Its address must
// match too, or anyone could store made-up figures and then switch to Billet's code.
// `wanted` is true for every sale, one invoice number, or false for just the terms and totals.
export async function readAgreement(id, wasmHash, wanted = true) {
  if (!StrKey.isValidContract(id ?? '')) throw new ChainError('This agreement link is incomplete. Ask for the full link.');
  try {
    const { entries, latestLedger:ledger } = await again(() => server.getLedgerEntries(new Contract(id).getFootprint()));
    const instance = entries[0]?.val.contractData.val.instance;
    if (!instance) throw new ChainError('No agreement here. Stellar resets Testnet now and then, which clears old agreements.');
    const code = instance.executable.wasmHash?.value;
    if (!code || hex(code) !== wasmHash) throw new ChainError('This contract isn’t the Billet version used by this site, so its numbers can’t be trusted here. Agreements made with an earlier version of Billet don’t open here.');
    const status = readStatus(scValToNative(instance.storage.find(({ key }) => scValToNative(key)[0] === 'Status').val));
    if (agreementId(status.seller, { ...status, wasmHash }) !== id) throw new ChainError('This agreement wasn’t made with this version of Billet, so it can’t be trusted.');
    if (!wanted) return { id, status };
    const [token, sales] = await Promise.all([readToken(status.token, id), readSales(id, status.last_invoice, wanted)]);
    return { id, status, token, sales, ledger };
  } catch (error) { throw explain(error); }
}

async function readToken(id, holder) {
  const { entries } = StrKey.isValidContract(id) ? await again(() => server.getLedgerEntries(new Contract(id).getFootprint(), recordKey(id, 'Balance', address(holder)))) : { entries:[] };
  const values = entries.map(({ val }) => val.contractData.val), balance = values.find(val => !val.instance);
  const name = values.find(val => val.instance)?.instance.storage?.map(({ key, val }) => [scValToNative(key), val]).find(([key]) => key === 'METADATA');
  const [code, issuer] = name ? scValToNative(name[1]).name.split(':') : [];
  // Only a genuine Stellar asset has this address, whatever the contract calls itself.
  if (!issuer || code !== 'USDC' || new Asset(code, issuer).contractId(passphrase) !== id) throw new ChainError('This agreement uses a token Billet doesn’t know.');
  // The contract's figures don't show what an issuer took back, so ask the token. It has no record
  // before the first sale, so ask the issuer's account then. A buyer should know before paying.
  const { authorized, clawback } = balance ? scValToNative(balance) : { authorized:true, clawback:
    (await again(() => server.getLedgerEntries(accountKey(issuer)))).entries[0]?.val.value.flags & sdk.AuthClawbackEnabledFlag };
  if (clawback || !authorized) throw new ChainError('The issuer of this USDC has frozen this agreement’s money, or can take it back.');
  return { symbol:code, assetIssuer:issuer, networkPassphrase:passphrase };
}

// Sales are listed up to this invoice number. The seller picks the numbers, so the page says when some are higher.
export const lastListed = 9999;
async function readSales(id, last, wanted) {
  const chunks = wanted !== true ? [[wanted]] : Array.from({ length:Math.ceil((Math.min(last, lastListed) + 1) / 200) }, (_, c) =>
    Array.from({ length:Math.min(200, last + 1 - c * 200) }, (_, i) => c * 200 + i));
  const pages = await Promise.all(chunks.map(ns => again(() => server.getLedgerEntries(...ns.map(n => recordKey(id, 'Sale', u64(n)))))));
  return pages.flatMap(({ entries }) => entries.map(({ val }) => ({ ...scValToNative(val.contractData.val),
    invoice:Number(scValToNative(val.contractData.key)[1]) }))).map(s => ({ ...s, at:Number(s.at) }))
    .sort((a, b) => a.at - b.at || a.invoice - b.invoice);
}

// Transaction links for the last week or so. The contract itself keeps everything else.
export async function readLinks(id, since) {
  const { latestLedger, oldestLedger, latestLedgerCloseTime } = await again(() => server.getHealth());
  const back = Math.ceil((Number(latestLedgerCloseTime) - since) / 4) + 20;
  const links = { sales:{}, refunds:{}, closed:null };
  let position = { startLedger:Math.max(oldestLedger + 20, latestLedger - Math.max(20, back)) };
  for (let page = 0; page < 30; page++) {
    const { events, cursor } = await again(() => server.getEvents({ ...position, limit:200, filters:[{ type:'contract', contractIds:[id] }] }));
    for (const { topic, txHash } of events) {
      const [name, invoice] = topic.map(native);
      if (name === 'sale') links.sales[invoice] = txHash;
      if (name === 'refund') links.refunds[invoice] = txHash;
      if (name === 'closed') links.closed = txHash;
    }
    // The cursor holds the ledger in its upper 32 bits.
    if (!cursor || Number(BigInt(cursor.split('-')[0]) >> 32n) >= latestLedger - 1) break;
    position = { cursor };
  }
  return links;
}

// One faucet call funds the rest of the cast in a single transaction. All keys are throwaway Testnet keys.
export async function openTrial({ levels, deadline, wasm }, step, keep) {
  const [seller, partner, customer, issuer, signer] = Array.from({ length:5 }, () => Keypair.random());
  const by = key => localWallet(key.secret());
  const asset = usdc(issuer.publicKey()), token = asset.contractId(passphrase);
  const cast = { seller:seller.publicKey(), partner:partner.publicKey(), customer:customer.publicKey(), signer:signer.publicKey() };
  keep([seller, partner, customer, signer]);
  step(0);
  await friendbot(cast.seller);
  step(1);
  const float = String((levels.at(-1).min * 10n > 10000n * unit ? levels.at(-1).min * 10n : 10000n * unit) / unit);
  await submit(by(seller), [
    ...[partner, customer, issuer].map(key => Operation.createAccount({ destination:key.publicKey(), startingBalance:'500' })),
    ...[seller, partner, customer].map(key => Operation.changeTrust({ asset, source:key.publicKey() })),
    ...[seller, customer].map(key => Operation.payment({ destination:key.publicKey(), asset, amount:float, source:issuer.publicKey() })),
  ], [partner, customer, issuer].map(by));
  step(2);
  const [deployed] = await Promise.all([
    ensureCode(by(seller), wasm).then(wasmHash => submit(by(seller),
      operations.deploy(cast.seller, { ...cast, token, levels, deadline, wasmHash }))),
    submit(by(issuer), Operation.createStellarAssetContract({ asset })),
  ]);
  return { id:native(deployed.returnValue), hash:deployed.hash, ...cast };
}
