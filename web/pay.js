import { BusyError, ChainError, UnsureError, approved, circleIssuer, confirm, friendbot, operations, readAgreement, readLinks, sdk, submit, usdc, wallets } from './chain.js';
import { assetLabel, escape, short } from './common.js';
import { explorer, fmt, tx, units, when } from './picture.js';
import { connect, contractCode, run, savedDeal, secretOf, walletFor } from './session.js';

const root = document.querySelector('#payment');
const $ = selector => root.querySelector(selector);
const page = html => { root.innerHTML = html; };

// The link carries the whole invoice after the #, which browsers never send to a server.
function readBill() {
  const link = new URLSearchParams(location.hash.slice(1));
  const id = link.get('c'), invoice = Number(link.get('n')), amount = units(link.get('a') ?? ''), payer = link.get('w'), signature = link.get('s');
  if (!sdk.StrKey.isValidContract(id ?? '') || !Number.isSafeInteger(invoice) || invoice < 1 || !amount || !signature ||
    (payer && !sdk.StrKey.isValidEd25519PublicKey(payer))) throw new ChainError('This payment link is incomplete. Ask the seller to send it again.');
  return { id, bill:{ invoice, amount, payer, signature } };
}

// Buyers see their own payment. Only the browser that runs the agreement sees the commission.
function receipt({ status, token }, sale, hash, waiting) {
  const ours = secretOf(status.signer);
  document.title = 'Receipt · Billet';
  page(`<h1>${sale.refunded ? 'Refunded' : 'Paid'}</h1>
    <p class="due">${fmt(sale.amount)} ${assetLabel(token)}</p>
    <div class="receipt">${ours || sale.refunded ? `<p class="big">${sale.refunded ? 'The seller sent this money back.' : waiting ? `<b>${fmt(sale.partner)} USDC</b> is waiting for the seller’s partner.` :
      `The seller’s partner got <b>${fmt(sale.partner)} USDC</b> in the same transaction.`}</p>` : ''}
      <dl class="facts"><dt>Invoice</dt><dd class="num">${sale.invoice}</dd><dt>Paid</dt><dd>${when(sale.at)}</dd>
        <dt>From</dt><dd class="num">${escape(short(sale.payer))}</dd><dt>To</dt><dd class="num">${escape(short(status.seller))}</dd>
        <dt>Proof</dt><dd>${tx(hash, 'Transaction on Stellar Expert') || `<a href="${explorer('contract', sale.id)}" target="_blank" rel="noopener">Contract on Stellar Expert</a>`}</dd></dl></div>
    ${ours ? `<p class="row"><a class="button" href="agreement.html?id=${sale.id}">See the agreement</a></p>` : ''}`);
}

