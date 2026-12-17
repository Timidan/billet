const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => '&#' + c.charCodeAt(0) + ';');
const short = value => value.slice(0, 6) + '…' + value.slice(-7);
const icon = name => `<svg class="icon" aria-hidden="true"><use href="#${name}"/></svg>`;
const copy = value => `<button class="quiet mono" title="${escape(value)}" data-copy="${escape(value)}" aria-label="Copy ${escape(value)}">${short(value)} ${icon('copy')}</button>`;
const link = hash => `<a class="mono" target="_blank" rel="noopener" href="https://stellar.expert/explorer/testnet/tx/${encodeURIComponent(hash)}">${escape(short(hash))} ${icon('external')}</a>`;
function money(raw) {
  const digits = String(raw).padStart(8, '0');
  return BigInt(digits.slice(0, -7)).toLocaleString('en-US') + '.' +
    digits.slice(-7).replace(/0+$/, '').padEnd(2, '0');
}
let invoices = [], payments = [], distributions = [], view = 'invoices', page = 0, busy = false;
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

function invoiceRow(i) {
  const settled = ['PAID', 'OVERPAID'].includes(i.status);
  const hash = payments.find(p => p.invoice_id === i.id)?.tx_hash;
  return [
    `<b>${escape(i.ref)}</b>`, escape(i.customer) || '—',
    `<div class="address">${copy(i.w_address)}<button class="quiet" title="View QR code" aria-label="QR for ${escape(i.ref)}" data-qr="${i.id}">${icon('qr')}</button></div>`,
    `<b>${money(i.paid)}</b> <span>/ ${money(i.amount_due)}</span>`,
    `<strong class="${i.status}">${i.status}</strong>`,
    settled ? link(hash) : `<div class="pay"><select aria-label="Payment for ${escape(i.ref)}"><option value="exact">Exact</option><option value="underpay">Underpay</option><option value="overpay">Overpay</option></select><button data-pay="${i.id}">Pay</button></div>`,
  ];
}

function render() {
  const query = $('#query').value.toLowerCase();
  const status = $('#filter').value.toUpperCase();
  const unmatched = payments.filter(p => p.status === 'UNMATCHED');
  $('#count').textContent = unmatched.length;
  $('#title').textContent = { invoices: 'Invoices', unmatched: 'Unmatched payments', distributions: 'Distributions' }[view];
  $('#tools').hidden = view !== 'invoices';
  document.querySelectorAll('nav button').forEach(b => b.setAttribute('aria-current', b.dataset.view === view ? 'page' : 'false'));
  let headings, rows, cells;
  if (view === 'invoices') {
    rows = invoices.filter(i => (!status || i.status === status) &&
      [i.ref, i.customer, i.w_address].some(v => v?.toLowerCase().includes(query)));
    headings = ['Reference', 'Customer', 'Deposit address', 'Paid / due', 'Status', 'Pay as demo customer'];
    cells = invoiceRow;
  } else if (view === 'unmatched') {
    rows = unmatched;
    headings = ['Ledger', 'From', 'Muxed ID', 'Amount', 'Transaction', 'Assign to invoice'];
    cells = p => [p.ledger, copy(p.from_addr), p.mux_id ?? 'Plain deposit', money(p.amount), link(p.tx_hash),
      `<form data-event="${escape(p.event_id)}"><input required aria-label="Invoice reference" placeholder="Invoice ref" list="refs"><button>Assign</button></form>`];
  } else {
    rows = distributions;
    headings = ['Ledger', 'Split', 'Payments to recipients', 'Total', 'Transaction'];
    cells = d => [d.ledger, 'v' + d.version, JSON.parse(d.legs_json).map(([id, amount]) =>
      `<div class="leg">${copy(id)} <b>${money(amount)}</b></div>`).join(''), money(d.total), link(d.tx_hash)];
  }
  const start = page * size;
  const visible = rows.slice(start, start + size);
  $('#content').innerHTML = !rows.length ? `<p class="empty">${view === 'invoices' ? 'No matching invoices.' : view === 'unmatched' ? 'All deposits are assigned.' : 'No distributions yet.'}</p>` :
    `<table><thead><tr>${headings.map(h => '<th>' + h + '</th>').join('')}</tr></thead><tbody>${visible.map(row =>
      '<tr>' + cells(row).map((value, i) => `<td data-label="${headings[i]}">${value}</td>`).join('') + '</tr>').join('')}</tbody></table>` +
    (view === 'unmatched' ? '<datalist id="refs">' + invoices.map(i => `<option value="${escape(i.ref)}">${escape(i.customer)}</option>`).join('') + '</datalist>' : '');
  $('#range').textContent = rows.length ? `${start + 1}–${start + visible.length} of ${rows.length.toLocaleString('en-US')}` : '';
  $('footer').hidden = rows.length <= size;
  $('#previous').disabled = !page;
  $('#next').disabled = start + size >= rows.length;
}

