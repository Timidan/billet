import { escape, short, remaining, money, decimal, networkHeader, paymentRequest, qrSvg, assetLabel, testnet, walletReply, connectWallet } from './common.js';
const $ = selector => document.querySelector(selector);
const agreementsPage = location.pathname === '/agreements';
if (!agreementsPage) networkHeader();
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
const copy = value => `<button class="quiet mono" title="${escape(value)}" data-copy="${escape(value)}" aria-label="Copy ${escape(value)}">${short(value)} ${icon('copy')}</button>`;
const full = value => `<code>${escape(value)}</code><button class="quiet" data-copy="${escape(value)}">Copy</button>`;
const explorer = (type, id, text = short(id)) => `<a class="mono" target="_blank" rel="noopener noreferrer" title="${escape(id)}" href="https://stellar.expert/explorer/testnet/${type}/${encodeURIComponent(id)}">${escape(text)} ${icon('external')}</a>`;
const link = hash => explorer('tx', hash);
const addressLink = id => explorer(id.startsWith('C') ? 'contract' : 'account', id);
const label = status => status[0] + status.slice(1).toLowerCase();
const sum = (rows, key) => rows.reduce((total, row) => total + BigInt(row[key]), 0n);
// Same arithmetic as Treasury::distribute: floor each share, last leg takes the remainder.
function preview(total, split) {
  let left = total;
  return split.map(([payee, bps], index) => {
    const amount = index === split.length - 1 ? left
      : total / 10_000n * BigInt(bps) + total % 10_000n * BigInt(bps) / 10_000n;
    left -= amount;
    return [payee, Number(bps), amount];
  });
}
let state, invoices = [], payments = [], distributions = [], view = 'invoices', page = 0, busy = false, syncing = false, snapshot = '';
let walletAddress = '', watcher;

