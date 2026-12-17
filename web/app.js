const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const short = value => value.slice(0, 6) + '…' + value.slice(-7);
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
const copy = value => `<button class="quiet mono" title="${escape(value)}" data-copy="${escape(value)}" aria-label="Copy ${escape(value)}">${short(value)} ${icon('copy')}</button>`;
const full = value => `<code>${escape(value)}</code><button class="quiet" data-copy="${escape(value)}">Copy</button>`;
const link = hash => `<a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(hash)}">${escape(short(hash))} ${icon('external')}</a>`;
const label = status => status[0] + status.slice(1).toLowerCase();
const sum = (rows, key) => rows.reduce((total, row) => total + BigInt(row[key]), 0n);
const remaining = i => BigInt(i.amount_due) - BigInt(i.paid);
function money(raw) {
  const digits = String(raw).padStart(8, '0');
  return BigInt(digits.slice(0, -7)).toLocaleString('en-US') + '.' +
    digits.slice(-7).replace(/0+$/, '').padEnd(2, '0');
}
// Plain decimal for URIs: no grouping, no trailing zeros.
function decimal(raw) {
  const digits = String(raw).padStart(8, '0');
  const fraction = digits.slice(-7).replace(/0+$/, '');
  return BigInt(digits.slice(0, -7)) + (fraction ? '.' + fraction : '');
}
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
const size = 12;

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
  const hash = payments.find(p => p.invoice_id === i.id)?.tx_hash;
  return [
    `<button class="quiet ref" data-detail="${i.id}">${escape(i.ref)}</button>`, escape(i.customer) || '—',
    `<div class="address">${copy(i.w_address)}<button class="quiet" title="View QR code" aria-label="QR for ${escape(i.ref)}" data-qr="${i.id}">${icon('qr')}</button></div>`,
    `<b>${money(i.paid)}</b> <span>/ ${money(i.amount_due)}</span>`,
    `<strong class="${i.status}">${label(i.status)}</strong>`,
    settled ? (hash ? link(hash) : '—') : `<div class="pay"><select aria-label="Payment for ${escape(i.ref)}"><option value="exact">Exact</option><option value="underpay">Underpay</option><option value="overpay">Overpay</option></select><button data-pay="${i.id}">Demo pay</button></div>`,
  ];
}

function assignRow(p) {
  // The reference is never suggested: equal amounts are not evidence of a match.
  return [p.ledger, copy(p.from_addr), p.mux_id == null ? 'No invoice ID' : 'Unknown invoice #' + escape(p.mux_id),
    money(p.amount), link(p.tx_hash),
    `<form data-event="${escape(p.event_id)}"><input required aria-label="Invoice reference" placeholder="Invoice ref" list="refs" autocomplete="off"><input aria-label="Confirmation note, optional" placeholder="Optional note" maxlength="140"><button>Assign</button></form>`];
}