async function load() {
  const [s, list, credits, payouts] = await Promise.all(['state','invoices','payments','distributions'].map(path => api(path)));
  [invoices, payments, distributions] = [list, credits, payouts];
  $('#contract').innerHTML = copy(s.treasury);
  $('#token').innerHTML = copy(s.token);
  $('#balance').textContent = money(s.balance);
  $('#currency').textContent = s.symbol;
  $('#distribute').disabled = BigInt(s.balance) === 0n;
  $('#shareA').textContent = s.split[1][1] / 100 + '%';
  $('#shareB').textContent = s.split[0][1] / 100 + '%';
  $('#ruler').value = s.split[1][1] / 100;
  $('#proof').textContent = s.storage.count.toLocaleString('en-US') + ' invoices = ' + (s.storage.after - s.storage.before) + ' additional contract entries';
  $('#treasury').hidden = $('#ledger').hidden = false;
  render();
}

async function change(path, data = {}) {
  if (busy) return;
  busy = true;
  $('main').setAttribute('aria-busy', 'true');
  notice(path === 'reconcile' ? 'Reading ledger events…' : 'Updating ledger…');
  try {
    const out = await api(path, data);
    if (path === 'resolve') page = 0;
    await load();
    notice(out.link ? 'Transaction confirmed. ' : out.imported ? out.imported + ' invoices imported.' :
      out.status === 'RESOLVED' ? 'Payment assigned.' : 'Ledger reconciled.');
    if (out.link) $('#notice').insertAdjacentHTML('beforeend', link(out.link.split('/').pop()));
  } catch (err) { notice(err.message, true); }
  finally { busy = false; $('main').removeAttribute('aria-busy'); }
}

document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button) return;
  const data = button.dataset;
  if (data.view) { view = data.view; page = 0; render(); }
  if (data.post) change(data.post);
  if (data.pay) change('demo/pay', { id: Number(data.pay), mode: button.previousElementSibling.value });
  if (data.copy) {
    try {
      await navigator.clipboard.writeText(data.copy);
      if ($('#address').open) $('#copyFull').textContent = 'Copied';
      else notice('Address copied.');
    } catch { window.prompt('Copy address', data.copy); }
  }
  if (data.qr) {
    const row = invoices.find(i => i.id === Number(data.qr));
    const qr = window.qrcode(0, 'M');
    qr.addData(row.w_address, 'Alphanumeric');
    qr.make();
    $('#code').innerHTML = qr.createSvgTag(6, 24);
    $('#address h2').textContent = row.ref;
    $('#address code').textContent = row.w_address;
    $('#copyFull').dataset.copy = row.w_address;
    $('#copyFull').textContent = 'Copy address';
    $('#address').showModal();
  }
});
$('#content').onsubmit = e => {
  e.preventDefault();
  change('resolve', { eventId: e.target.dataset.event, ref: e.target.querySelector('input').value.trim() });
};
$('#query').oninput = $('#filter').onchange = () => { page = 0; render(); };
$('#previous').onclick = () => { page--; render(); };
$('#next').onclick = () => { page++; render(); };
$('#import').onclick = () => $('#upload').click();
$('#upload').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  const text = await file.text();
  e.target.value = '';
  await change('invoices/import', file.name.toLowerCase().endsWith('.csv') ? { csv: text } : { rows: text });
};
load().then(() => notice('')).catch(err => notice(err.message, true));
