import { parse } from './csv.js';
import { decimal, escape, money } from './common.js';
import { partnerStatement } from './commission.js';

const $ = selector => document.querySelector(selector);
const sample = `date,partner,invoice,amount_usdc,status
2026-11-04,Example Partner,INV-101,800,approved
2026-11-12,Example Partner,INV-102,190,approved
2026-11-20,Example Partner,INV-103,40,refunded
2026-11-22,Example Partner,INV-104,25,pending
2026-11-29,Example Partner,INV-105,10,approved`;
const fields = ['target', 'paid', 'base', 'bonus'];
const statuses = ['approved', 'pending', 'refunded'];
const dollars = text => BigInt(text.split('.')[0] + (text.split('.')[1] || '').padEnd(7, '0'));
const amount = /^\d{1,18}(?:\.\d{1,7})?$/;
const percent = /^\d{1,3}(?:\.\d{1,2})?$/;
const month = new Intl.DateTimeFormat('en', { month:'long', year:'numeric', timeZone:'UTC' });
let periods, current, report, example;

function readSales(text) {
  const [columns, ...rows] = parse(text, { bom:true, trim:true, skip_empty_lines:true });
  const names = ['date', 'partner', 'invoice', 'amount_usdc', 'status'];
  const keys = names.map(name => columns?.indexOf(name) ?? -1);
  if (keys.includes(-1) || new Set(columns).size !== columns.length) {
    throw new Error('Use each required column once. Check the CSV format.');
  }
  if (!rows.length || rows.length > 5000) throw new Error('Choose a file with 1 to 5,000 invoices.');
  const groups = new Map(), seen = new Set();
  for (const [i, row] of rows.entries()) {
    const [date, partner, invoice, value, status] = keys.map(k => row[k].trim());
    const fail = message => { throw new Error(`Row ${i + 2}. ${message}`); };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(Date.parse(date)) ||
        new Date(date).toISOString().slice(0, 10) !== date) fail('Use a valid date in YYYY-MM-DD format.');
    if (![partner, invoice].every(s => s && s.length <= 100 && !/[\x00-\x1f]/.test(s))) fail('Enter a partner and invoice of up to 100 characters.');
    if (seen.has(invoice)) fail('Duplicate invoice. Keep one row with its final status.');
    seen.add(invoice);
    if (!amount.test(value) || dollars(value) === 0n) fail('Enter a positive USDC amount with up to seven decimal places.');
    if (!statuses.includes(status)) fail('Use approved, pending or refunded.');
    const period = date.slice(0, 7), key = period + ':' + partner;
    if (!groups.has(key)) groups.set(key, { period, partner, sales:[], target:'1000', paid:'0', base:'10', bonus:'20' });
    groups.get(key).sales.push({ date, invoice, amount:dollars(value), original:status, status });
  }
  for (const group of groups.values()) group.sales.sort((a,b) => a.date.localeCompare(b.date));
  return [...groups.values()];
}

function load(text, demo = false) {
  periods = readSales(text);
  example = demo;
  if (demo) periods[0].paid = '99';
  $('#period').replaceChildren(...periods.map(({partner, period}, i) =>
    new Option(partner + ' · ' + month.format(new Date(period + '-01')), i)));
  $('#period').hidden = periods.length === 1;
  $('#source').textContent = demo ? 'Example sales' : 'Imported sales · estimate';
  $('#statement').hidden = false;
  $('#clear').hidden = demo;
  $('#file-error').textContent = '';
  $('#format').open = false;
  selectPeriod();
}

