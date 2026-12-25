import { BusyError, ChainError, UnsureError, approve, circleIssuer, confirm, friendbot, lastListed, operations, readAgreement, readLinks, sdk, signNames, submit, usdc, wallets } from './chain.js';
import { nextLevel, sell } from './commission.js';
import { assetLabel, decimal, escape, qrSvg, short } from './common.js';
import { examples, explorer, fmt, percent, picture, recorded, still, termsText, titleOf, tx, unit, units, when, you } from './picture.js';
import { ask, connect, contractCode, copy, isWorking, keepDeal, keepKeys, keepPending, nextInvoice, pendingOn, run, savedDeal, secretOf, walletFor } from './session.js';

const root = document.querySelector('#agreement');
const $ = selector => root.querySelector(selector);
const query = new URLSearchParams(location.search);
const names = { seller:you, partner:{ seller:'The seller', partner:'You' }, reader:{ seller:'The seller', partner:'The partner' } };
const lower = name => name[0].toLowerCase() + name.slice(1);

// One page for a live agreement and for a recorded one. `view` is who is reading.
let view, paint;
function layout(deal, heading, rename = '', controls = '') {
  const { levels, seller, partner } = deal.status, who = names[view];
  document.title = heading + ' · Billet';
  root.innerHTML = `<div class="title-row"><div class="row"><h1>${escape(heading)}</h1>${rename}</div><div class="row">${controls}</div></div>
    <p class="lede">${termsText(levels, who.partner)} <span id="until"></span></p>
    <div class="split"><div><p id="story" role="status"></p><div class="row" id="act"></div><p id="note" role="status"></p><div id="more"></div></div>
      <div class="live" id="picture"></div></div>
    <section><div class="title-row"><h2>Sales and payouts</h2><button class="link" id="csv">Download CSV</button></div>
      <div class="scroll"><table><thead><tr><th scope="col">Sale</th><th scope="col">Amount</th><th scope="col">Commission</th><th scope="col">Proof</th></tr></thead><tbody></tbody></table></div></section>
    <section><h2>Check it yourself</h2><dl class="facts">
      <dt>Contract</dt><dd><a class="num" href="${explorer('contract', deal.id)}" target="_blank" rel="noopener">${deal.id}</a></dd>
      <dt>${who.seller}</dt><dd><a class="num" href="${explorer('account', seller)}" target="_blank" rel="noopener">${escape(seller)}</a></dd>
      <dt>${who.partner}</dt><dd><a class="num" href="${explorer('account', partner)}" target="_blank" rel="noopener">${escape(partner)}</a></dd>
      <dt>Money</dt><dd>${assetLabel(deal.token)} issued by <span class="num">${escape(short(deal.token.assetIssuer))}</span></dd></dl></section>`;
  paint = picture($('#picture'), { names:who });
}

function story(title, detail = '') {
  $('#story').replaceChildren(Object.assign(document.createElement('strong'), { textContent:title }), detail);
}
function next(status) {
  const who = names[view], level = nextLevel(status.levels, status.sales);
  if (!level) return [`${percent(status.levels.at(-1).bps)} on every sale. Every target is reached.`, `${who.partner} earned ${fmt(status.partner_total)} USDC in total.`];
  const due = level.min - status.sales;
  const pays = sell(status.levels, status, due).partner_total - status.partner_total;
  // After a refund, the partner can already have more than the next target pays.
  return [`${fmt(due)} USDC to go to ${percent(level.bps)}.`, !pays ? `${who.partner} already got the commission for those sales.` : `The sale that gets there pays ${lower(who.partner)} ${fmt(pays)} USDC.${status.held ? ` ${fmt(status.held)} is already set aside.` : status.sales ? ' That sale would cover it, so nothing is set aside yet.' : ''}`];
}