function render() {
  const unmatched = payments.filter(p => p.status === 'UNMATCHED');
  const audit = $('#audit').value === 'RESOLVED';
  $('#count').textContent = unmatched.length;
  $('#title').textContent = { invoices: 'Invoices', unmatched: audit ? 'Resolved payments' : 'Unmatched payments', distributions: 'Distributions' }[view];
  $('#tools').hidden = view !== 'invoices';
  $('#audit').hidden = view !== 'unmatched';
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
  let headings, rows, cells, empty;
  if (view === 'invoices') {
    rows = filtered();
    headings = ['Reference', 'Customer', 'Deposit address', 'Paid / due', 'Status', 'Payment'];
    cells = invoiceRow;
    empty = 'No matching invoices.';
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
    cells = assignRow;
    empty = 'All deposits are assigned.';
  } else {
    rows = distributions;
    headings = ['Ledger', 'Type', 'Payments to recipients', 'Total', 'Transaction'];
    cells = d => [d.ledger, d.kind === 'claim' ? 'Claim' : 'Split v' + d.version, JSON.parse(d.legs_json).map(([id, amount]) =>
      `<div class="leg">${copy(id)} <b>${money(amount)}</b></div>`).join(''), money(d.total), link(d.tx_hash)];
    empty = 'No distributions yet.';
  }
  const start = page * size;
  const visible = rows.slice(start, start + size);
  $('#content').innerHTML = !rows.length ? `<p class="empty">${empty}</p>` :
    `<table><thead><tr>${headings.map(h => '<th>' + h + '</th>').join('')}</tr></thead><tbody>${visible.map(row =>
      (view === 'invoices' ? `<tr data-invoice="${row.id}">` : '<tr>') +
      cells(row).map((value, i) => `<td data-label="${headings[i]}">${value}</td>`).join('') + '</tr>').join('')}</tbody></table>` +
    (view === 'unmatched' ? '<datalist id="refs">' + invoices.map(i => `<option value="${escape(i.ref)}">${escape(i.customer)}</option>`).join('') + '</datalist>' : '');
  $('#range').textContent = rows.length ? `${start + 1}–${start + visible.length} of ${rows.length.toLocaleString('en-US')}` : '';
  $('footer').hidden = rows.length <= size;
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
  const funds = BigInt(s.available) > 0n ? BigInt(s.available) : 0n;
  $('#contract').innerHTML = copy(s.treasury);
  $('#token').innerHTML = copy(s.token);
  $('#balance').textContent = money(s.balance);
  $('#currency').textContent = s.symbol;
  $('#reserve').hidden = reserved <= 0n;
  $('#reserve').textContent = `${money(reserved)} ${s.symbol} reserved for claims`;
  $('#distribute').disabled = $('#terms').hidden = funds === 0n;
  $('#version').textContent = 'Split v' + s.version;
  $('#legs').innerHTML = preview(funds, s.split).map(([payee, bps, amount]) =>
    `<div class="leg">${copy(payee)}<span>${bps / 100}%</span><b>${money(amount)}</b></div>`).join('');
  $('#totals').textContent = `Received ${money(sum(payments, 'amount'))} · Distributed ${money(sum(distributions, 'total'))} · Held ${money(s.balance)} ${s.symbol}`;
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
      <dt>Status</dt><dd class="${i.status}">${label(i.status)}</dd>
      <dt>Paid / due</dt><dd>${money(i.paid)} / ${money(i.amount_due)} ${symbol}</dd>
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
  // Without network_passphrase a wallet assumes the public network, so never draw a code that omits it.
  if (!state.networkPassphrase) return notice('Network passphrase unavailable. QR code not shown.', true);
  // SEP-7 omits asset_code for native XLM, which has no issuer.
  const uri = 'web+stellar:pay?destination=' + row.w_address + (due > 0n ? '&amount=' + decimal(due) : '') +
    (state.assetIssuer ? '&asset_code=' + encodeURIComponent(state.symbol) + '&asset_issuer=' + state.assetIssuer : '') +
    '&network_passphrase=' + encodeURIComponent(state.networkPassphrase);
  const code = window.qrcode(0, 'M');
  code.addData(uri, 'Byte');
  code.make();
  $('#code').innerHTML = code.createSvgTag(4, 16);
  $('#address h2').textContent = row.ref;
  $('#address code').textContent = row.w_address;
  $('#due').textContent = due > 0n ? `Amount due ${money(due)} ${state.symbol}` : 'Nothing due';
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
    done();
    // A confirmed transaction stays confirmed even if the refresh hits a slow RPC.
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
  if (data.view) { view = data.view; page = 0; render(); }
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
$('#query').oninput = $('#filter').onchange = $('#audit').onchange = () => { page = 0; render(); };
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
  if (busy || syncing || document.visibilityState !== 'visible' || document.activeElement?.closest('#content form')) return;
  syncing = true;
  try { await api('reconcile', {}); await load(); } catch { /* the next tick or a manual Reconcile reports errors */ }
  finally { syncing = false; }
}, 10_000);
load().then(() => notice('')).catch(err => notice(err.message, true));
