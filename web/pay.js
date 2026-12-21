import { escape, money, networkHeader, remaining, paymentRequest, qrSvg, short, assetLabel, testnet, walletReply, connectWallet, checkWallet } from './common.js';

const invoice = document.querySelector('#invoice');
const notice = document.querySelector('#notice');
networkHeader();
const explorer = hash => 'https://stellar.expert/explorer/testnet/tx/' + encodeURIComponent(hash);
const status = { OPEN: 'Open', PARTIAL: 'Partially paid', PAID: 'Paid', OVERPAID: 'Overpaid' };
const assignment = p => p.status === 'RESOLVED' ? ' · Manually assigned' : '';

function receipt(i) {
  const lines = ['Billet · Stellar Testnet payment receipt', 'Invoice ' + i.ref, status[i.status],
    'Invoice amount ' + money(i.amount_due) + ' ' + i.symbol, 'Received ' + money(i.paid) + ' ' + i.symbol,
    ...(i.partnerPaid ? ['Partner received ' + money(i.partnerPaid) + ' Test ' + i.symbol] : []),
    'Invoice address ' + i.w_address, 'Asset issuer ' + (i.assetIssuer || 'Native XLM'), '',
    ...i.payments.map(p => money(p.amount) + ' ' + i.symbol + ' · Ledger ' + p.ledger + assignment(p) + '\n' + explorer(p.tx_hash))];
  const url = URL.createObjectURL(new Blob([lines.join('\n') + '\n'], { type: 'text/plain;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href: url, download: 'receipt-' + i.ref.replace(/[^a-z0-9_-]/gi, '_') + '.txt' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function render(i) {
  const left = remaining(i), uri = paymentRequest(i, i), symbol = escape(i.symbol);
  const expired = i.bonus && i.deadline <= Date.now() / 1000;
  const payable = !i.readOnly && i.networkPassphrase === testnet && left > 0n && !expired && !i.pending;
  document.title = i.ref + ' · Billet';
  document.querySelector('#replay').hidden = !i.readOnly;
  invoice.innerHTML = `<section>
    <h1>Invoice ${escape(i.ref)}</h1>
    <p>${left < 0n ? 'Excess received' : left === 0n ? 'Paid in full' : 'Remaining to pay'}</p>
    <p class="remaining">${money(left < 0n ? -left : left || i.paid)} ${assetLabel(i)}</p>
    <dl><dt>Status</dt><dd>${status[i.status]}</dd>
      <dt>Invoice total</dt><dd>${money(i.amount_due)}</dd>
      <dt>Received</dt><dd>${money(i.paid)}</dd>
      ${i.partnerPaid ? `<dt>Partner received</dt><dd><b>${money(i.partnerPaid)} Test ${symbol}</b></dd>` : ''}
      ${i.bonus ? `<dt>Approved payer</dt><dd><code title="${escape(i.payer)}">${short(i.payer)}</code></dd>
        <dt>Deadline</dt><dd>${new Date(i.deadline * 1000).toLocaleString()}</dd>` : ''}</dl>
      ${i.bonus && left > 0n ? `<p>${expired ? 'This agreement has closed.' : 'Only a signed contract payment counts toward the sales bonus. A direct transfer won’t pay this invoice.'}</p>` : ''}
    </section>
    ${payable ? `<section id="checkout">
      <fieldset id="methods"><button class="primary" id="connect">Connect Varial (Freighter)</button>
        <details><summary>Use another signer</summary>
          <label>Public Stellar address<input id="public-key" autocomplete="off" spellcheck="false" placeholder="G…" maxlength="56"></label>
          <button id="prepare">Prepare transaction</button>
        </details></fieldset>
      <fieldset id="review-payment" hidden></fieldset>
      <p id="progress" role="status"></p>
    </section>` : ''}
    ${i.pending ? `<section>Checking payment <a href="${explorer(i.pending)}" target="_blank" rel="noopener">${short(i.pending)}</a>Wait for confirmation before paying again.</section>` : ''}
    <section><h2>Invoice address</h2>
      <div class="payto">
        <div><code>${escape(i.w_address)}</code>
          ${uri ? '<button id="copy">Copy W address</button>' : ''}
          ${i.assetIssuer ? `<p>${symbol} issuer</p><code>${escape(i.assetIssuer)}</code>` : ''}
        </div>
        ${uri ? `<div class="qr" role="img" aria-label="Testnet payment QR code">${qrSvg(uri)}</div>` : ''}
      </div>
      ${uri ? `<p>Only use a Testnet wallet that supports W addresses through Stellar Asset Contract transfers.</p>
        <a href="${escape(uri)}">Open payment link in another wallet</a>` : ''}
    </section>
    ${i.payments.length ? `<section><h2>Confirmed payments</h2>
      <table><thead><tr><th>Ledger</th><th>Transaction</th><th>Amount</th></tr></thead><tbody>
      ${i.payments.map(p => `<tr><td data-label="Ledger">${p.ledger}${assignment(p)}</td>
        <td data-label="Transaction"><a class="mono" target="_blank" rel="noopener" href="${explorer(p.tx_hash)}">${escape(short(p.tx_hash))}</a></td>
        <td data-label="Amount">${money(p.amount)}</td></tr>`).join('')}</tbody></table>
      <button id="receipt">Download receipt</button></section>` : ''}`;
  if (payable) checkout(i);
  if (uri) document.querySelector('#copy').onclick = async e => {
    try { await navigator.clipboard.writeText(i.w_address); e.target.textContent = 'Copied'; }
    catch { window.prompt('Copy W address', i.w_address); }
  };
  if (i.payments.length) document.querySelector('#receipt').onclick = () => receipt(i);
}

let last, busy = false, timer;
async function request(action, data) {
  const response = await fetch('/api/wallet/' + action, {
    method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function checkout(i) {
  const $ = id => document.getElementById(id);
  const progress = $('progress'), methods = $('methods'), review = $('review-payment');
  const due = money(remaining(i)) + ' Test ' + i.symbol;
  async function run(work) {
    if (busy) return;
    busy = methods.disabled = review.disabled = true;
    try { await work(); }
    catch (err) { progress.textContent = err.message || 'Wallet unavailable. Please try again.'; }
    finally {
      busy = methods.disabled = review.disabled = false;
      clearTimeout(timer);
      timer = setTimeout(refresh, 500);
    }
  }
  const setupLinks = [];
  async function prepare(manual, connected) {
    const payer = manual ? $('public-key').value.trim() : connected || await connectWallet(progress, i.networkPassphrase);
    if (!manual && !payer) return;
    if (!/^G[A-Z2-7]{55}$/.test(payer)) throw new Error('Enter a public Stellar address starting with G.');
    const intent = {payer, destination:i.w_address, expectedPaid:i.paid, wallet:!manual};
    progress.textContent = 'Checking account and invoice…';
    const offer = await request('prepare', intent);
    progress.textContent = '';
    methods.hidden = true;
    review.hidden = false;
    const {setup} = offer;
    const trust = setup === 'trust', activate = setup === 'activate';
    const heading = activate ? 'Activate your Testnet account' : setup ? 'Add Test USDC' : 'Review payment';
    const action = activate ? 'Get Testnet XLM' : trust ? 'Approve trustline in Varial' :
      setup === 'fund' ? 'Receive ' + money(offer.amount) + ' Test USDC' : (manual ? 'Submit ' : 'Sign and pay ') + escape(due);
    review.innerHTML = `<h2>${heading}</h2>
      <dl><dt>Wallet</dt><dd><code title="${payer}">${short(payer)}</code></dd>
        ${!setup ? `<dt>Invoice address</dt><dd><code title="${escape(i.w_address)}">${short(i.w_address)}</code></dd>` : ''}
        ${trust ? `<dt>USDC issuer</dt><dd><code title="${escape(i.assetIssuer)}">${short(i.assetIssuer)}</code></dd>` : ''}
        ${offer.fee ? `<dt>Maximum fee</dt><dd>${money(offer.fee)} Test XLM</dd>
        <dt>Sign by</dt><dd>${new Date(offer.expiry * 1000).toLocaleTimeString()}</dd>` : ''}</dl>
      ${activate ? '<p>Stellar Friendbot provides free Testnet XLM for account reserves and fees.</p>' :
        trust ? '<p>A trustline lets your wallet receive this issuer’s Test USDC. You’ll sign the payment separately.</p>' :
        setup ? '<p>Billet will send the missing test tokens to your wallet. The invoice stays open until you pay.</p>' : ''}
      ${manual ? `<label>Unsigned transaction (XDR)<textarea readonly id="unsigned" spellcheck="false">${escape(offer.xdr)}</textarea></label>
        <button id="copy-xdr">Copy unsigned XDR</button>
        <label>Signed transaction (XDR)<textarea id="signed" placeholder="Sign on Testnet in your wallet. Paste the signed XDR here." spellcheck="false"></textarea></label>` : ''}
      <button class="primary" id="pay">${action}</button>
      <button id="cancel">Cancel</button>
      ${setupLinks.length ? `<p>${setupLinks.join(' · ')}</p>` : ''}`;
    $('cancel').onclick = () => { setupLinks.length = 0; review.replaceChildren(); review.hidden = true; methods.hidden = false; progress.textContent = ''; };
    async function next(hash) {
      const label = activate ? 'Account activated' : trust ? 'Trustline approved' : 'Test USDC received';
      setupLinks.push(`<a href="${explorer(hash)}" target="_blank" rel="noopener">${label}</a>`);
      await checkWallet(payer);
      await prepare(false, payer);
    }
    if (manual) $('copy-xdr').onclick = async e => {
      try { await navigator.clipboard.writeText(offer.xdr); e.target.textContent = 'Copied'; }
      catch { $('unsigned').select(); }
    };
    $('pay').onclick = () => run(async () => {
      if (activate || setup === 'fund') {
        await checkWallet(payer);
        progress.textContent = activate ? 'Activating account…' : 'Sending Test USDC…';
        const {hash} = await request('setup', {...intent, setup});
        return next(hash);
      }
      if (Date.now() / 1000 >= offer.expiry) {
        if (manual) throw new Error('Review expired. Cancel and prepare a fresh payment.');
        await checkWallet(payer);
        await prepare(false, payer);
        progress.textContent = 'The previous request expired. Review the updated details before signing.';
        return;
      }
      let signedXdr;
      if (manual) {
        signedXdr = $('signed').value.trim();
        if (!/^AAAAAg[A-Za-z0-9+/]{100,}={0,2}$/.test(signedXdr)) throw new Error('Paste the signed Testnet transaction, never a secret key.');
      } else {
        await checkWallet(payer);
        progress.textContent = trust ? 'Approve the trustline in Varial.' : 'Review and sign in Varial.';
        const result = await walletReply(window.freighterApi.signTransaction(offer.xdr, {
          address:payer, networkPassphrase:testnet,
        }), Math.max(0, offer.expiry * 1000 - Date.now()));
        if (result.error?.code === -4) throw new Error('Varial closed or declined the request. Nothing was submitted. Try again when ready.');
        if (/wallet is locked/i.test(result.error?.message)) throw new Error('Unlock Varial and try again. Nothing was submitted.');
        if (result.error) throw new Error('Varial could not sign the request. Nothing was submitted. Reconnect and try again.');
        if (!result.signedTxXdr) throw new Error('Varial returned no signed transaction. Nothing was submitted. Try again.');
        if (result.signerAddress && result.signerAddress !== payer) throw new Error('Varial signed with a different account. Nothing was submitted. Reconnect.');
        await checkWallet(payer);
        signedXdr = result.signedTxXdr;
      }
      progress.textContent = 'Submitting to Stellar Testnet…';
      const {hash} = await request('submit', {...intent, signedXdr});
      if (trust) return next(hash);
      review.hidden = true;
      progress.innerHTML = `Checking the ledger for <a href="${explorer(hash)}" target="_blank" rel="noopener">${short(hash)}</a>…`;
      last = null;
    });
  }
  $('connect').onclick = () => run(() => prepare(false));
  $('prepare').onclick = () => run(() => prepare(true));
}

async function refresh() {
  try {
    const res = await fetch('/api' + location.pathname);
    const row = await res.json();
    if (busy) return;
    if (!res.ok) {
      if (res.status === 404) return notice.textContent = 'Invoice not found. Check the link with the sender.';
      throw new Error(row.error);
    }
    const next = JSON.stringify(row) + Boolean(row.bonus && Date.now() / 1000 >= row.deadline);
    if (next !== last) {
      render(row);
      last = next;
    }
    notice.classList.remove('error');
    notice.textContent = row.readOnly ? '' : remaining(row) <= 0n ? 'Payment confirmed on Stellar Testnet.' : '';
    if (row.readOnly || remaining(row) <= 0n || (row.bonus && Date.now() / 1000 >= row.deadline && !row.pending)) return;
  } catch {
    if (busy) return;
    invoice.replaceChildren();
    last = null;
    notice.classList.add('error');
    notice.textContent = 'Could not confirm the latest balance. Wait before paying again. Retrying…';
  }
  timer = setTimeout(refresh, 5000);
}
refresh();
