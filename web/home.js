import { allocation } from './commission.js';
import { createRail } from './rail.js';

const $ = selector => document.querySelector(selector);
const buttons = [...document.querySelectorAll('[data-step]')];
const bars = document.querySelectorAll('.balance span');
const volume = $('#volume'), slider = $('#slider');
const paint = createRail($('#rail'), slider);
const unit = 10_000_000n, target = 1000n * unit, example = 990n * unit;
const usdc = amount => Number(amount) / Number(unit);
const number = new Intl.NumberFormat('en-US');
const format = amount => number.format(usdc(amount));
const outcomes = { start:'before', approved:'reached', direct:'direct', expired:'missed' };
const params = new URLSearchParams(location.search);
const single = !['sales','case','compare'].some(key => params.has(key));
const valid = s => /^(?:\d{1,3}|1,?000)$/.test(s);
const units = s => BigInt(s.replace(',', '')) * unit;
let sales = valid(params.get('sales')) ? units(params.get('sales')) : example;
let step = sales < target && Object.hasOwn(outcomes, params.get('case')) ? params.get('case') : 'start';
let comparison;

function settlement(choice) {
  const total = choice === 'approved' ? target : sales;
  const excluded = choice === 'direct' || choice === 'expired' ? target - sales : 0n;
  return { total, excluded, ...allocation(total, target, choice === 'expired') };
}

// The comparison uses the same starting balance, independent of the upper preview.
function compare(choice) {
  comparison = choice;
  const before = settlement('start'), after = settlement(choice);
  for (const radio of document.querySelectorAll('[name=case]')) {
    radio.checked = radio.value === choice;
    radio.disabled = sales === target && !radio.checked;
  }
  const rows = [['You get','publisher'],['Your partner','partner'],['Set aside','reserve'],['Approved sales','total'],['Unapproved','excluded']];
  $('#breakdown tbody').innerHTML = rows.map(([name, key]) => {
    const delta = after[key] - before[key];
    return `<tr><th scope="row">${name}</th><td>${format(before[key])}</td><td>${delta > 0n ? '+' : ''}${format(delta)}</td><td>${format(after[key])}</td></tr>`;
  }).join('');
  const statement = $('#how .textlink');
  statement.href = '/agreements?outcome=' + outcomes[choice];
  statement.querySelector('span').textContent = sales === example ? 'View the payout statement' : 'View a sample statement';
  $('#rule').textContent = before.reserve
    ? `At ${format(sales)} USDC in sales, Billet has set aside ${format(before.reserve)} USDC for the bonus. If your partner misses the deadline, that money goes to you.`
    : sales === target ? 'Your partner met the target. You both have your full share.' : 'The last payment can cover the bonus. Billet doesn’t need to set anything aside yet.';
  $('#reason').textContent = sales === target ? 'Change approved sales above to compare payouts.' : {
    approved: `A ${format(target - sales)} USDC payment on an approved invoice brings sales to 1,000 USDC. Your partner earns 200 USDC in total.`,
    expired: before.reserve ? `Anyone can release the ${format(before.reserve)} USDC set aside for you. The unapproved payment stays separate.` : 'Your partner keeps 10%. The unapproved payment stays separate.',
    direct: `The ${format(target - sales)} USDC payment has no approved invoice, so it doesn’t count toward the target. Both of you must approve a refund.`,
  }[choice];
}

function drawSplit({ total, publisher, reserve, partner }, goal) {
  [publisher, reserve, partner, goal - total].forEach((amount, i) => { bars[i].style.flexGrow = String(usdc(amount)); });
  $('.grip').style.left = 100 * usdc(single ? publisher : total) / usdc(goal) + '%';
  paint(usdc(total), usdc(publisher), usdc(reserve), step, usdc(goal));
}