function selectPeriod() {
  current = periods[$('#period').selectedIndex];
  $('#partner-month').textContent = $('#period').selectedOptions[0].text;
  for (const key of fields) $('#' + key).value = current[key];
  $('tbody').innerHTML = current.sales.map(row => `<tr>
    <td data-label="Date">${row.date}</td><td data-label="Invoice">${escape(row.invoice)}</td>
    <td data-label="Review status"><div class="status"><span class="pick">
      <svg class="icon state" aria-hidden="true"><use href="#state-${row.status}"/></svg>
      <select aria-label="Status of ${escape(row.invoice)}">${statuses.map(s =>
        `<option value="${s}" ${s === row.status ? 'selected' : ''}>${s[0].toUpperCase() + s.slice(1)}</option>`).join('')}</select><svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><path d="m4.5 6.5 3.5 3.5 3.5-3.5"/></svg></span>
      <small></small></div></td>
    <td data-label="Sale (USDC)">${money(row.amount)}</td>
    <td data-label="Approved total"></td><td data-label="Commission change"></td>
  </tr>`).join('');
  render();
}

function render() {
  $('#revision')?.remove();
  $('tbody [aria-describedby="revision"]')?.removeAttribute('aria-describedby');
  for (const key of fields) current[key] = $('#' + key).value.trim();
  const {target, paid, base, bonus, sales} = current;
  report = null;
  let problem = '';
  if (!amount.test(target) || !dollars(target)) problem = 'Enter a positive sales target in USDC.';
  else if (!amount.test(paid)) problem = 'Enter the amount already paid, or 0 for none.';
  else if (![base,bonus].every(value => percent.test(value) && Number(value) <= 100) || Number(base) > Number(bonus))
    problem = 'Use rates from 0 to 100 with up to two decimal places. The rate at target must be at least the starting rate.';
  $('#issue').textContent = problem;
  $('#summary').hidden = $('#results').hidden = Boolean(problem);
  if (problem) return;

  const goal = dollars(target), sent = dollars(paid);
  const bps = value => dollars(value) / 100000n;
  report = partnerStatement(sales, {target:goal, paid:sent, base:bps(base), bonus:bps(bonus)});
  const {volume, earned, excluded, rate, due, rows, increase, reserve} = report;
  $('#use').href = 'new.html?' + new URLSearchParams({ base:Number(base), target:goal ? decimal(goal) : '', bonus:Number(bonus) }) +
    '#' + new URLSearchParams({ partner:current.partner });
  $('#print-summary').textContent = `${$('#period').selectedOptions[0].text} · ${$('#source').textContent}. No money sent.\n` +
    (Number(base) === Number(bonus) ? `Flat commission of ${base}% on approved sales.` :
      `Commission starts at ${base}% and rises to ${bonus}% on all approved sales at ${money(goal)} USDC.`);
  $('#balance-label').textContent = due < 0n ? 'Overpaid' : due === 0n ? 'Nothing left to pay' : 'Still to pay';
  $('#due').textContent = money(due < 0n ? -due : due);
  $('#due').style.setProperty('--digits', $('#due').textContent.length);
  $('#approved').textContent = money(volume);
  $('#rate').textContent = Number(rate) / 100 + '%';
  $('#earned').textContent = money(earned);
  $('#paid-out').textContent = money(sent);
  $('#math').classList.toggle('long', ['#approved','#earned','#paid-out'].some(id => $(id).textContent.length > 9));
  $('#filled').style.width = Math.min(100, Number(volume * 10000n / goal) / 100) + '%';
  $('#rate-from').textContent = `${base}%`;
  $('#rate-to').textContent = `${bonus}% at ${money(goal)}`;
  const flat = Number(base) === Number(bonus);
  $('.progress').hidden = flat || due < 0n;
  $('#explain').textContent = due < 0n ? 'Check your agreement before deducting this from a future payout.' :
    flat ? 'The commission rate stays the same.' :
    volume >= goal ? `Target met. ${bonus}% applies to all approved sales.` +
      (increase ? ` That adds ${money(increase)} USDC on earlier sales.` : '') :
    `${money(goal - volume)} USDC to go until ${bonus}% applies to all approved sales.` +
      (reserve ? ` If the month is still open, set aside ${money(reserve)} USDC for the bonus.` : '');
  const skipped = rows.filter(row => row.status !== 'approved').length;
  $('#skipped').textContent = skipped ? `${skipped} excluded · ${money(excluded)} USDC pending or refunded` : '';
  $('#row-count').textContent = rows.length + (rows.length === 1 ? ' invoice' : ' invoices');
  const table = $('tbody').rows;
  let longNumbers = false;
  rows.forEach((row, i) => {
    const cells = table[i].cells;
    cells[2].querySelector('small').textContent = row.original === row.status ? '' : 'Was ' + row.original;
    table[i].dataset.status = row.status;
    cells[4].textContent = money(row.volume);
    cells[5].textContent = row.status === 'approved' ? '+' + money(row.commission) : '—';
    longNumbers ||= [3,4,5].some(j => cells[j].textContent.length > 10);
  });
  $('table').classList.toggle('long', longNumbers);
}