async function open() {
  const { id, bill } = readBill();
  const { hash:code } = await contractCode();
  const deal = await readAgreement(id, code), { status, token } = deal;
  const paid = deal.sales.find(s => s.invoice === bill.invoice);
  if (paid) {
    const links = await readLinks(id, paid.at).catch(() => null);
    return receipt(deal, { ...paid, id }, links?.sales[bill.invoice]);
  }
  if (!approved(status.signer, { id, deadline:status.deadline }, bill)) {
    throw new ChainError('The seller hasn’t approved this link, or it was changed. Don’t pay it. Ask the seller for a new one.');
  }
  if (status.closed || Date.now() / 1000 >= status.deadline) throw new ChainError('The deadline for this link has passed. Ask the seller how to pay.');

  // The temporary customer only exists in the browser that made the agreement.
  const customer = savedDeal(id)?.customer, tester = customer && secretOf(customer) && (!bill.payer || bill.payer === customer);
  document.title = `Pay ${fmt(bill.amount)} USDC · Billet`;
  page(`<h1>Pay invoice ${bill.invoice}</h1>
    <p class="due">${fmt(bill.amount)} ${assetLabel(token)}</p>
    <dl class="facts"><dt>Seller</dt><dd><a class="num" href="${explorer('account', status.seller)}" target="_blank" rel="noopener">${escape(status.seller)}</a></dd>
      <dt>Approved</dt><dd>By the seller, for this amount</dd><dt>Pay before</dt><dd>${when(status.deadline)}</dd><dt>USDC issuer</dt><dd class="num">${escape(short(token.assetIssuer))}</dd></dl>
    <div class="pay-ways">${tester ? '<button class="button primary" id="tester">Pay as the test customer</button>' : ''}<button class="button${tester ? '' : ' primary'}" id="own">Pay with Varial</button></div>
    <p id="message" role="status"></p>`);
  const note = $('#message'), asset = usdc(token.assetIssuer);

  async function pay(wallet) {
    if (!wallet) return;
    if (bill.payer && bill.payer !== wallet.address) throw new ChainError(`This link is only for the wallet ${short(bill.payer)}.`);
    if (wallet.address === status.partner) throw new ChainError('The seller’s partner can’t pay for a sale. Use another wallet.');
    const [held] = await wallets([wallet.address], asset);
    if (!held.active) {
      note.textContent = 'Activating your wallet with free Testnet funds…';
      await friendbot(wallet.address);
    }
    if (held.usdc === null) {
      note.textContent = 'Adding this USDC to your wallet…';
      await submit(wallet, operations.trust(asset));
    }
    if ((held.usdc ?? 0n) < bill.amount) {
      if (token.assetIssuer !== circleIssuer) throw new ChainError(`Your wallet holds ${fmt(held.usdc ?? 0n)} of this test USDC and needs ${fmt(bill.amount)}. Open this link in the browser that made the agreement to pay as its test customer.`);
      note.innerHTML = `Your wallet holds ${fmt(held.usdc ?? 0n)} USDC and needs ${fmt(bill.amount)}. Get free test USDC from <a href="https://faucet.circle.com" target="_blank" rel="noopener">Circle’s faucet</a>, then pay again.`;
      return;
    }
    note.textContent = 'Paying on Stellar. This takes about 5 seconds.';
    let sent;
    try { await submit(wallet, operations.pay(id, wallet.address, bill), [], signed => { sent = signed; }); await paidBy(sent.hash); }
    catch (error) { unsettled(error, sent); }
  }
  // Once it's sent, only offer to check that payment. The contract takes each invoice once either way.
  function unsettled(error, sent) {
    if (!sent || !(error instanceof UnsureError || error instanceof BusyError)) throw error;
    $('.pay-ways').innerHTML = '<button class="button primary" id="check">Check again</button>';
    $('#check').onclick = () => run(note, root, async () => {
      note.textContent = 'Checking with Stellar…';
      try { await confirm(sent); await paidBy(sent.hash); }
      catch (error) {
        if (error instanceof UnsureError || error instanceof BusyError) throw new ChainError('Still no answer from Stellar. Try again in a moment.');
        await start();
        $('#message')?.classList.add('problem');
        $('#message')?.append(error.message);
      }
    });
    throw new ChainError('Your payment was sent, but Stellar stopped answering before confirming it. It may have gone through. Check again before you pay another way.');
  }
  async function paidBy(hash) {
    // The payment is confirmed. Give a slow node a few seconds to show its record.
    for (let i = 0; i < 8; i++) {
      const after = await readAgreement(id, code), sale = after.sales.find(s => s.invoice === bill.invoice);
      if (sale) return receipt(after, { ...sale, id }, hash, sale.partner > 0n && after.status.partner_owed > status.partner_owed);
      await new Promise(done => setTimeout(done, 1000));
    }
    note.innerHTML = 'Paid. ' + tx(hash, 'See the transaction');
  }
  if (tester) $('#tester').onclick = () => run(note, root, async () => pay(await walletFor(customer, note)));
  $('#own').onclick = () => run(note, root, async () => pay(await connect(note)));
}

async function start() {
  try { await open(); }
  catch (error) {
    if (!(error instanceof ChainError)) console.error(error);
    page(`<h1>${error instanceof BusyError ? 'This invoice didn’t load' : 'This link can’t be paid'}</h1><p class="lede">${escape(error instanceof ChainError ? error.message : 'Something went wrong. Refresh the page.')}</p>
      <button class="button" id="retry">Try again</button>`);
    $('#retry').onclick = () => location.reload();
  }
}
window.addEventListener('hashchange', () => location.reload());
start();
