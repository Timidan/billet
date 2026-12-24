import { BusyError, ChainError, UnsureError, approved, circleIssuer, confirm, friendbot, namesSigned, operations, readAgreement, readLinks, sdk, submit, usdc, wallets } from './chain.js';
import { assetLabel, escape, short } from './common.js';
import { explorer, fmt, tx, units, when } from './picture.js';
import { connect, contractCode, keepPending, pendingOn, run, savedDeal, secretOf, walletFor } from './session.js';

const root = document.querySelector('#payment');
const $ = selector => root.querySelector(selector);
const page = html => { root.innerHTML = html; };
const typed = name => `<bdi>${escape(name)}</bdi>`;
const source = (seller, item) => seller || item ? `<dt>${seller && item ? 'Name and item' : seller ? 'Name' : 'Item'}</dt><dd>Typed by whoever made this link</dd>` : '';

// The link carries the whole invoice after the #, which browsers never send to a server.
function readBill() {
  const link = new URLSearchParams(location.hash.slice(1));
  const id = link.get('c'), invoice = Number(link.get('n')), amount = units(link.get('a') ?? ''), payer = link.get('w'), signature = link.get('s');
  if (!sdk.StrKey.isValidContract(id ?? '') || !Number.isSafeInteger(invoice) || invoice < 1 || !amount || !signature ||
    (payer && !sdk.StrKey.isValidEd25519PublicKey(payer))) throw new ChainError('This payment link is incomplete. Ask the seller to send it again.');
  return { id, bill:{ invoice, amount, payer, signature }, names:[link.get('f') ?? '', link.get('i') ?? ''], signed:link.get('t') ?? '' };
}

// A sent payment is remembered until its result is known, so a reload checks it instead of asking for the money again.
const slot = (id, invoice) => id + '/' + invoice;
function remember(key, sent) {
  try { if (sent || pendingOn(key)) keepPending(key, sent); }
  catch { /* This browser saves nothing. Paying still works. */ }
}

// Buyers see their own payment. Only the browser that runs the agreement sees the commission.
// `waiting` is known right after paying. Opened again, the receipt can't tell when the partner got it.
function receipt({ status, token }, sale, hash, [seller, item], waiting) {
  remember(slot(sale.id, sale.invoice));
  const ours = secretOf(status.signer), card = sale.payer === status.seller;
  document.title = 'Receipt · Billet';
  page(`<h1>${sale.refunded ? card ? 'Marked as refunded' : 'Refunded' : 'Paid'}${seller ? (sale.refunded ? ' by ' : ' to ') + typed(seller) : ''}</h1>
    ${item ? `<p class="lede">${typed(item)}</p>` : ''}
    <p class="due">${fmt(sale.amount)} ${assetLabel(token)}</p>
    <div class="receipt">${ours || sale.refunded ? `<p class="big">${sale.refunded ? card ? 'The seller took this payment outside Billet. This refund moved no money here.' : 'The seller sent this money back.' : waiting ? `<b>${fmt(sale.partner)} USDC</b> is waiting for the seller’s partner.` :
      `The seller’s partner ${waiting === undefined ? 'earned' : 'got'} <b>${fmt(sale.partner)} USDC</b> ${waiting === undefined ? 'from this sale' : 'in the same transaction'}.`}</p>` : ''}
      <dl class="facts"><dt>Invoice</dt><dd class="num">${sale.invoice}</dd><dt>Paid</dt><dd>${when(sale.at)}</dd>
        <dt>From</dt><dd class="num">${escape(short(sale.payer))}</dd><dt>To</dt><dd class="num">${escape(short(status.seller))}</dd>${source(seller, item)}
        <dt>Proof</dt><dd>${tx(hash, 'Transaction on Stellar Expert') || `<a href="${explorer('contract', sale.id)}" target="_blank" rel="noopener">Contract on Stellar Expert</a>`}</dd></dl></div>
    ${ours ? `<p class="row"><a class="button" href="agreement.html?id=${sale.id}">See the agreement</a></p>` : ''}`);
}

