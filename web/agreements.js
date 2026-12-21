import { short, money, decimal, networkHeader, assetLabel } from './common.js';
import { allocation } from './commission.js';

const root = document.querySelector('#agreements');
const units = value => {
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole + fraction.padEnd(7, '0'));
};
const fmt = value => money(value).replace(/\.00$/, '');
const explorer = (hash, label) =>
  `<a href="https://stellar.expert/explorer/testnet/tx/${hash}" target="_blank" rel="noopener">${label} <svg class="icon" aria-hidden="true"><use href="#external"/></svg></a>`;
const utc = seconds => new Date(seconds * 1000).toISOString().replace('T', ' ').slice(0, 19) + ' UTC';
const title = row => row.kind === 'direct' ? 'Direct transfer' : row.kind === 'expiry' ? 'Reserve released' : 'Invoice ' + row.invoice;

function exportRows(deal, rows, source, outcome) {
  const lines = [['source','agreement','deadline_utc','target_usdc','entry','received_usdc','eligible_total_usdc',
    'publisher_paid_usdc','distributor_paid_usdc','reserve_balance_usdc','excluded_balance_usdc',
    'time_utc','w_address','publisher_approved','transaction']];
  for (const r of rows) lines.push([source, deal.treasury, utc(deal.deadline),
    decimal(deal.target), title(r), ...[r.amount, r.volume, r.publisher, r.partner, r.reserve, r.surplus].map(decimal),
    utc(r.at), r.destination, r.kind === 'expiry' ? '' : r.kind === 'payment' ? 'yes' : 'no', r.hash || '']);
  const url = URL.createObjectURL(new Blob([lines.map(line => line.join(',')).join('\r\n')], { type:'text/csv;charset=utf-8' }));
  Object.assign(document.createElement('a'), { href:url, download:`billet-${source}-${outcome}.csv` }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function agreements(proof) {
  const recorded = !proof.simulation;
  const asset = recorded ? assetLabel(proof) : '<span class="asset"><img src="/usdc.svg" width="32" height="32" alt="">USDC</span>';
  networkHeader(proof.simulation);
  const source = recorded ? 'testnet' : 'simulation';
  const mode = document.querySelector('#replay');
  mode.hidden = false;
  mode.textContent = recorded ? 'Read-only replay' : 'Local simulation';
  root.hidden = false;
  root.innerHTML = `
    <div class="top"><h1 id="agreement-title">Distributor agreement</h1>
      ${proof.checkout ? `<a href="/pay/${proof.checkout}">Open wallet invoice</a>` : ''}
      <button id="export-agreement">Export CSV</button></div>
    <dl id="agreement-meta"></dl>
    <fieldset><legend>${recorded ? 'Testnet settlement' : 'Example settlement'}</legend>
      <label><input type="radio" name="outcome" value="before">Before final payment</label>
      <label><input type="radio" name="outcome" value="reached" checked>Target reached</label>
      <label><input type="radio" name="outcome" value="direct">Direct transfer</label>
      <label><input type="radio" name="outcome" value="missed">Deadline passed</label>
    </fieldset>
    <div id="agreement-story" aria-live="polite"></div>
    <div id="agreement-rows"></div>
    <details id="calculator"><summary>Calculate a different agreement</summary>
      <form id="estimate">
        <label>Target (USDC)<input name="goal" inputmode="decimal" required value="1000"></label>
        <label>Eligible sales so far<input name="sales" inputmode="decimal" required value="990"></label>
        <label>Next eligible payment<input name="last" inputmode="decimal" required value="10"></label>
        <button>Calculate</button>
      </form>
      <p role="status" id="projection"></p>
    </details>`;
  function render() {
    const outcome = root.querySelector(':checked').value;
    const before = outcome === 'before', missed = outcome === 'missed', direct = outcome === 'direct';
    const deal = proof.deals[missed || direct ? 1 : 0];
    const rows = before || direct ? deal.rows.slice(0, -1) : deal.rows;
    const last = rows.at(-1), prior = rows.at(-2);
    const target = BigInt(deal.target);
    const id = short(deal.treasury);
    root.querySelector('#agreement-meta').innerHTML = `
      <div><dt>Agreement</dt><dd class="mono" title="${deal.treasury}">${recorded ? explorer(deal.deployment, id) : id}</dd></div>
      <div><dt>${recorded ? 'Deadline' : 'Simulated deadline'}</dt><dd>${utc(deal.deadline)}</dd></div>
      <div><dt>Commission terms</dt><dd>The distributor earns 10% of approved sales. At ${fmt(target)} USDC before the deadline, the rate rises to 20% on all eligible sales.</dd></div>`;
    let headline, explanation;
    if (before) {
      headline = `<b>${fmt(target - BigInt(last.volume))} USDC</b> short of the target`;
      explanation = `On ${fmt(last.volume)} USDC of sales, the distributor has received ${fmt(last.partnerPaid)} and the publisher ${fmt(last.publisherPaid)}. The treasury holds ${fmt(last.reserve)} for the possible rate increase.`;
    } else if (direct) {
      headline = `<b>${fmt(last.amount)} USDC</b> received outside the agreement`;
      explanation = `The transfer used the right invoice address but had no publisher approval. Eligible sales stayed at ${fmt(last.volume)} USDC, with ${fmt(last.reserve)} still in reserve.`;
    } else if (missed) {
      headline = `<b>${fmt(last.publisher)} USDC</b> released to the publisher`;
      explanation = `The direct ${fmt(last.surplus)} USDC transfer had no invoice approval. Eligible sales stayed at ${fmt(last.volume)}. After the deadline, the publisher received the reserve and the distributor kept ${fmt(last.partnerPaid)}.`;
    } else {
      headline = `A ${fmt(last.amount)} USDC payment released <b>${fmt(last.partner)} USDC</b>`;
      explanation = `The distributor earned 20% of ${fmt(last.volume)} USDC. With ${fmt(prior.partnerPaid)} already paid, the final payment and the ${fmt(prior.reserve)} in reserve brought the total to ${fmt(last.partnerPaid)}.`;
    }
    const [publisher, distributor, reserve] = [last.publisherPaid, last.partnerPaid, last.reserve]
      .map(amount => Number(last.volume) ? Math.round(10000 * Number(amount) / Number(last.volume)) / 100 : 0);
    root.querySelector('#agreement-story').innerHTML = `<h2>${headline}</h2>
      <div><p>${explanation}</p>
        <svg class="allocation" aria-hidden="true" width="100%" height="10">
          <pattern id="held-funds" width="5" height="5" patternUnits="userSpaceOnUse">
            <path d="M-1 1 1-1M0 5 5 0M4 6 6 4" stroke="currentColor"/>
          </pattern>
          <rect width="${publisher}%" height="100%" fill="currentColor"/>
          <rect x="${publisher}%" width="${distributor}%" height="100%" fill="var(--accent)"/>
          <rect x="${publisher + distributor}%" width="${reserve}%" height="100%" fill="url(#held-funds)"/>
        </svg>
        <div class="allocation-key"><span>Publisher ${publisher}%</span><span>Distributor ${distributor}%</span>${reserve ? `<span>Reserve ${reserve}%</span>` : ''}</div>
      </div>`;
    const headings = ['Entry', 'Eligible sales', 'Publisher paid', 'Distributor paid', 'In reserve'];
    const line = (name, amounts) => `<tr><td>${name}</td>${amounts.map((v, i) =>
      `<td data-label="${headings[i + 1]}">${money(v)}</td>`).join('')}</tr>`;
    root.querySelector('#agreement-rows').innerHTML = `<table>
      <caption>${asset} ${recorded ? 'settlement' : 'simulation'}</caption>
      <thead><tr>${headings.map(text => `<th scope="col">${text}</th>`).join('')}</tr></thead>
      <tbody>${rows.map(r => line(title(r) +
        (r.kind === 'direct' ? `<small>Invoice ID ${r.invoice} · ${fmt(r.amount)} excluded</small>` : '') +
        (recorded ? `<small>${explorer(r.hash, 'Ledger ' + r.ledger)}</small>` : ''),
        [r.kind === 'payment' ? r.amount : 0n, r.publisher, r.partner, r.reserve])).join('')}</tbody>
      <tfoot>${line('Total', [last.volume, last.publisherPaid, last.partnerPaid, last.reserve])}</tfoot>
      </table>${missed || direct ? `<p class="excluded">${fmt(last.surplus)} USDC remains separate. Both recipients must approve its return.</p>` : ''}`;
    root.querySelector('#export-agreement').onclick = () => exportRows(deal, rows, source, outcome);
  }
  const outcome = new URLSearchParams(location.search).get('outcome');
  const choice = [...root.querySelectorAll('[name=outcome]')].find(input => input.value === outcome);
  if (choice) choice.checked = true;
  root.querySelector('fieldset').onchange = e => {
    history.replaceState(null, '', '/agreements?outcome=' + e.target.value);
    render();
  };
  render();
  root.querySelector('#estimate').onsubmit = e => {
    e.preventDefault();
    const out = root.querySelector('#projection');
    const values = [...new FormData(e.target).values()].map(s => s.trim());
    if (values.some(s => !/^\d{1,12}(?:\.\d{1,7})?$/.test(s))) {
      out.textContent = 'Use unsigned amounts with up to 12 whole digits and 7 decimal places.';
      return;
    }
    const [target, sales, last] = values.map(units);
    if (!target || !last) { out.textContent = 'Enter a positive target and payment.'; return; }
    const initial = allocation(sales, target), next = allocation(sales + last, target);
    out.textContent = `Estimate for ${money(sales + last)} USDC of sales. The next payment releases ${money(next.partner - initial.partner)} to the distributor and ${money(next.publisher - initial.publisher)} to the publisher. ${money(next.reserve)} remains in reserve.`;
  };
}