async function api(route, input) {
  const res = await fetch('/api/' + route, input === undefined ? {} : {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

function notice(text, error = false) {
  $('#notice').textContent = text;
  $('#notice').classList.toggle('error', error);
}

function filtered() {
  const query = $('#query').value.toLowerCase();
  const status = $('#filter').value.toUpperCase();
  return invoices.filter(i => (!status || i.status === status) &&
    [i.ref, i.customer, i.w_address].some(v => v?.toLowerCase().includes(query)));
}

function invoiceRow(i) {
  const settled = ['PAID', 'OVERPAID'].includes(i.status);
  const receipts = payments.filter(p => p.invoice_id === i.id);
  const hash = receipts[0]?.tx_hash;
  const paid = money(i.paid);
  return [
    `<div class="customer"><button class="quiet ref" data-detail="${i.id}">${escape(i.ref)}</button><small>${escape(i.customer)}</small></div>`,
    `<div class="address">${copy(i.w_address)}${!settled && !state.readOnly ? `<button class="quiet" title="View QR code" aria-label="QR for ${escape(i.ref)}" data-qr="${i.id}">${icon('qr')}</button>` : ''}</div>`,
    receipts.length === 1 ? explorer('tx', hash, paid) : receipts.length ?
      `<button class="quiet mono" data-detail="${i.id}" aria-label="View ${receipts.length} deposits totalling ${paid}">${paid} (${receipts.length})</button>` : `<b>${paid}</b>`, money(i.amount_due),
    `<strong class="${i.status}">${label(i.status)}</strong>`,
    state.readOnly || settled ? payerLink(i) : `<div class="pay">${payerLink(i)}<select aria-label="Payment for ${escape(i.ref)}"><option value="exact">Exact</option><option value="underpay">Underpay</option><option value="overpay">Overpay</option></select><button data-pay="${i.id}">Demo pay</button></div>`,
  ];
}

function assignRow(p) {
  // The reference is never suggested: equal amounts are not evidence of a match.
  return [p.ledger, copy(p.from_addr), p.mux_id == null ? 'No invoice ID' : 'Unknown invoice #' + escape(p.mux_id),
    money(p.amount), link(p.tx_hash),
    `<form data-event="${escape(p.event_id)}"><input required aria-label="Invoice reference" placeholder="Invoice ref" list="refs" autocomplete="off"><input aria-label="Confirmation note, optional" placeholder="Optional note" maxlength="140"><button>Assign</button></form>`];
}

// Match the connected public address in this tab. Never send wallet data to the server.
function activity() {
  const mine = $('#mine').checked && walletAddress;
  const refs = new Map(invoices.map(i => [i.id, i.ref]));
  const setup = { 'Deploy treasury':'Treasury deployed', 'Deploy SAC':'Asset contract deployed', 'Rotate split':'Recipients changed' };
  const rows = mine ? [] : state.setup.map(t => ({
    ledger:t.ledger, action:setup[t.step], accounts:[t.step === 'Deploy SAC' ? state.token : state.treasury], hash:t.txHash,
  }));
  for (const p of payments) {
    if (mine && p.from_addr !== mine) continue;
    rows.push({ ledger:p.ledger, action:'Deposit · ' + (refs.get(p.invoice_id) ?? 'Unmatched'),
      accounts:[p.from_addr], amount:p.amount, hash:p.tx_hash });
  }
  for (const d of distributions) {
    const legs = JSON.parse(d.legs_json).filter(([id]) => !mine || id === mine);
    if (mine && !legs.length) continue;
    rows.push({ ledger:d.ledger, action:d.kind === 'claim' ? 'Claim' : 'Distribution',
      accounts:legs.map(([id]) => id), amount:mine ? legs.reduce((n, [,a]) => n + BigInt(a), 0n) : d.total, hash:d.tx_hash });
  }
  return rows.sort((a, b) => b.ledger - a.ledger);
}

function render() {
  const size = view === 'activity' ? 20 : 12;
  const unmatched = payments.filter(p => p.status === 'UNMATCHED');
  const audit = $('#audit').value === 'RESOLVED';
  $('#count').textContent = unmatched.length;
  $('#title').textContent = { invoices: 'Invoices', unmatched: audit ? 'Resolved payments' : 'Unmatched payments', distributions: 'Distributions', activity: 'Testnet activity' }[view];
  $('#wallet').hidden = $('#wallet-note').hidden = view !== 'activity';
  $('#tools').hidden = view !== 'invoices';
  $('#audit').hidden = view !== 'unmatched';
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
  let headings, rows, cells, empty;
  if (view === 'invoices') {
    rows = filtered();
    headings = ['Invoice', 'Deposit address', 'Paid', 'Invoice total', 'Status', 'Payment'];
    cells = invoiceRow;
    empty = 'No matching invoices.';
  } else if (view === 'activity') {
    rows = activity();
    headings = ['Ledger', 'Action', 'Account or contract', 'Amount', 'Transaction'];
    cells = r => [r.ledger, escape(r.action), r.accounts.map(addressLink).join('<br>') || 'All shares reserved',
      r.amount == null ? '—' : money(r.amount), link(r.hash)];
    empty = $('#mine').checked ? 'No transfers for this account in this ledger. Clear “My transfers only” to see all activity.' : 'No Testnet activity recorded.';
  } else if (view === 'unmatched' && audit) {
    const refs = new Map(invoices.map(i => [i.id, i.ref]));
    rows = payments.filter(p => p.status === 'RESOLVED');
    headings = ['Ledger', 'From', 'Invoice', 'Amount', 'Note', 'Transaction'];
    cells = p => [p.ledger, copy(p.from_addr), `<button class="quiet ref" data-detail="${p.invoice_id}">${escape(refs.get(p.invoice_id))}</button>`,
      money(p.amount), escape(p.resolved_note), link(p.tx_hash)];
    empty = 'No payments assigned by hand yet.';
  } else if (view === 'unmatched') {
    rows = unmatched;
    headings = ['Ledger', 'From', 'Reason', 'Amount', 'Transaction', 'Assign to invoice'];
    if (state.readOnly) headings.pop();
    cells = p => assignRow(p).slice(0, headings.length);
    empty = 'All deposits are assigned.';
  } else {
    rows = distributions;
    headings = ['Ledger', 'Type', 'Payments to recipients', 'Paid', 'Transaction', 'Statement'];
    cells = d => [d.ledger, d.kind === 'claim' ? 'Claim' : 'Split v' + d.version, JSON.parse(d.legs_json).map(([id, amount]) =>
      `<div class="leg">${copy(id)} <b>${money(amount)}</b></div>`).join('') || 'All shares reserved', money(d.total), link(d.tx_hash),
      d.kind === 'claim' ? '—' : `<button data-statement="${escape(d.event_id)}">Statement</button>`];
    empty = 'No distributions yet.';
  }
  const start = page * size;
  const visible = rows.slice(start, start + size);
  $('#content').innerHTML = !rows.length ? `<p class="empty">${empty}</p>` :
    `<table class="${view}"><thead><tr>${headings.map(h => '<th scope="col">' + (view === 'activity' && h === 'Amount' ? assetLabel(state) : h) + '</th>').join('')}</tr></thead><tbody>${visible.map(row =>
      (view === 'invoices' ? `<tr data-invoice="${row.id}">` : '<tr>') +
      cells(row).map((value, i) => `<td data-label="${headings[i]}">${value}</td>`).join('') + '</tr>').join('')}</tbody></table>` +
    (view === 'unmatched' ? '<datalist id="refs">' + invoices.map(i => `<option value="${escape(i.ref)}">${escape(i.customer)}</option>`).join('') + '</datalist>' : '');
  $('#range').textContent = rows.length ? `${start + 1}–${start + visible.length} of ${rows.length.toLocaleString('en-US')}` : '';
  $('#results').textContent = rows.length.toLocaleString('en-US');
  $('#ledger footer').hidden = rows.length <= size;
  $('#previous').disabled = !page;
  $('#next').disabled = start + size >= rows.length;
}

async function load() {
  const data = await Promise.all(['state', 'invoices', 'payments', 'distributions'].map(path => api(path)));
  const next = JSON.stringify(data);
  // Skip repainting unchanged data so background refreshes keep row selections.
  if (next === snapshot) return;
  snapshot = next;
  [state, invoices, payments, distributions] = data;
  // Only `available` can be distributed; the balance also holds payouts recipients have yet to claim.
  const s = state, reserved = BigInt(s.totalUnclaimed);
  $('#replay').hidden = !s.readOnly;
  $('#import').hidden = $('.actions').hidden = $('.split').hidden = s.readOnly;
  $('#compare').classList.toggle('primary', s.readOnly);
  $('#compare').hidden = !comparable();
  $('#latest').hidden = !distributions.some(d => d.kind === 'distribution');
  $('#review').hidden = $('#compare').hidden && $('#latest').hidden;
  const funds = BigInt(s.available) > 0n ? BigInt(s.available) : 0n;
  for (const [selector, id] of [['#contract', s.treasury], ['#token', s.token]]) {
    $(selector).innerHTML = addressLink(id) + `<button class="quiet" data-copy="${escape(id)}" aria-label="Copy ${escape(id)}">${icon('copy')}</button>`;
  }
  const received = sum(payments, 'amount'), paid = sum(distributions, 'total');
  $('#balance').textContent = money(received);
  $('#paidOut').textContent = money(paid);
  $('#held').textContent = money(s.balance);
  $('#deposits').textContent = payments.length.toLocaleString('en-US');
  // The RPC balance and local ledger can temporarily describe different closes.
  $('#portion').hidden = !received || received !== paid + BigInt(s.balance);
  $('#portion').value = received ? Number(paid * 10000n / received) : 0;
  $('#portion').setAttribute('aria-valuetext', money(paid) + ' of ' + money(received) + ' ' + s.symbol);
  $('#currency').innerHTML = assetLabel(s);
  $('#issuer').innerHTML = s.assetIssuer ? copy(s.assetIssuer) : 'Stellar native';
  $('#reserve').hidden = reserved <= 0n;
  $('#reserve').textContent = `${money(reserved)} ${s.symbol} reserved for claims`;
  if (!s.readOnly) $('#distribute').disabled = $('#terms').hidden = funds === 0n;
  $('#version').textContent = 'Split v' + s.version;
  $('#legs').innerHTML = preview(funds, s.split).map(([payee, bps, amount]) =>
    `<div class="leg">${copy(payee)}<span>${bps / 100}%</span><b>${money(amount)}</b></div>`).join('');
  $('#treasury').hidden = $('#ledger').hidden = false;
  render();
}

function detail(id) {
  const i = invoices.find(row => row.id === id);
  if (!i) return;
  const left = remaining(i), symbol = escape(state.symbol);
  const list = payments.filter(p => p.invoice_id === id);
  $('#sheet').innerHTML = `<h2>${escape(i.ref)}</h2><p>${escape(i.customer) || '—'}</p>
    <dl>
      <dt>Deposit address</dt><dd>${full(i.w_address)}</dd>
      <dt>Treasury</dt><dd>${full(state.treasury)}</dd>
      <dt>Invoice ID</dt><dd><code>#${i.id}</code></dd>
      <dt>Payer page</dt><dd>${payerLink(i)} <button class="quiet" data-copy="${payerUrl(i)}">Copy link</button></dd>
      <dt>Status</dt><dd class="${i.status}">${label(i.status)}</dd>
      <dt>Paid / due</dt><dd>${money(i.paid)} / ${money(i.amount_due)} ${assetLabel(state)}</dd>
      <dt>${left < 0n ? 'Excess' : 'Remaining'}</dt><dd><b>${money(left < 0n ? -left : left)} ${symbol}</b></dd>
    </dl>
    ${list.length ? `<table><thead><tr><th>Ledger</th><th>Amount</th><th>From</th><th>Status</th><th>Transaction</th></tr></thead><tbody>${list.map(p =>
      `<tr><td data-label="Ledger">${p.ledger}</td><td data-label="Amount">${money(p.amount)}</td><td data-label="From"><code title="${escape(p.from_addr)}">${escape(short(p.from_addr))}</code><button class="quiet" data-copy="${escape(p.from_addr)}" aria-label="Copy sender ${escape(p.from_addr)}">Copy</button></td><td data-label="Status">${label(p.status)}${p.resolved_note ? `<span>${escape(p.resolved_note)}</span>` : ''}</td><td data-label="Transaction">${link(p.tx_hash)}</td></tr>`).join('')}</tbody></table>`
      : '<p class="empty">No payments yet.</p>'}`;
  if (!$('#detail').open) $('#detail').showModal();
}

function qr(id) {
  const row = invoices.find(i => i.id === id);
  const due = remaining(row);
  const uri = paymentRequest(row, state);
  if (!uri) return notice('No Testnet payment request available.', true);
  $('#code').innerHTML = qrSvg(uri);
  $('#address h2').textContent = row.ref;
  $('#address code').textContent = row.w_address;
  $('#due').innerHTML = due > 0n ? `Amount due ${money(due)} ${assetLabel(state)}` : 'Nothing due';
  $('#copyFull').dataset.copy = row.w_address;
  $('#copyFull').textContent = 'Copy W address';
  $('#address').showModal();
}

function exportCsv() {
  // Quote every cell; prefix formula characters so spreadsheets treat them as text.
  const cell = value => '"' + String(value ?? '').replace(/^[=+\-@]/, "'$&").replace(/"/g, '""') + '"';
  const lines = [['ref', 'customer', 'w_address', 'paid_units', 'amount_due_units', 'asset', 'status'],
    ...filtered().map(i => [i.ref, i.customer, i.w_address, decimal(i.paid), decimal(i.amount_due), state.symbol, label(i.status)])];
  const url = URL.createObjectURL(new Blob([lines.map(r => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  Object.assign(document.createElement('a'), { href: url, download: 'billet-invoices.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function change(path, data = {}) {
  if (busy) return;
  busy = true;
  $('main').setAttribute('aria-busy', 'true');
  notice(path === 'reconcile' ? 'Reading ledger events…' : 'Updating ledger…');
  try {
    const out = await api(path, data);
    if (path === 'resolve') page = 0;
    const done = () => {
      notice(out.synced === false ? 'Confirmed on-chain (reconciliation pending — click Reconcile) ' :
        out.link ? 'Transaction confirmed. ' : out.imported ? out.imported + ' invoices imported.' :
        out.status === 'RESOLVED' ? 'Payment assigned.' : 'Ledger reconciled.');
      if (out.link) $('#notice').insertAdjacentHTML('beforeend', link(out.link.split('/').pop()));
    };
    // Confirm on-chain transfers immediately. Announce imports only once the
    // refreshed invoice list is available to the assignment form.
    if (out.link) done();
    try { await load(); } catch (err) { if (!out.link) throw err; }
    done();
  } catch (err) {
    notice(err.message, true);
    // Show what the ledger holds now; load() leaves the error notice in place.
    await load().catch(() => {});
  }
  finally { busy = false; $('main').removeAttribute('aria-busy'); }
}

document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) {
    const row = event.target.closest('tr[data-invoice]');
    if (row && !event.target.closest('a,select,input')) detail(Number(row.dataset.invoice));
    return;
  }
  const data = button.dataset;
  if (button.id === 'compare') compareDeposits();
  if (data.statement || button.id === 'latest') statement(data.statement).catch(err => notice(err.message, true));
  if (data.view) {
    if (agreementsPage) return location.assign('/app?view=' + data.view);
    view = data.view; page = 0;
    history.replaceState(null, '', view === 'invoices' ? '/app' : '/app?view=' + view);
    if (state) render();
  }
  if (button.id === 'more') {
    const open = $('#treasury').classList.toggle('open');
    button.setAttribute('aria-expanded', open);
    button.textContent = open ? 'Hide details' : 'Details';
  }
  if (data.post) change(data.post);
  if (data.pay) change('demo/pay', { id: Number(data.pay), mode: button.previousElementSibling.value,
    expectedPaid: String(invoices.find(i => i.id === Number(data.pay)).paid) });
  if (data.detail) detail(Number(data.detail));
  if (data.qr) qr(Number(data.qr));
  if (data.copy) {
    try {
      await navigator.clipboard.writeText(data.copy);
      if (button.closest('dialog')) button.textContent = 'Copied';
      else notice('Address copied.');
    } catch { window.prompt('Copy address', data.copy); }
  }
});
$('#content').onsubmit = e => {
  e.preventDefault();
  const [ref, note] = e.target.querySelectorAll('input');
  // An empty note is left out so the backend keeps its own default.
  change('resolve', { eventId: e.target.dataset.event, ref: ref.value.trim(), note: note.value.trim() || undefined });
};
$('#query').oninput = $('#filter').onchange = $('#audit').onchange = $('#mine').onchange = () => { page = 0; render(); };
const connect = $('#connect'), walletNote = $('#wallet-note'), walletHelp = walletNote.textContent;
function showWallet(address, message) {
  watcher?.stop();
  walletAddress = address;
  $('#account').innerHTML = address ? addressLink(address) : '';
  $('#mine').checked = Boolean(address);
  $('#mine').parentElement.hidden = !address;
  connect.textContent = address ? 'Disconnect' : 'Connect wallet';
  walletNote.textContent = message;
  page = 0;
  render();
}

connect.onclick = async () => {
  const sdk = window.freighterApi;
  connect.disabled = true;
  try {
    if (walletAddress) {
      // The extension revokes permission for whichever account and network are active.
      const [account, network] = await walletReply(Promise.all([sdk.getAddress(), sdk.getNetwork()]));
      const same = walletAddress && account.address === walletAddress && network.networkPassphrase === testnet;
      const revoked = same && !(await sdk.disconnect()).error;
      showWallet('', revoked ? walletHelp : 'Disconnected here. Remove Billet from your wallet’s allowed sites to revoke access.');
      return;
    }
    const address = await connectWallet(walletNote, state.networkPassphrase);
    if (!address) return;
    showWallet(address, 'Read-only access. The filter matches deposits you sent and payouts you received.');
    watcher = new sdk.WatchWalletChanges();
    const active = watcher;
    watcher.watch(next => {
      if (watcher === active && walletAddress && (next.error || next.address !== address || next.networkPassphrase !== testnet)) {
        showWallet('', 'Wallet changed or locked. Reconnect on Stellar Testnet.');
      }
    });
  } catch {
    showWallet('', 'Wallet unavailable. Check that Varial (Freighter) is open and try again.');
  } finally {
    connect.disabled = false;
  }
};
$('#previous').onclick = () => { page--; render(); };
$('#next').onclick = () => { page++; render(); };
$('#import').onclick = () => $('#upload').click();
$('#export').onclick = exportCsv;
$('#upload').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  e.target.value = '';
  await change('invoices/import', file.name.toLowerCase().endsWith('.csv') ? { csv: text } : { rows: text });
};
// Pick up external Testnet deposits without a manual click. Skips while the user is typing an assignment.
setInterval(async () => {
  if (agreementsPage || state?.readOnly || busy || syncing || document.visibilityState !== 'visible' || document.activeElement?.closest('#content form')) return;
  syncing = true;
  try { await api('reconcile', {}); await load(); } catch { /* the next tick or a manual Reconcile reports errors */ }
  finally { syncing = false; }
}, 10_000);
if (agreementsPage) {
  document.title = 'Agreements · Billet';
  $('nav button').removeAttribute('aria-current');
  $('nav a[href="/agreements"]').setAttribute('aria-current', 'page');
  notice('Opening agreements…');
  import('./agreements.js').then(async ({ agreements }) => {
    agreements(await api('agreements'));
    notice('');
  }).catch(() => notice('Could not verify the agreement records. Check the receipt file and reload.', true));
} else {
  const url = new URL(location.href);
  const tab = url.searchParams.get('view');
  if (['unmatched', 'distributions', 'activity'].includes(tab)) view = tab;
  load().then(() => {
    notice('');
    if (url.searchParams.get('compare') !== 'deposits') return;
    url.searchParams.delete('compare');
    history.replaceState(null, '', url);
    if ($('#compare').hidden) return notice('No three invoices have equal payments from the same buyer yet.');
    compareDeposits();
  }).catch(err => notice(err.message, true));
}

const payerUrl = i => location.origin + '/pay/' + encodeURIComponent(i.w_address);
const payerLink = i => `<a class="payer-link" target="_blank" rel="noopener" href="${payerUrl(i)}" aria-label="Payer page for ${escape(i.ref)}">Payer page ${icon('external')}</a>`;
const invoiceLink = (id, ref) => `<button class="quiet ref" data-detail="${id}">${escape(ref)}</button>`;

function report(title, content, actions) {
  const dialog = $('#report');
  $('#report-title').textContent = title;
  dialog.querySelector('.body').innerHTML = content;
  dialog.querySelector('footer').innerHTML = actions;
  dialog.showModal();
  dialog.querySelector('.body').scrollTop = 0;
}

function lines(caption, columns, rows) {
  return `<table><caption>${caption}</caption><thead><tr>${columns.map(c => `<th scope="col">${c}</th>`).join('')}</tr></thead>
    <tbody>${rows.map(row => '<tr>' + row.map((v, j) => `<td data-label="${columns[j]}">${v}</td>`).join('') + '</tr>').join('')}</tbody></table>`;
}

async function statement(id) {
  const batches = await api('statements');
  const b = id ? batches.find(row => row.event_id === id) : batches.at(-1);
  if (!b) throw new Error('Statement unavailable. Reconcile and try again.');
  const receipts = b.payments.map(p => [
    p.ref ? invoiceLink(p.invoice_id, p.ref) : p.mux_id == null ? 'No ID' : 'Unknown ID',
    escape(p.mux_id ?? 'None'),
    `<div>${label(p.status)}${['OVERPAID', 'PARTIAL'].includes(p.invoice_status) ? ' · ' + label(p.invoice_status) : ''}${p.resolved_note ? `<small>${escape(p.resolved_note)}</small>` : ''}</div>`,
    link(p.tx_hash), money(p.amount),
  ]);
  const payouts = b.payouts.map(p => [copy(p.payee),
    p.kind === 'paid' ? 'Paid immediately' : p.claim_hash ? 'Reserved, then claimed' : 'Reserved',
    link(p.claim_hash || b.tx_hash), money(p.amount)]);
  const counts = ['MATCHED', 'RESOLVED', 'UNMATCHED'].map(status =>
    b.payments.filter(p => p.status === status).length + ' ' + status.toLowerCase()).join(' · ');
  report('Settlement statement #' + b.number, `
    ${b.balanced ? '' : '<strong class="OVERPAID">Receipts and allocations differ. Check the ledger history.</strong>'}
    <div class="summary">
      <dl><dt>Split</dt><dd>v${b.version} · Ledger ${b.ledger}</dd>
        <dt>Distribution</dt><dd>${link(b.tx_hash)}</dd>
        ${b.change_hash ? `<dt>Partner changed</dt><dd>${link(b.change_hash)}</dd>` : ''}
        <dt>Asset</dt><dd>${assetLabel(state)}</dd>
      </dl>
      <dl><dt>Received</dt><dd>${money(b.received)}</dd>
        <dt>Paid immediately</dt><dd>${money(b.paid)}</dd>
        <dt>Reserved</dt><dd>${money(b.reserved)}</dd>
        <dt>Claimed later</dt><dd>${money(b.claimed)}</dd>
        <dt class="sum">Still owed</dt><dd class="sum">${money(b.outstanding)}</dd>
      </dl>
    </div>
    ${lines('Receipts · ' + counts, ['Invoice', 'Deposit ID', 'Current assignment', 'Transaction', 'Amount'], receipts)}
    ${lines('Partner payouts', ['Recipient', 'Payment', 'Transaction', 'Amount'], payouts)}`,
    `<p>Anyone can trigger the split, including partial, unmatched and excess payments. Reassignment only changes the books. Refunds are separate.</p>
     <a class="download primary" download href="/api/statements/${encodeURIComponent(b.event_id)}.csv">Download CSV</a>`);
}

// Compare only distinct invoice IDs actually present in equal transfers.
function comparable() {
  const groups = new Map();
  for (const p of payments.toReversed()) {
    if (p.status !== 'MATCHED') continue;
    const key = p.from_addr + ':' + p.amount;
    if (!groups.has(key)) groups.set(key, new Map());
    const group = groups.get(key);
    group.set(p.invoice_id, p);
    if (group.size === 3) return [...group.values()];
  }
}

function compareDeposits() {
  const rows = comparable();
  if (!rows) return;
  const items = rows.map(p => {
    const invoice = invoices.find(i => i.id === p.invoice_id);
    return [link(p.tx_hash), money(p.amount) + ' ' + escape(state.symbol),
      `<span class="mask">Hidden</span><div class="reveal">#${escape(p.mux_id)}</div>`,
      `<span class="mask">Hidden</span><div class="reveal">${invoiceLink(invoice.id, invoice.ref)}</div>`];
  });
  report('Which invoice did each payment settle?', `<div class="compare">
    <dl><dt>Asset</dt><dd>${assetLabel(state)}</dd><dt>Sender</dt><dd>${copy(rows[0].from_addr)}</dd><dt>Treasury</dt><dd>${copy(state.treasury)}</dd></dl>
    ${lines('Three equal deposits', ['Transaction', 'Amount', 'Deposit ID', 'Invoice'], items)}
    <p class="mask">With one payment per invoice and no references, six assignments fit.</p>
    <p class="reveal">Each W address carried the invoice ID into the transfer. One assignment fits.</p></div>`,
    '<button class="primary" id="reveal" aria-pressed="false">Reveal invoice IDs</button>');
  $('#reveal').onclick = e => {
    const shown = $('.compare').classList.toggle('shown');
    e.target.setAttribute('aria-pressed', shown);
    e.target.textContent = shown ? 'Hide invoice IDs' : 'Reveal invoice IDs';
  };
}