function table(rows) {
  $('tbody').innerHTML = rows.map(({ type, label, note, payer, at, amount, partner, proof, off, invoice, refundable }) => `<tr${off ? ' class="off"' : ''}>
    <td>${label}<small>${note ?? when(at)}${payer ? ' from ' + escape(short(payer)) : ''}</small></td><td data-name="${type === 'sale' ? 'Paid' : 'Amount'}">${amount === null ? '' : fmt(amount)}</td><td data-name="Commission">${partner ? fmt(partner) : partner === 0n ? '0' : ''}</td>
    <td>${proof}${refundable ? ` <button class="link" data-refund="${invoice}">Refund</button>` : ''}</td></tr>`).join('') ||
    '<tr><td colspan="4">No sales yet.</td></tr>';
}
function download(rows, id) {
  const lines = [['sale', 'date', 'type', 'customer', 'amount_usdc', 'commission_usdc', 'transaction'],
    ...rows.map(r => [r.invoice ?? '', r.at ? new Date(r.at * 1000).toISOString() : '', r.type, r.payer ?? '', r.amount === null ? '' : decimal(r.amount), r.partner === null ? '' : decimal(r.partner), r.hash ?? ''])];
  const link = Object.assign(document.createElement('a'), { download:`billet-${id.slice(0, 8)}.csv`,
    href:URL.createObjectURL(new Blob([lines.map(l => l.join(',')).join('\r\n') + '\r\n'], { type:'text/csv' })) });
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/* A recorded agreement, played back one transaction at a time. */
async function showRecorded(name) {
  const { token, deals } = await recorded();
  const deal = deals.find(d => d.name === name);
  if (!deal) throw new ChainError('There’s no recorded agreement with that name.');
  view = 'reader';
  const { steps } = deal;
  layout({ id:deal.id, token, status:steps[0].status }, examples[name][0]);
  $('#until').textContent = `${name === 'levels' ? examples[name][1] + ' ' : ''}Recorded on Testnet, ${when(steps[0].at)}.`;
  $('#story').className = 'replay';
  $('#act').innerHTML = '<button class="button" id="replay">Play again</button><a class="button primary" href="new.html">Create your own</a>';
  const told = ({ kind, amount, partner, status }) => ({
    sale:[`A ${fmt(amount)} USDC sale ${status.partner_owed ? 'earned' : 'paid'} the partner ${fmt(partner)}.`, status.partner_owed ? 'The partner’s wallet couldn’t receive it, so it’s waiting for them.' : next(status).join(' ')],
    refund:[`The seller refunded a ${fmt(amount)} USDC sale.`, 'The partner kept what they were paid. The next sales make it up first.'],
    direct:[`${fmt(amount)} USDC arrived without an approved link.`, 'It doesn’t count as a sale. Both sides must agree to return it.'],
    close:[`The deadline passed. ${fmt(amount)} went back to the seller.`, 'Nothing is left set aside.'],
    claim:[`The partner claimed the ${fmt(amount)} USDC that was waiting.`, ''],
  })[kind];
  const row = s => ({ ...s, type:s.kind, proof:tx(s.hash), partner:['sale', 'claim'].includes(s.kind) ? s.kind === 'claim' ? null : s.partner : null,
    invoice:['sale', 'refund'].includes(s.kind) ? s.invoice : null, payer:s.kind === 'close' ? null : s.payer,
    label:{ sale:`Sale ${s.invoice}`, refund:`Refund of sale ${s.invoice}`, direct:'Not a sale', close:'Closed', claim:'Claimed by the partner' }[s.kind] });
  let timer;
  const show = (i, play) => {
    paint(steps[i].status, steps[i].status.levels, play);
    story(...told(steps[i]));
    table(steps.slice(0, i + 1).map(row).reverse());
    if (i < steps.length - 1) timer = setTimeout(() => show(i + 1, true), 2200);
  };
  const play = () => { clearTimeout(timer); show(still.matches ? steps.length - 1 : 0, false); };
  $('#replay').onclick = play;
  $('#csv').onclick = () => download(steps.map(row), deal.id);
  play();
}

// Said on the button itself, so nothing on the page moves.
async function waiting(button, work) {
  const label = button.textContent;
  button.style.minWidth = `${button.getBoundingClientRect().width}px`;
  button.textContent = 'Wait…';
  try { return await work(); } finally { button.textContent = label; }
}

/* A live agreement, read from the contract. */
async function showLive(id) {
  const { hash } = await contractCode();
  let deal = await readAgreement(id, hash), latest;
  const links = { sales:{}, refunds:{}, closed:null };
  const mine = () => savedDeal(id)?.role === 'seller';
  const trial = () => Boolean(secretOf(deal.status.seller));
  view = query.get('as') === 'partner' ? 'partner' : mine() ? 'seller' : 'reader';
  const over = () => Date.now() / 1000 >= deal.status.deadline;

  function rows() {
    const items = view === 'seller' && savedDeal(id)?.items || {}, contract = `<a class="tx" href="${explorer('contract', id)}" target="_blank" rel="noopener">Contract</a>`;
    const others = deal.status.last_invoice > lastListed ? [{ type:'other sales', label:'Other sales', note:`Numbered ${(lastListed + 1).toLocaleString('en-US')} or higher, so not listed`, proof:contract, partner:null,
      amount:deal.sales.reduce((left, s) => s.refunded ? left : left - s.amount, deal.status.sales) }] : [];
    return deal.sales.flatMap(s => {
      const item = items[s.invoice];
      const sale = { ...s, type:'sale', label:`Sale ${s.invoice}${item ? ': ' + escape(item) : ''}`, hash:links.sales[s.invoice], proof:tx(links.sales[s.invoice]) || contract,
        payer:s.payer === deal.status.seller ? null : s.payer, off:s.refunded,
        refundable:view === 'seller' && !pendingOn(id) && !s.refunded && !over() && !deal.status.closed };
      if (s.payer === deal.status.seller) sale.label += ', paid by card';
      if (s.refunded) sale.label += ', refunded';
      if (s.refunded && links.refunds[s.invoice]) sale.proof += ' ' + tx(links.refunds[s.invoice], 'Refund transaction');
      return [sale];
    }).reverse().concat(others);
  }

  function render(play = false, keep = false) {
    const { status } = deal, who = names[view];
    const ended = over() || status.closed;
    paint(status, status.levels, play);
    $('#until').textContent = `${ended ? 'The deadline was' : 'The deadline is'} ${when(status.deadline)}.`;
    const waiting = pendingOn(id);
    if (waiting) {
      story(`${doing(waiting.what)} isn’t confirmed yet.`, 'This page hasn’t seen the result yet. It may have gone through, so check before you do anything else here.');
      $('#act').innerHTML = '<button class="button primary" data-do="check">Check again</button>';
      $('#more').innerHTML = '';
      return table(rows());
    }
    const owed = view === 'partner' ? status.partner_owed : view === 'seller' ? status.seller_owed : 0n;
    if (owed) story(`${fmt(owed)} USDC is waiting for you.`, 'Your wallet couldn’t receive it. Claim it, and your wallet is set up for USDC first.');
    else if (latest) story(...latest);
    else if (status.closed) story('This agreement is closed.', `${who.seller} got ${fmt(status.seller_total - status.seller_owed)} USDC${status.seller_owed ? ` and can claim ${fmt(status.seller_owed)} more` : ''}. ${who.partner} earned ${fmt(status.partner_total)}.`);
    else if (over()) story('The deadline has passed.', status.held ? `The ${fmt(status.held)} USDC set aside goes back to ${lower(who.seller)}. Anyone can release it.` : 'Nothing is set aside.');
    else story(...next(status));
    if (view === 'seller' && status.partner_owed) $('#story').append(` ${fmt(status.partner_owed)} USDC is waiting because your partner’s wallet couldn’t receive it. They can claim it from the partner’s link.`);
    $('#act').innerHTML = (owed ? `<button class="button primary" data-do="claim">Claim ${fmt(owed)} USDC</button>` : '') +
      (over() && !status.closed && status.held ? '<button class="button primary" data-do="close">Close and release</button>' : '');
    if (!keep || ended) selling(view === 'seller' && !ended);
    table(rows());
  }

  function selling(open) {
    const box = $('#more');
    if (!open) {
      box.innerHTML = view === 'reader' && !over() ? '<p class="row"><button class="link" data-do="mine">I’m the seller</button></p>' : '';
      return;
    }
    if (!secretOf(deal.status.signer)) {
      box.innerHTML = `<div class="act"><h2>This browser can’t approve sales</h2><p>The approval key is in another browser, or was lost. You can replace it here with your wallet. Unpaid links made with the old key will stop working.</p>
        <div class="row"><button class="button" data-do="key">Replace the approval key</button></div></div>`;
      return;
    }
    const { levels, sales } = deal.status, level = nextLevel(levels, sales);
    // A new agreement starts just short of the target, so the next sale shows the bonus.
    const amount = !level ? 100n * unit : sales ? level.min - sales : level.min * 99n / 100n;
    box.innerHTML = `<div class="act"><label>Next sale <span class="field"><input class="wide" id="amount" inputmode="decimal" autocomplete="off" value="${fmt(amount)}"> USDC</span></label>
      <label>What it’s for <input id="item" maxlength="60" autocomplete="off"></label>
      <div class="row"><button class="button primary" data-do="link">Send a payment link</button>${savedDeal(id)?.customer ? '<button class="button" data-do="pay">Pay as the test customer</button>' : ''}
        <button class="button" data-do="card">Record a card sale</button></div><div id="made"></div></div>`;
  }

  // A busy node can answer with the state from before the last transaction.
  const flat = () => JSON.stringify(deal.status, (k, v) => typeof v === 'bigint' ? String(v) : v);
  async function refresh(before) {
    for (let i = 0; i < 6; i++) {
      deal = await readAgreement(id, hash);
      if (flat() !== before) break;
      await new Promise(done => setTimeout(done, 1000));
    }
  }

  // Every transaction from this page goes through here. It is saved before it is sent and
  // forgotten once its result is known, so a lost answer never leads to a second payment.
  const doing = ({ kind, amount, invoice }) => ({ pay:`The ${fmt(BigInt(amount ?? 0))} USDC sale`, refund:`The refund of sale ${invoice}`,
    close:'Closing this agreement', claim:'Your claim', key:'The new approval key' })[kind];
  async function send(note, what, wallet, operation) {
    what.before = flat();
    note.scrollIntoView({ block:'nearest' });
    await settle(note, what, () => submit(wallet, operation, [], signed => keepPending(id, { ...signed, what })));
    for (const part of ['#picture', '#story']) $(part).scrollIntoView({ block:'nearest', behavior:'instant' });
  }
  async function settle(note, what, result) {
    try {
      const { hash:done } = await result().catch(error => {
        if (!(error instanceof UnsureError || error instanceof BusyError)) keepPending(id);
        throw error;
      });
      if (what.kind === 'pay') links.sales[what.invoice] = done;
      if (what.kind === 'refund') links.refunds[what.invoice] = done;
      await refresh(what.before);
      keepPending(id);
      latest = told(what);
      note.innerHTML = ['close', 'claim'].includes(what.kind) ? tx(done) : '';
      render(true);
    } catch (error) {
      if (!pendingOn(id)) throw error;
      note.textContent = '';
      render();
    }
  }
  function told({ kind, amount, invoice, before }) {
    const who = names[view], { status } = deal, was = JSON.parse(before), eased = BigInt(was.held) - status.held;
    if (kind === 'refund') return [`Sale ${invoice} is refunded.`, next(status).join(' ')];
    if (kind === 'close') return [`Closed. ${fmt(BigInt(amount))} USDC ${status.seller_owed > BigInt(was.seller_owed) ? `is waiting for ${lower(who.seller)} to claim` : `went back to ${lower(who.seller)}`}.`, ''];
    if (kind === 'claim') return [`You claimed ${fmt(BigInt(amount))} USDC.`, ''];
    if (kind === 'key') return null;
    const got = deal.sales.find(s => s.invoice === invoice)?.partner ?? status.partner_total - BigInt(was.partner_total);
    return [`That ${fmt(BigInt(amount))} USDC sale ${status.partner_owed ? 'earned' : 'paid'} ${lower(who.partner)} ${fmt(got)}.`, got && eased > 0n ? `${fmt(eased)} of it was already set aside.` : next(status).join(' ')];
  }
  const find = () => readLinks(id, deal.sales[0]?.at ?? Date.now() / 1000).then(found => {
    Object.assign(links.sales, found.sales);
    Object.assign(links.refunds, found.refunds);
    table(rows());
  }).catch(() => { /* The contract link stays in place of each transaction. */ });

  const amount = () => {
    const value = units($('#amount').value);
    if (!value) { $('#amount').focus(); throw new ChainError('Enter the amount in USDC, like 10 or 49.50.'); }
    return value;
  };
  const enough = async (address, cost) => {
    const [{ usdc:held }] = await wallets([address], usdc(deal.token.assetIssuer));
    if ((held ?? 0n) < cost) throw new ChainError(`This needs ${fmt(cost)} USDC and the wallet holds ${fmt(held ?? 0n)}.${deal.token.assetIssuer === circleIssuer ? ' Get free test USDC at faucet.circle.com.' : ''}`);
  };
  const bill = (value, payer) => approve(secretOf(deal.status.signer), { id, deadline:deal.status.deadline },
    { invoice:nextInvoice(id, deal.status.last_invoice, $('#item').value.trim()), amount:value, payer });
  async function pay(wallet, value, note) {
    note.textContent = 'Paying on Stellar. This usually takes 5 to 10 seconds.';
    const paid = bill(value, wallet.address);
    await send(note, { kind:'pay', invoice:paid.invoice, amount:String(value) }, wallet, operations.pay(id, wallet.address, paid));
  }

  const actions = {
    async check(note) {
      const { what, ...sent } = pendingOn(id) ?? {};
      if (!what) return render();
      note.textContent = 'Checking with Stellar…';
      try { await settle(note, what, () => confirm(sent)); }
      catch (error) { await refresh().catch(() => {}); latest = null; render(); throw error; }
      if (pendingOn(id)) note.textContent = 'Still no answer from Stellar. Try again in a moment.';
    },
    async pay(note) {
      const value = amount(), wallet = await walletFor(savedDeal(id).customer, note);
      await enough(wallet.address, value);
      await pay(wallet, value, note);
    },
    async card(note, _, button) {
      const value = amount();
      // A sale since the page last looked would change what this dialog promises.
      await waiting(button, async () => show(await readAgreement(id, hash)));
      // It may have closed, or have a new approval key. Then the page has no form and says why.
      if (!$('#amount')) return;
      const { status } = deal;
      const after = sell(status.levels, status, value), back = after.seller_total - status.seller_total;
      const yes = await ask('Record a card sale', [`Use this when a customer paid you ${fmt(value)} outside Billet, such as by card.`,
        `Your wallet pays in ${fmt(value)} USDC and gets ${fmt(back)} straight back. ${fmt(after.partner_total - status.partner_total)} goes to your partner.${after.held > status.held ? ` ${fmt(after.held - status.held)} is set aside.` : ''}`], `Pay in ${fmt(value)} USDC`);
      if (!yes) return;
      const wallet = await walletFor(status.seller, note);
      if (!wallet) return;
      await enough(wallet.address, value);
      await pay(wallet, value, note);
    },
    async link() {
      const value = amount(), made = bill(value, null), names = [savedDeal(id)?.business ?? '', $('#item').value.trim()];
      const url = new URL('pay.html', location.href);
      url.hash = new URLSearchParams({ c:id, n:made.invoice, a:decimal(value), s:made.signature,
        ...names.some(Boolean) && { f:names[0], i:names[1], t:signNames(secretOf(deal.status.signer), id, made.invoice, names) } });
      $('#made').innerHTML = `<div class="box"><label for="url">Payment link for ${fmt(value)} USDC${trial() ? '. Only this browser can pay a test link.' : ''}</label><input id="url" readonly value="${escape(url.href)}">
        <div class="row"><button class="button" id="copy">Copy link</button><a class="button" href="${escape(url.href)}" target="_blank">Open it</a>${trial() || /^(localhost|127\.)/.test(location.hostname) ? '' : '<button class="link" id="qr">Show QR code</button>'}</div><div id="code"></div></div>`;
      $('#copy').onclick = event => copy(event.target, url.href);
      // A phone can't pay a test agreement's link or open this computer's own address, so then there is no code to scan.
      if ($('#qr')) $('#qr').onclick = event => { $('#code').innerHTML = qrSvg(url.href); event.target.remove(); $('#code').scrollIntoView({ block:'nearest' }); };
      $('#url').onfocus = event => event.target.select();
      // Anything typed from here on belongs to the next sale.
      for (const field of ['#amount', '#item']) $(field).defaultValue = $(field).value;
      $('#made').scrollIntoView({ block:'nearest' });
    },
    async refund(note, invoice, button) {
      const sale = deal.sales.find(s => s.invoice === Number(invoice)), { seller } = deal.status;
      const card = sale.payer === seller, cost = card ? 0n : sale.amount;
      if (cost) await waiting(button, () => enough(seller, cost));
      const yes = await ask(`Refund sale ${invoice}`, [card ? 'You took this sale outside Billet, so refund the customer there. Your wallet pays nothing here.' :
        `${fmt(cost)} USDC leaves your wallet and goes back to the customer.`,
        `Your partner keeps the ${fmt(sale.partner)} they earned. Their next commission makes up for it, but only if there are more sales.`], card ? 'Take it off the total' : `Refund ${fmt(cost)} USDC`);
      if (!yes) return;
      const wallet = await walletFor(seller, note);
      if (!wallet) return;
      note.textContent = 'Refunding on Stellar…';
      await send(note, { kind:'refund', invoice:sale.invoice }, wallet, operations.refund(id, invoice));
    },
    async close(note) {
      const { seller, held } = deal.status;
      const wallet = trial() ? await walletFor(seller, note) : await connect(note);
      if (!wallet) return;
      note.textContent = 'Closing on Stellar…';
      await send(note, { kind:'close', amount:String(held) }, wallet, operations.settle(id));
    },
    async claim(note) {
      const payee = deal.status[view], owed = deal.status[view + '_owed'];
      const wallet = await walletFor(payee, note);
      if (!wallet) return;
      const asset = usdc(deal.token.assetIssuer);
      const [held] = await wallets([payee], asset);
      if (!held.active) {
        note.textContent = 'Activating your wallet with free Testnet funds…';
        await friendbot(payee);
      }
      if (held.usdc === null) {
        note.textContent = 'Adding USDC to your wallet…';
        await submit(wallet, operations.trust(asset));
      }
      note.textContent = 'Claiming on Stellar…';
      await send(note, { kind:'claim', amount:String(owed) }, wallet, operations.claim(id, payee));
    },
    async mine(note) {
      const wallet = await connect(note);
      if (!wallet) return;
      if (wallet.address !== deal.status.seller) throw new ChainError('That wallet isn’t the seller in this agreement.');
      keepDeal({ id, title:titleOf(deal.status.levels), deadline:deal.status.deadline, role:'seller' });
      open('seller');
    },
    async key(note) {
      const wallet = await walletFor(deal.status.seller, note);
      if (!wallet) return;
      const signer = sdk.Keypair.random();
      keepKeys([signer]);
      note.textContent = 'Replacing the key on Stellar…';
      await send(note, { kind:'key' }, wallet, operations.setSigner(id, signer.publicKey()));
    },
    async share(note, _, button) {
      const url = new URL('agreement.html', location.href);
      url.search = new URLSearchParams({ id, as:'partner' });
      await copy(button, url.href);
    },
    async view(note, to) { open(to); },
    async names() {
      const { partnerName, business } = savedDeal(id);
      const typed = await ask('Names', ['New payment links show your business name. Your partner’s name stays in this browser.'], 'Save',
        [['partnerName', 'Partner’s name', partnerName], ['business', 'Your business', business]]);
      if (!typed) return;
      keepDeal({ id, ...typed });
      // Opening the page again must not change the sale being typed.
      const sale = ['#amount', '#item'].map(field => [field, $(field)?.value]);
      open('seller');
      for (const [field, value] of sale) if (value && $(field)) $(field).value = value;
      $('[data-do=names]').focus();
    },
  };

  function open(as) {
    view = as;
    const kept = as === 'seller' && mine() ? savedDeal(id) : null;
    const swap = mine() && trial() ? `<div class="views">${['seller', 'partner'].map(v => `<button data-do="view" data-to="${v}" aria-pressed="${v === as}">${v === 'seller' ? 'Your view' : 'Partner’s view'}</button>`).join('')}</div>` : '';
    layout(deal, kept?.partnerName || titleOf(deal.status.levels), kept ? `<button class="link" data-do="names">${kept.partnerName || kept.business ? 'Edit' : 'Add'} names</button>` : '',
      swap + (as === 'seller' ? '<button class="button" data-do="share">Copy partner’s link</button>' : ''));
    latest = null;
    $('#csv').onclick = () => download(deal.sales.flatMap(s => [
      { ...s, type:s.payer === deal.status.seller ? 'card sale' : 'sale', hash:links.sales[s.invoice] },
      ...s.refunded ? [{ ...s, at:null, type:'refund', partner:null, hash:links.refunds[s.invoice] }] : []]).concat(rows().filter(r => r.note)), id);
    render();
  }
  root.onclick = event => {
    const button = event.target.closest('[data-do],[data-refund]');
    // The second half of a double-click can land on a button the first half uncovered.
    if (!button || event.detail > 1) return;
    const { do:name = 'refund', to, refund } = button.dataset;
    if (pendingOn(id) && !['check', 'view', 'share', 'names'].includes(name)) return render();
    run($('#note'), root, () => actions[name]($('#note'), refund ?? to, button));
  };
  open(view);
  find();
  if (pendingOn(id)) run($('#note'), root, () => actions.check($('#note')));

  // Shows anything done elsewhere, such as a payment from a link, a claim or closing.
  function show(now) {
    // A node that lags behind would take the page back in time.
    if (now.ledger < deal.ledger) return;
    const was = flat(), key = deal.status.signer;
    deal = now;
    if (flat() === was) return;
    latest = null;
    // Leave the sale form alone while someone is using it or its link is unpaid. A new key ends old links.
    const link = $('#url')?.value;
    const typed = [...root.querySelectorAll('#amount,#item')].some(i => i === document.activeElement || i.value !== i.defaultValue);
    render(true, key === deal.status.signer && (typed || link && !deal.sales.some(s => link.includes(`&n=${s.invoice}&`))));
    find();
  }
  async function catchUp() {
    if (document.hidden || isWorking()) return;
    let now;
    // Anything but a busy network means the page can't be trusted any more. Loading it again says why.
    try { now = await readAgreement(id, hash); } catch (error) { if (!(error instanceof BusyError)) location.reload(); return; }
    // Another tab may be part-way through a payment. Its result shows on the next look.
    if (!isWorking() && !pendingOn(id)) show(now);
  }
  document.addEventListener('visibilitychange', catchUp);
  setInterval(catchUp, 10_000);
  const left = deal.status.deadline * 1000 - Date.now() + 6000;
  if (left > 0 && left < 2 ** 31) setTimeout(function end() { if (isWorking()) return setTimeout(end, 2000); latest = null; render(); }, left);
}

try {
  if (query.has('example')) await showRecorded(query.get('example'));
  else await showLive(query.get('id'));
} catch (error) {
  if (!(error instanceof ChainError)) console.error(error);
  root.innerHTML = `<h1>This agreement didn’t open</h1><p class="lede">${escape(error instanceof ChainError ? error.message : 'Something went wrong. Refresh the page.')}</p>
    <div class="row"><button class="button" id="retry">Try again</button><a class="button" href="agreements.html">See all agreements</a></div>`;
  $('#retry').onclick = () => location.reload();
}