function download(name, text) {
  const url = URL.createObjectURL(new Blob([text], {type:'text/csv;charset=utf-8'}));
  Object.assign(document.createElement('a'), { href:url, download:name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

$('#download').onclick = () => {
  if (!report) return;
  const {partner, period, target, base, bonus, paid} = current;
  const {rows, volume, earned, due, reserve, increase} = report;
  const header = ['source','partner','month','target_usdc','starting_percent','target_percent','invoice','date',
    'original_status','reviewed_status','sale_usdc','approved_total_usdc','commission_change_usdc','paid_usdc','due_usdc','overpaid_usdc',
    'increase_on_earlier_sales_usdc','reserve_if_month_open_usdc'];
  const terms = [example ? 'example' : 'imported estimate', partner, period, target, base, bonus];
  const lines = [header, ...rows.map(row => [...terms, row.invoice, row.date, row.original, row.status, decimal(row.amount),
    decimal(row.volume), decimal(row.commission), '', '', '', '', '']),
    [...terms, '', '', '', 'total', '', decimal(volume), decimal(earned), paid,
      decimal(due > 0n ? due : 0n), decimal(due < 0n ? -due : 0n), decimal(increase), due < 0n ? '' : decimal(reserve)]];
  const quote = v => '"' + v.replace(/^(?=\s*[=+@-])/, "'").replaceAll('"', '""') + '"';
  download('billet-' + period + '-' + partner.replace(/[^a-z0-9_-]/gi, '_') + '.csv',
    lines.map(row => row.map(quote).join(',')).join('\r\n') + '\r\n');
};

$('#import').onclick = () => $('#file').click();
$('#file').onchange = async e => {
  const file = e.target.files[0];
  if (!file) return;
  e.target.value = '';
  $('#import').disabled = true;
  try {
    if (file.size > 1000000) throw new Error('Choose a CSV under 1 MB.');
    load(await file.text());
  } catch (error) {
    $('#file-error').textContent = 'Import failed. ' + (error.code ? 'Check the CSV columns and quotes.' : error.message) +
      (example ? ' Still showing the example.' : ' Still showing your previous file.');
    $('#format').open = true;
  } finally {
    $('#import').disabled = false;
  }
};
$('#clear').onclick = () => load(sample, true);
$('#template').onclick = () => download('billet-sales.csv', sample);
$('#period').onchange = selectPeriod;
$('tbody').onchange = e => {
  const before = report.due;
  current.sales[e.target.closest('tr').sectionRowIndex].status = e.target.value;
  e.target.closest('.pick').querySelector('use').setAttribute('href', '#state-' + e.target.value);
  render();
  if (before === report.due) return;
  const note = document.createElement('a');
  note.id = 'revision';
  note.href = '#summary';
  note.textContent = report.due === 0n ? 'Nothing left to pay' :
    (report.due < 0n ? 'Overpaid ' : 'Now due ') + $('#due').textContent + ' USDC';
  e.target.closest('.status').append(note);
  e.target.setAttribute('aria-describedby', 'revision');
};
$('.terms').oninput = render;
$('#print').onclick = () => window.print();
load(sample, true);