function showSale() {
  const yours = slider.valueAsNumber, commission = 100 - yours;
  $('#your-cut').textContent = yours;
  $('#partner-cut').textContent = commission;
  $('#commission-rate').textContent = `(${commission}%)`;
  slider.setAttribute('aria-valuetext', `You get ${yours} USDC. Your partner gets ${commission} USDC.`);
  const total = 100n * unit, publisher = BigInt(yours) * unit;
  drawSplit({total, publisher, reserve:0n, partner:total - publisher}, total);
}

function render(editing = false) {
  const before = settlement('start');
  const payout = settlement(step);
  const { total, publisher, partner, reserve } = payout;
  const due = target - sales;
  const extra = settlement('approved').partner - before.partner;
  const crossing = before.reserve
    ? `${format(due)} from the sale + ${format(before.reserve)} held = ${format(extra)}\u00a0USDC`
    : `Your partner gets ${format(extra)} USDC. You get ${format(due - extra)} USDC.`;
  const [state, result, math] = !due ? ['Target reached', 'Your partner earns 20% on every sale.', 'Change sales to try another split.'] : {
    start: [`${format(due)} USDC to go`, `One more sale of ${format(due)} USDC earns your partner ${format(extra)}\u00a0USDC.`, crossing],
    approved: ['Target reached', `Your partner gets ${format(extra)}\u00a0USDC more.`, crossing],
    direct: [`${format(due)} USDC excluded`, 'The payment stays separate without approval.', 'Both partners must approve a refund.'],
    expired: ['Deadline passed', before.reserve ? `You get the ${format(before.reserve)}\u00a0USDC set aside.` : 'No bonus is due.', `Your partner keeps ${format(partner)} USDC.`],
  }[step];

  if (!editing) volume.value = format(total);
  slider.value = String(total / unit);
  slider.setAttribute('aria-valuetext', format(total) + ' of 1,000 USDC');
  $('#remaining').textContent = state;
  $('#rate').textContent = total === target ? '20%' : '10%';
  $('#publisher').textContent = format(publisher);
  $('#reserve').textContent = format(reserve);
  $('#distributor').textContent = format(partner);
  drawSplit(payout, target);

  $('#result').textContent = result;
  $('#math').textContent = math;
  $('.choices').hidden = !due;
  $('#approve-label').textContent = `Add ${format(due)} USDC sale`;
  buttons.forEach(b => b.setAttribute('aria-pressed', String(step === b.dataset.step)));
  $('#restart').disabled = step === 'start' && sales === example;
  // Only the original example has a signed invoice history.
  $('#statement').href = sales === example ? '/agreements?outcome=' + outcomes[step] : '#how';
  $('#statement span').textContent = sales === example ? 'View statement' : 'View breakdown';
  compare(step === 'start' ? 'approved' : step);
}

function changeSales(value, editing = false) {
  sales = value;
  step = 'start';
  volume.removeAttribute('aria-invalid');
  $('#amount-error').textContent = '';
  render(editing);
}

volume.onfocus = () => volume.select();
volume.oninput = () => {
  if (valid(volume.value)) changeSales(units(volume.value), true);
  else {
    volume.setAttribute('aria-invalid', 'true');
    $('#amount-error').textContent = 'Enter a whole amount from 0 to 1,000 USDC.';
  }
};
volume.onblur = () => {
  volume.value = slider.valueAsNumber.toLocaleString('en-US');
  volume.removeAttribute('aria-invalid');
  $('#amount-error').textContent = '';
};
volume.onkeydown = e => {
  if (e.key === 'Escape' || (e.key === 'Enter' && valid(volume.value))) volume.blur();
};
// Touching a native range changes its value before the browser detects a scroll.
let touch;
slider.onpointerdown = e => {
  if (e.pointerType === 'touch') touch = { x:e.clientX, y:e.clientY, value:slider.value };
};
slider.addEventListener('pointermove', e => {
  if (touch && Math.abs(e.clientX - touch.x) > Math.max(8, Math.abs(e.clientY - touch.y))) touch = null;
});
slider.onpointercancel = () => {
  if (touch) slider.value = touch.value;
  touch = null;
};
function moveSlider() {
  if (single) showSale();
  else changeSales(units(slider.value));
}
slider.onpointerup = () => {
  if (touch && touch.value !== slider.value) moveSlider();
  touch = null;
};
slider.oninput = () => { if (!touch) moveSlider(); };
buttons.forEach(b => { b.onclick = () => { step = b.dataset.step; render(); }; });
$('#restart').onclick = () => { changeSales(example); slider.focus({ preventScroll:true }); };
$('#breakdown fieldset').onchange = e => compare(e.target.value);