async function open() {
  const { id, bill, names, signed } = readBill();
  const { hash:code } = await contractCode();
  const deal = await readAgreement(id, code, bill.invoice), { status, token } = deal;
  // The names come from the link, so show them only if the seller's key signed them for this
  // invoice and they are no longer than the forms allow.
  const named = names.some(Boolean), sure = named && names.every(name => name.length <= 60) && namesSigned(status.signer, id, bill.invoice, names, signed);
  const [seller, item] = sure ? names : ['', ''];
  // After the seller replaces a lost key, an invoice number can be used again for another sale.
  const paid = deal.sales.find(s => s.invoice === bill.invoice && s.amount === bill.amount);
  if (paid) {
    const links = await readLinks(id, paid.at).catch(() => null);
    return receipt(deal, { ...paid, id }, links?.[paid.refunded ? 'refunds' : 'sales'][bill.invoice], [seller, item]);
  }
  if (named !== sure || !approved(status.signer, { id, deadline:status.deadline }, bill)) {
    throw new ChainError('The seller hasn’t approved this link, or it was changed. Don’t pay it. Ask the seller for a new one.');
  }
  if (status.closed || Date.now() / 1000 >= status.deadline) throw new ChainError('The deadline for this link has passed. Ask the seller how to pay.');

  // A test agreement's USDC can't be bought, and its customer only exists in the browser that made it.
  const customer = savedDeal(id)?.customer, tester = customer && secretOf(customer) && (!bill.payer || bill.payer === customer);
  document.title = `Pay ${fmt(bill.amount)} USDC · Billet`;
  page(`<h1>Pay ${seller ? typed(seller) : 'invoice ' + bill.invoice}</h1>
    ${item ? `<p class="lede">${typed(item)}</p>` : ''}
    <p class="due">${fmt(bill.amount)} ${assetLabel(token)}</p>
    <div class="pay-ways">${token.assetIssuer === circleIssuer ? '<button class="button primary" id="own">Pay with Varial</button>' :
      tester ? '<button class="button primary" id="tester">Pay as the test customer</button>' : '<p>This is a test agreement. To pay, open this link in the browser that made it.</p>'}</div>
    <p id="message" role="status"></p>
    <dl class="facts">${seller ? `<dt>Invoice</dt><dd class="num">${bill.invoice}</dd>` : ''}<dt>Pay before</dt><dd>${when(status.deadline)}</dd>
      <dt>Seller</dt><dd><a class="num" href="${explorer('account', status.seller)}" target="_blank" rel="noopener">${escape(short(status.seller))}</a></dd>${source(seller, item)}
      <dt>Approved</dt><dd>By the seller, for this amount</dd><dt>USDC issuer</dt><dd class="num">${escape(short(token.assetIssuer))}</dd></dl>`);
  const note = $('#message'), asset = usdc(token.assetIssuer), key = slot(id, bill.invoice), unclear = error => error instanceof UnsureError || error instanceof BusyError;

  async function pay(wallet) {
    if (!wallet) return;
    if (bill.payer && bill.payer !== wallet.address) throw new ChainError(`This link is only for the wallet ${short(bill.payer)}.`);
    if (wallet.address === status.partner) throw new ChainError('The seller’s partner can’t pay for a sale. Switch accounts in Varial and try again.');
    if (wallet.address === status.seller) throw new ChainError('This is the seller’s own wallet. Switch accounts in Varial to pay as a customer.');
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
      note.innerHTML = `Your wallet holds ${fmt(held.usdc ?? 0n)} USDC and needs ${fmt(bill.amount)}. Get free test USDC from <a href="https://faucet.circle.com" target="_blank" rel="noopener">Circle’s faucet</a>, 20 at a time, then pay again.`;
      return;
    }
    note.textContent = 'Paying on Stellar. This usually takes 5 to 10 seconds.';
    let sent;
    try { await submit(wallet, operations.pay(id, wallet.address, bill), [], signed => { sent = signed; remember(key, sent); }); await paidBy(sent.hash); }
    catch (error) {
      // It may be paid after all, from another tab or before a reload. Then show the receipt.
      const now = await readAgreement(id, code, bill.invoice).catch(() => null);
      if (now?.sales[0]?.amount === bill.amount) return start();
      if (!sent || !unclear(error)) { remember(key); throw error; }
      onlyCheck(sent);
      throw new ChainError('Your payment was sent, but Stellar stopped answering before confirming it. It may have gone through. Check again before you pay another way.');
    }
  }
  // Once it's sent, only offer to check that payment. The contract takes each invoice once either way.
  function onlyCheck(sent) {
    $('.pay-ways').innerHTML = '<button class="button primary" id="check">Check again</button>';
    $('#check').onclick = () => run(note, root, async () => {
      note.textContent = 'Checking with Stellar…';
      try { await confirm(sent); await paidBy(sent.hash); }
      catch (error) {
        if (unclear(error)) throw new ChainError('Still no answer from Stellar. Try again in a moment.');
        remember(key);
        await start();
        $('#message')?.classList.add('problem');
        $('#message')?.append(error.message);
      }
    });
  }
  async function paidBy(hash) {
    // The payment is confirmed. Give a slow node a few seconds to show its record.
    for (let i = 0; i < 8; i++) {
      const after = await readAgreement(id, code, bill.invoice).catch(error => { if (error instanceof BusyError) throw error; });
      if (!after) break;
      const sale = after.sales.find(s => s.invoice === bill.invoice);
      if (sale) return receipt(after, { ...sale, id }, hash, [seller, item], sale.partner > 0n && after.status.partner_owed > status.partner_owed);
      await new Promise(done => setTimeout(done, 1000));
    }
    $('.pay-ways').remove();
    note.innerHTML = 'Paid. ' + tx(hash, 'See the transaction');
  }
  $('#tester')?.addEventListener('click', () => run(note, root, async () => pay(await walletFor(customer, note))));
  $('#own')?.addEventListener('click', () => run(note, root, async () => pay(await connect(note))));
  if (pendingOn(key)) { onlyCheck(pendingOn(key)); $('#check').click(); }
}

async function start() {
  try { await open(); }
  catch (error) {
    const known = error instanceof ChainError;
    if (!known) console.error(error);
    page(`<h1>${error instanceof BusyError ? 'This invoice didn’t load' : 'This link can’t be paid'}</h1><p class="lede">${escape(known ? error.message : 'Something went wrong. Refresh the page.')}</p>
      ${!known || error instanceof BusyError ? '<button class="button" id="retry">Try again</button>' : ''}`);
    $('#retry')?.addEventListener('click', () => location.reload());
  }
}
window.addEventListener('hashchange', () => location.reload());
start();