// HostArmada's published example is in dollars per referral, separate from the USDC agreement.
const slips = $('.slips');
$('#engraving').innerHTML = Array.from({ length:32 }, (_, i) =>
  `<ellipse rx="53" ry="19" transform="rotate(${i * 180 / 32})"/>`).join('');
$('#receipts').innerHTML = Array.from({ length:11 }, (_, i) =>
  `<g><rect x="-85" y="-121" width="170" height="242" fill="transparent"/>
    <g><use href="#slip"/><text x="-69" y="-83">${String(i + 1).padStart(2, '0')}</text>
    <text class="price" text-anchor="middle"></text></g></g>`).join('');

function showReferrals() {
  const count = Number($('[name=referrals]:checked').value);
  const rate = count === 11 ? 110 : 80;
  const previous = (count - 1) * 80, total = count * rate;
  const extra = rate - 80;
  slips.setAttribute('aria-label', count === 11 ? 'Show 10 sales' : 'Add the 11th sale');
  $('#gain').textContent = '+$' + (total - previous);
  $('#which-sale').textContent = 'on sale ' + count;
  $('#sale-fee').textContent = '+$' + rate;
  $('#earlier').textContent = extra ? `10 earlier sales × $${extra}` : 'Increase on first 9 sales';
  $('#uplift').textContent = extra ? '+$' + (count - 1) * extra : '$0';
  $('#previous').textContent = '$' + previous;
  $('#earnings').textContent = '$' + number.format(total);
  // Keep the tickets evenly spaced along the arc as the last sale joins or leaves.
  document.querySelectorAll('#receipts > g').forEach((ticket, i) => {
    const offset = i - (count - 1) / 2;
    ticket.style.transform = `translate(${380 + 480 * offset / (count - 1)}px, ${155 + 2 * offset ** 2}px) rotate(${offset * 4}deg)`;
    ticket.querySelector('.price').textContent = i === 10 ? '$110' : extra ? '+$' + extra : '$80';
  });
}
slips.onclick = () => $('[name=referrals]:not(:checked)').click();
$('.example fieldset').onchange = showReferrals;
showReferrals();

let copyTimer;
$('#copy').onclick = async () => {
  const url = new URL('/', location.origin);
  url.searchParams.set('sales', String(sales / unit));
  url.searchParams.set('case', step);
  url.searchParams.set('compare', comparison);
  try {
    await navigator.clipboard.writeText(url.href);
    $('#copy span').textContent = 'Copied';
    $('#feedback').textContent = 'Example link copied.';
    clearTimeout(copyTimer);
    copyTimer = setTimeout(() => { $('#copy span').textContent = 'Copy link'; $('#feedback').textContent = ''; }, 2000);
  } catch { window.prompt('Copy the example link', url.href); }
};
if (single) {
  showSale();
  compare('approved');
} else {
  $('#payout').classList.remove('single');
  slider.min = '0';
  slider.max = '1000';
  slider.setAttribute('aria-label', 'Adjust approved sales in USDC');
  slider.setAttribute('aria-describedby', 'scale');
  render();
}
if (sales < target && buttons.some(b => b.dataset.step === params.get('compare'))) compare(params.get('compare'));
